import { useEffect, useRef, useState } from 'react';
import type { PassportDetails } from './passport-mrz';

export type PassportReading = 'none' | 'reading' | 'read' | 'unread';

/** Looks for a passport in the picked file, on the device. The form stays usable meanwhile. */
export function usePassportReading(
  file: File | null,
  onRead: (found: PassportDetails) => void,
): PassportReading {
  const [reading, setReading] = useState<PassportReading>('none');
  const latest = useRef(onRead);
  latest.current = onRead;

  useEffect(() => {
    if (!file) return setReading('none');
    const stop = new AbortController();
    setReading('reading');
    // Loaded when a file is picked: the reader is several megabytes.
    import('./passport-reader')
      .then(({ readPassport }) => readPassport(file, stop.signal))
      .catch(() => null)
      .then((found) => {
        if (stop.signal.aborted) return;
        if (found) latest.current(found);
        setReading(found ? 'read' : 'unread');
      });
    return () => stop.abort();
  }, [file]);

  return reading;
}
