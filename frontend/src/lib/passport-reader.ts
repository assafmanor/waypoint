import type { PassportDetails } from './passport-mrz';

/** Placeholder until the reader's library is in. */
export function readPassport(_file: File, _signal: AbortSignal): Promise<PassportDetails | null> {
  return Promise.resolve(null);
}
