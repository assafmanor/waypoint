import { MAX_DOCUMENT_SIZE_BYTES } from '@waypoint/shared';
import { t } from '../i18n/he';

export const MAX_DOCUMENT_MB = Math.round(MAX_DOCUMENT_SIZE_BYTES / (1024 * 1024));

/** Client-side gate mirroring the server's cap + accept filter, so the common
 *  failures surface before the round-trip. Returns an error string or null. */
export function documentFileProblem(f: File): string | null {
  if (f.size > MAX_DOCUMENT_SIZE_BYTES) return t.docs.upload.tooLarge(MAX_DOCUMENT_MB);
  if (f.type && !f.type.startsWith('image/') && f.type !== 'application/pdf') {
    return t.docs.upload.wrongType;
  }
  return null;
}
