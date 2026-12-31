import {
  accessAllows,
  assistantPermissionSchema,
  type AssistantPermission,
} from '@waypoint/shared';
import { DEFAULT_FRONTEND_URL, FRONTEND_URL, GOOGLE_OAUTH_REDIRECT_URI } from '../../common/env';
import { assistantAccess } from '../assistant-access';

const DEFAULT_ORIGIN = 'http://localhost:3000';

/** This server's own public origin, which is also the OAuth issuer. Read from the Google callback
 *  because `FRONTEND_URL` names Vite in development; production requires both to share a host. */
export function serverOrigin(): string {
  return new URL(process.env[GOOGLE_OAUTH_REDIRECT_URI] || DEFAULT_ORIGIN).origin;
}

export function appUrl(path: string): string {
  return new URL(path, process.env[FRONTEND_URL] || DEFAULT_FRONTEND_URL).href;
}

/** The address people paste, and the audience every assistant token must carry. */
export const mcpResource = (): string => `${serverOrigin()}/mcp`;

/** Clients differ on a trailing slash and on host case. Anything else is another resource. */
export function isMcpResource(value: string): boolean {
  const url = URL.parse(value);
  if (!url || url.search || url.hash || url.username || url.password) return false;
  return url.origin + url.pathname.replace(/\/$/, '') === mcpResource();
}

/** Scope names are the permission names. */
export const allowedPermissions = (): AssistantPermission[] =>
  assistantPermissionSchema.options.filter((p) => accessAllows(assistantAccess(), p));

export const protectedResourceMetadata = () => ({
  resource: mcpResource(),
  authorization_servers: [serverOrigin()],
  scopes_supported: allowedPermissions(),
  bearer_methods_supported: ['header'],
  resource_name: 'Travelive',
});

/** The `WWW-Authenticate` value that tells an assistant where to sign in (RFC 9728), or, with
 *  `insufficient_scope`, which permission to come back for. */
export function bearerChallenge(
  error?: 'invalid_token' | 'insufficient_scope',
  scopes: AssistantPermission[] = allowedPermissions(),
): string {
  const params = [
    error && `error="${error}"`,
    `scope="${scopes.join(' ')}"`,
    `resource_metadata="${serverOrigin()}/.well-known/oauth-protected-resource/mcp"`,
  ];
  return `Bearer ${params.filter(Boolean).join(', ')}`;
}
