// The dump itself, and where each one lives. No Nest here: the restore CLI uses it too.
import { spawn } from 'node:child_process';
import { decryptAtRest, documentKeys, encryptAtRest } from '../common/crypto.util';
import { RAILWAY_ENVIRONMENT_NAME } from '../common/env';
import { getObject, putObject } from '../common/storage';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days are kept. A ring rather than dated keys plus a sweep: writing day 15 replaces
 *  day 1, so nothing here ever has to list or delete in the bucket that holds the documents. */
export const BACKUP_SLOTS = 14;

export function backupKey(slot: number): string {
  return `db-backup-${process.env[RAILWAY_ENVIRONMENT_NAME] ?? 'local'}-${slot}`;
}
export const slotFor = (nowMs: number): number => Math.floor(nowMs / DAY_MS) % BACKUP_SLOTS;

/** libpq's own variables, so the password never appears in the process list. Parsed rather
 *  than passed as a URL because Prisma's `?schema=` is a parameter libpq refuses. */
export function pgEnv(databaseUrl: string): Record<string, string> {
  const url = new URL(databaseUrl);
  const sslmode = url.searchParams.get('sslmode');
  return {
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    ...(sslmode && { PGSSLMODE: sslmode }),
  };
}

function run(
  bin: string,
  args: string[],
  { input, env = {} }: { input?: Buffer; env?: Record<string, string> } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env: { PATH: process.env.PATH, ...env } });
    const out: Buffer[] = [];
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
    // `pg_restore --list` may stop reading early; the exit code is what reports a failure.
    child.stdin.on('error', () => undefined);
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve(Buffer.concat(out))
        : reject(new Error(`${bin} exited ${code}: ${err.trim().slice(0, 500)}`)),
    );
    child.stdin.end(input);
  });
}

export const dumpDatabase = (databaseUrl: string): Promise<Buffer> =>
  run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges'], {
    env: pgEnv(databaseUrl),
  });

/** How many tables' rows the archive holds. Zero means it restores to an empty database. */
export async function countTableData(dump: Buffer): Promise<number> {
  const listing = (await run('pg_restore', ['--list'], { input: dump })).toString();
  return listing.split('\n').filter((line) => line.includes(' TABLE DATA ')).length;
}

/** Same at-rest format and key as a document blob. */
export async function storeBackup(slot: number, dump: Buffer): Promise<void> {
  const keys = documentKeys();
  const sealed = encryptAtRest(dump.toString('base64'), keys.current, keys.name);
  await putObject(backupKey(slot), Buffer.from(sealed, 'base64'), { cache: false });
}

export async function readBackup(slot: number): Promise<Buffer> {
  const keys = documentKeys();
  const sealed = await getObject(backupKey(slot), { cache: false });
  const opened = decryptAtRest(sealed.toString('base64'), keys.current, keys.name, keys.previous);
  return Buffer.from(opened, 'base64');
}
