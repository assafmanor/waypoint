import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB_BACKUP_DISABLED, DOC_ENCRYPTION_KEY, DOC_LOCAL_STORAGE_DIR } from '../common/env';
import { BACKUP_INTERVAL_MS, DbBackupService } from './db-backup.service';
import { BACKUP_SLOTS, backupKey, pgEnv, readBackup, slotFor } from './db-dump';

const NOW = Date.UTC(2026, 11, 31, 12);
const DATABASE_URL = process.env.DATABASE_URL!;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'db-backup-'));
  vi.stubEnv(DOC_LOCAL_STORAGE_DIR, dir);
  vi.stubEnv(DOC_ENCRYPTION_KEY, Buffer.alloc(32, 7).toString('base64'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('DbBackupService', () => {
  // The only test that matters for a backup: it comes back.
  it('stores a dump that restores into an empty database with its rows', async () => {
    await new DbBackupService().backUp(NOW);

    const sealed = await readFile(join(dir, backupKey(slotFor(NOW))));
    expect(sealed.subarray(0, 5).toString()).not.toBe('PGDMP');

    const scratch = `restore_${process.pid}`;
    const pg = pgEnv(DATABASE_URL);
    const env = { ...process.env, ...pg };
    const live = pg.PGDATABASE!;
    const psql = (db: string, sql: string) =>
      execFileSync('psql', ['-d', db, '-Atc', sql], { env }).toString().trim();
    psql(live, `create database ${scratch}`);
    try {
      execFileSync('pg_restore', ['--no-owner', '-d', scratch], {
        env,
        input: await readBackup(slotFor(NOW)),
      });
      const migrations = 'select count(*) from "_prisma_migrations"';
      expect(Number(psql(scratch, migrations))).toBeGreaterThan(0);
      expect(psql(scratch, migrations)).toBe(psql(live, migrations));
    } finally {
      psql(live, `drop database ${scratch}`);
    }
  }, 30_000);

  it('backs up once a day, and retries a failure on the next tick', async () => {
    const service = new DbBackupService();
    const backUp = vi
      .spyOn(service, 'backUp')
      .mockRejectedValueOnce(new Error('bucket down'))
      .mockResolvedValue(undefined);

    await service.tick(NOW);
    await service.tick(NOW + 1);
    expect(backUp).toHaveBeenCalledTimes(2);
    await service.tick(NOW + BACKUP_INTERVAL_MS);
    expect(backUp).toHaveBeenCalledTimes(2);
    await service.tick(NOW + 1 + BACKUP_INTERVAL_MS);
    expect(backUp).toHaveBeenCalledTimes(3);
  });

  it('does nothing while switched off', async () => {
    vi.stubEnv(DB_BACKUP_DISABLED, '1');
    const service = new DbBackupService();
    const backUp = vi.spyOn(service, 'backUp');
    await service.tick(NOW);
    expect(backUp).not.toHaveBeenCalled();
  });
});

describe('where a backup goes', () => {
  it('gives each of the last days its own slot, then reuses the oldest', () => {
    const slots = Array.from({ length: BACKUP_SLOTS }, (_, i) => slotFor(NOW + i * 86_400_000));
    expect(new Set(slots).size).toBe(BACKUP_SLOTS);
    expect(slotFor(NOW + BACKUP_SLOTS * 86_400_000)).toBe(slotFor(NOW));
  });

  it('keeps two environments sharing a bucket apart', () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'staging');
    const staging = backupKey(0);
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production');
    expect(backupKey(0)).not.toBe(staging);
  });

  it('decodes credentials and drops the parameter libpq refuses', () => {
    expect(pgEnv('postgresql://u:p%40ss@db.internal:6543/railway?schema=public')).toEqual({
      PGHOST: 'db.internal',
      PGPORT: '6543',
      PGUSER: 'u',
      PGPASSWORD: 'p@ss',
      PGDATABASE: 'railway',
    });
  });
});
