import { redactForAssistant, withoutBidiControls } from '@waypoint/shared';
import type { PrismaService } from '../../prisma/prisma.service';

export interface Wifi {
  network?: string;
  password?: string;
}

/** The parts of a booking row that are secret, whatever shape the row came in. */
export interface SecretFields {
  confirmationCode?: unknown;
  details?: unknown;
}

export function bookingWifi(details: unknown): Wifi | undefined {
  const wifi = (details as { wifi?: Record<string, unknown> } | null | undefined)?.wifi;
  if (!wifi) return undefined;
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const known = { network: text(wifi.network), password: text(wifi.password) };
  return known.network || known.password ? known : undefined;
}

export const secretValues = (rows: readonly (SecretFields | null | undefined)[]): string[] =>
  rows.flatMap((row) => {
    const wifi = bookingWifi(row?.details);
    return [row?.confirmationCode, wifi?.password, wifi?.network].filter(
      (value): value is string => typeof value === 'string',
    );
  });

/**
 * **Everything a person typed goes through here before an assistant sees it**, titles and names
 * included: a code pasted into a title is still a code. `undefined` when nothing is left.
 */
export type CleanText = (text: string | null | undefined) => string | undefined;

export const cleaner =
  (secrets: readonly string[]): CleanText =>
  (text) =>
    (text && redactForAssistant(withoutBidiControls(text), secrets).trim()) || undefined;

/** A cleaner that knows every secret in these trips, for text that names several of them. */
export async function cleanerForTrips(prisma: PrismaService, tripIds: string[]) {
  const bookings = await prisma.booking.findMany({
    where: { tripId: { in: tripIds } },
    select: { confirmationCode: true, details: true },
  });
  return cleaner(secretValues(bookings));
}
