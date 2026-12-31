# 0244 — The app backs up its own database

**Status:** Accepted, built (2026-12-31)
**Relates:** [0031](0031-hosting-on-railway.md) (Railway, one project), [0015](0015-document-encryption-server-side.md) (encryption at rest), [0055](0055-document-blob-read-caching.md) (blob cache, bypassed here), [0197](0197-a-notification-is-a-derived-obligation-and-the-sweep-is-its-clock.md) (the in-process timer)

## Context

Production had no scheduled backups. Its only copy was one Railway took before patching Postgres, expiring 2027-01-11. Railway's own schedules need the Pro plan, which the owner declined.

## Decision

The backend runs `pg_dump` at boot and then daily, encrypts the archive with `DOC_ENCRYPTION_KEY`, and writes it to the existing Storage Bucket (`backend/src/db-backup/`).

- **Fourteen slots, reused in turn.** The key is `db-backup-<environment>-<day mod 14>`. Nothing lists or deletes in the bucket that also holds people's passports.
- **"Backed up" means verified.** The dump must list table data before it replaces a slot, and the stored object is read back, decrypted and compared before the success line is logged. A failure retries hourly.
- **`pg_dump` comes from PGDG, pinned to the server's major version.** It refuses a server newer than itself and Debian's is older. **Upgrading Postgres means bumping the Dockerfile first**, or backups stop.

## Consequences

- At most about a day of changes can be lost.
- **The backups live in the same Railway account as the database.** This covers a bad migration, a bug, a mistaken delete or a lost volume, not the loss of the account. Copying them to another provider is the next step if that matters.
- **Uploaded documents are not covered.** They are in the bucket already and have no second copy.
- Without `DOC_ENCRYPTION_KEY` a backup is unreadable, so the key must also exist outside Railway. After rotating it, slots written before the rotation need the old key until they are overwritten.
- A backup that fails logs an error, and [ADR-0246](0246-github-watches-production.md) alerts on it.

## Alternatives considered

- **Railway Pro.** The simplest, and declined on cost.
- **A separate cron service, or a GitHub Actions job.** The first is a second deploy artifact. The second needs the production database reachable from the internet and its password in GitHub.
