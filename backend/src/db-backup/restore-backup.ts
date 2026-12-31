// Writes one stored backup to a file for `pg_restore` (runbook: deployment.md "Restoring the
// database"). Never touches a database itself.
//   node dist/db-backup/restore-backup.js                 lists the slots
//   node dist/db-backup/restore-backup.js <slot> <file>   decrypts one
import { writeFile } from 'node:fs/promises';
import { BACKUP_SLOTS, readBackup, slotFor } from './db-dump';

async function main(): Promise<void> {
  const [slot, file] = process.argv.slice(2);
  if (slot !== undefined && file) {
    await writeFile(file, await readBackup(Number(slot)), { mode: 0o600 });
    console.log(`wrote slot ${slot} to ${file}`);
    return;
  }
  const today = Date.now();
  for (let daysAgo = 0; daysAgo < BACKUP_SLOTS; daysAgo++) {
    const at = today - daysAgo * 24 * 60 * 60 * 1000;
    const found = await readBackup(slotFor(at)).then(
      (dump) => `${dump.length} bytes`,
      (error: unknown) => `unavailable (${String(error).slice(0, 80)})`,
    );
    console.log(`slot ${slotFor(at)}\t${new Date(at).toISOString().slice(0, 10)}\t${found}`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
