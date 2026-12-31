// What this deployment offers assistants (ADR-0245), and the address people paste into theirs.
import { accessAllows, type AssistantPermission, type Me } from '@waypoint/shared';
import { API_BASE_URL } from '../constants';

/** While access is off, no screen mentions connecting: a control that cannot work is worse
 *  than none. */
export function assistantsAreOn(me: Me | null | undefined): boolean {
  return accessAllows(me?.assistantAccess ?? 'off', 'read');
}

export function assistantMay(me: Me | null | undefined, permission: AssistantPermission): boolean {
  return accessAllows(me?.assistantAccess ?? 'off', permission);
}

/** Whole and unshortened, unlike an invite link: assistants compare it with the address the
 *  server gives for itself, so dropping `www.` here would break the connection. */
export function assistantAddress(): string {
  return new URL(`${API_BASE_URL}/mcp`, window.location.origin).toString();
}

/** The server's own address that finishes the connection and goes on to the assistant. Only our
 *  own is followed, so a wrong answer can never run as script or send the person elsewhere. */
export function returnAddress(url: string): string | null {
  const own = assistantAddress();
  if (!URL.canParse(url, own)) return null;
  const { origin, href } = new URL(url, own);
  return origin === new URL(own).origin ? href : null;
}
