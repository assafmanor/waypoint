import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  DOC_LOCAL_STORAGE_DIR,
  requireEnv,
  S3_ACCESS_KEY_ID,
  S3_BUCKET,
  S3_ENDPOINT,
  S3_REGION,
  S3_SECRET_ACCESS_KEY,
} from './env';
import { evictCachedBlob, getCachedBlob, putCachedBlob } from './blob-cache';

// Swappable byte sink, keyed by an opaque blob id. Two callers today: document blobs
// (`Document.fileRef`, encrypted by the service) and uploaded avatars
// (`User.uploadedAvatarKey`, stored as-is — see ADR-0133 §12 for why the trust classes
// differ). It knows nothing about either domain, which is why it lives in `common/`
// rather than inside `documents/` where it started.
//
// Mirrors this codebase's existing swap idiom (DEV_AUTH branch in jwt-auth.guard.ts /
// sync.gateway.ts): the real path (S3_BUCKET set) is checked first, local disk is the
// dev-only fallback — no DI interface, add one only if a second real caller needs it.
// Resolved per call (not a module const) so a test can point it at an isolated dir via
// DOC_LOCAL_STORAGE_DIR; unset → `<cwd>/storage/documents`. The env name and that
// default path kept their `DOC_` spelling deliberately: it is one flat keyspace of
// UUIDs, and renaming them would strand every blob an existing dev install has written
// to buy nothing but a tidier word.
function localDir(): string {
  return process.env[DOC_LOCAL_STORAGE_DIR] || join(process.cwd(), 'storage', 'documents');
}

// Which backend to use: the configured S3 bucket, or `null` for the local-disk
// fallback. The fallback is dev-only — Railway's container filesystem is ephemeral
// (ADR-0031 chose S3 Storage Buckets precisely to avoid this), so writing blobs to
// local disk in production silently loses every document on the next redeploy
// (ENOENT on later reads). Fail loud at the misconfiguration instead of at data loss.
function storageBucket(): string | null {
  const bucket = process.env[S3_BUCKET];
  if (bucket) return bucket;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      `${S3_BUCKET} not configured: production document storage requires an S3 bucket ` +
        `(${S3_ENDPOINT}, ${S3_ACCESS_KEY_ID}, ${S3_SECRET_ACCESS_KEY}). The local-disk ` +
        `fallback is dev-only and loses uploads on redeploy (ephemeral filesystem).`,
    );
  }
  return null;
}

function s3Client(): S3Client {
  return new S3Client({
    endpoint: requireEnv(S3_ENDPOINT),
    region: process.env[S3_REGION] || 'auto',
    forcePathStyle: true, // required by non-AWS S3-compatible endpoints (Railway, R2)
    credentials: {
      accessKeyId: requireEnv(S3_ACCESS_KEY_ID),
      secretAccessKey: requireEnv(S3_SECRET_ACCESS_KEY),
    },
  });
}

/** `cache: false` is for bytes nobody opens twice (a database backup), which would otherwise
 *  push real documents out of the bounded tiers and be read back from memory, not the bucket. */
export async function putObject(
  key: string,
  body: Buffer,
  { cache = true }: { cache?: boolean } = {},
): Promise<void> {
  const bucket = storageBucket();
  if (bucket) {
    await s3Client().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }));
  } else {
    const dir = localDir();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, key), body);
  }
  // Warm the cache so the first open after an upload is served locally (ADR-0055).
  if (cache) await putCachedBlob(key, body);
}

export async function getObject(
  key: string,
  { cache = true }: { cache?: boolean } = {},
): Promise<Buffer> {
  // Read-through: memory → filesystem → S3, populating the tiers that missed (ADR-0055).
  const cached = cache ? await getCachedBlob(key) : null;
  if (cached) return cached;

  const bucket = storageBucket();
  let bytes: Buffer;
  if (bucket) {
    const result = await s3Client().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    bytes = Buffer.from((await result.Body?.transformToByteArray()) ?? []);
  } else {
    bytes = await readFile(join(localDir(), key));
  }
  if (cache) await putCachedBlob(key, bytes);
  return bytes;
}

export async function deleteObject(key: string): Promise<void> {
  // Evict every cache tier first — a fileRef is retired for good on delete/replace, so a
  // lingering entry could only serve a blob whose backing object is about to vanish.
  await evictCachedBlob(key);
  const bucket = storageBucket();
  if (bucket) {
    await s3Client().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    return;
  }
  await rm(join(localDir(), key), { force: true });
}
