// **The daily database backup** (ADR-0244), on an in-process timer for the reasons the
// notification sweep gives for its own (`notification-scheduler.service.ts`).
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { DB_BACKUP_DISABLED, requireEnv } from '../common/env';
import { countTableData, dumpDatabase, readBackup, slotFor, storeBackup } from './db-dump';

const HOUR_MS = 60 * 60 * 1000;
/** Hourly ticks over a daily job, so a failed one is retried within the hour. */
export const TICK_INTERVAL_MS = HOUR_MS;
export const BACKUP_INTERVAL_MS = 24 * HOUR_MS;

@Injectable()
export class DbBackupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(DbBackupService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** In memory on purpose: a restart backs up again, into the same day's slot. */
  private lastSuccessMs: number | null = null;

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV !== 'production') return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(nowMs = Date.now()): Promise<void> {
    if (process.env[DB_BACKUP_DISABLED] || this.running) return;
    if (this.lastSuccessMs !== null && nowMs - this.lastSuccessMs < BACKUP_INTERVAL_MS) return;
    this.running = true;
    try {
      await this.backUp(nowMs);
      this.lastSuccessMs = nowMs;
    } catch (error) {
      this.log.error(`database backup FAILED; retrying within the hour: ${String(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** Checked before it replaces a slot, and read back after, so "backed up" in the log means
   *  the bucket holds something that opens. */
  async backUp(nowMs: number): Promise<void> {
    const dump = await dumpDatabase(requireEnv('DATABASE_URL'));
    const tables = await countTableData(dump);
    if (tables === 0) throw new Error('the dump holds no table data');

    const slot = slotFor(nowMs);
    await storeBackup(slot, dump);
    if (!(await readBackup(slot)).equals(dump)) throw new Error('the stored copy does not match');
    this.log.log(
      `database backed up and verified: slot ${slot}, ${tables} tables, ${dump.length} bytes`,
    );
  }
}
