import { createHmac, generateKeyPairSync } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { assistantPermissionSchema } from '@waypoint/shared';
import Provider, { errors, type Configuration, type KoaContextWithOIDC } from 'oidc-provider';
import type { Request, Response } from 'express';
import { JWT_SECRET, requireEnv } from '../../common/env';
import { PrismaService } from '../../prisma/prisma.service';
import {
  allowedPermissions,
  appUrl,
  isMcpResource,
  mcpResource,
  serverOrigin,
} from './oauth-metadata';
import { OAuthRecordAdapter } from './oauth-record.adapter';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Unused this long, a connection ends. Trips are months apart, so weeks would be too short. */
const REFRESH_TOKEN_TTL = 90 * DAY;
/** However much it is used, the person is asked again after this. */
const GRANT_TTL = 365 * DAY;
export const REQUEST_TTL = HOUR;

const AUTHORIZATION_PATH = '/oauth/auth';
/** Where the permission page's answers go: the only place the browser sends the cookie that
 *  proves it started this connection. */
export const ASSISTANT_REQUESTS_PATH = '/me/assistant-requests';

const GRANT_TYPES = ['authorization_code', 'refresh_token'];
const PERMISSIONS: readonly string[] = assistantPermissionSchema.options;

/**
 * The sign-in server assistants connect through (ADR-0245): the `oidc-provider` library with our
 * storage and our permission page. Google still proves who the person is; this only hands an
 * assistant its own token, which nothing but `/mcp` accepts.
 */
@Injectable()
export class OAuthProviderService {
  private readonly log = new Logger(OAuthProviderService.name);
  private built?: Provider;

  constructor(private readonly prisma: PrismaService) {}

  /** Built on first use, so a deployment with access off never pays for it. */
  get provider(): Provider {
    return (this.built ??= this.build());
  }

  /** Answers one of the library's own addresses. It builds every address it hands out from the
   *  request's headers, so they are set to our origin first: a caller must not be able to choose
   *  the host in them, and a missing one must not turn https into http. */
  handle(req: Request, res: Response): Promise<void> {
    const { host, protocol } = new URL(this.provider.issuer);
    delete req.headers['x-forwarded-host'];
    req.headers.host = host;
    req.headers['x-forwarded-proto'] = protocol.slice(0, -1);
    return this.provider.callback()(req, res);
  }

  private build(): Provider {
    const provider = new Provider(serverOrigin(), this.configuration());
    provider.proxy = true; // Safe only because `handle` writes the headers this trusts.
    provider.use(askForAllPermissionsWhenNoneNamed);
    provider.use(forgetBrowserSession);

    const logError = (ctx: KoaContextWithOIDC, err: Error & { error_description?: string }) =>
      this.log.warn(`${ctx.method} ${ctx.path}: ${err.message} ${err.error_description ?? ''}`);
    provider.on('authorization.error', logError);
    provider.on('grant.error', logError);
    provider.on('registration_create.error', logError);
    provider.on('server_error', (ctx, err) => this.log.error(`${ctx.path}: ${err.stack}`));
    return provider;
  }

  private configuration(): Configuration {
    return {
      adapter: (kind: string) => new OAuthRecordAdapter(this.prisma, kind),
      routes: {
        authorization: AUTHORIZATION_PATH,
        token: '/oauth/token',
        registration: '/oauth/register',
        revocation: '/oauth/revoke',
        jwks: '/oauth/jwks',
      },
      features: {
        devInteractions: { enabled: false },
        dPoP: { enabled: false },
        pushedAuthorizationRequests: { enabled: false },
        rpInitiatedLogout: { enabled: false },
        userinfo: { enabled: false },
        revocation: { enabled: true },
        // Both ways an assistant can introduce itself: a published document, and the older
        // registration call that many still depend on.
        clientIdMetadataDocument: {
          enabled: true,
          ack: 'draft-03',
          allowFetch: (_ctx, clientId) => isPlainPublicUrl(clientId),
        },
        registration: { enabled: true, issueRegistrationAccessToken: false },
        resourceIndicators: {
          enabled: true,
          defaultResource: () => mcpResource(),
          useGrantedResource: () => true,
          getResourceServerInfo: (_ctx, indicator) => {
            if (!isMcpResource(indicator)) throw new errors.InvalidTarget();
            return {
              scope: PERMISSIONS.join(' '),
              audience: mcpResource(),
              accessTokenFormat: 'opaque',
              accessTokenTTL: HOUR,
            };
          },
        },
      },
      scopes: ['offline_access'],
      responseTypes: ['code'],
      pkce: { required: () => true },
      clientAuthMethods: ['none', 'client_secret_post', 'client_secret_basic'],
      clientDefaults: {
        grant_types: GRANT_TYPES,
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        id_token_signed_response_alg: 'ES256',
      },
      extraClientMetadata: {
        properties: ['scope'],
        validator: (_ctx, _key, _value, metadata) => {
          // What a client says about its own scopes is not a limit we need, and an unknown one
          // would refuse the whole client.
          delete metadata.scope;
          metadata.grant_types = metadata.grant_types?.filter((g) => GRANT_TYPES.includes(g));
          // The `native` rules are the safe ones for everybody: plain http only on the person's
          // own computer (on any port), and editors' own schemes such as `cursor://`.
          metadata.application_type = 'native';
        },
      },
      // Assistants call from servers and command lines, never from a web page.
      clientBasedCORS: () => false,
      issueRefreshToken: (_ctx, client) => client.grantTypeAllowed('refresh_token'),
      rotateRefreshToken: true,
      expiresWithSession: () => false,
      ttl: {
        AccessToken: HOUR,
        AuthorizationCode: MINUTE,
        Grant: GRANT_TTL,
        IdToken: HOUR,
        Interaction: REQUEST_TTL,
        Session: REQUEST_TTL,
        // Never past the grant, so a connection is not listed after it stopped working.
        RefreshToken: (ctx) => {
          const end = ctx.oidc.entities.Grant?.exp;
          const left = end ? end - Math.floor(Date.now() / 1000) : REFRESH_TOKEN_TTL;
          return Math.max(1, Math.min(REFRESH_TOKEN_TTL, left));
        },
      },
      cookies: {
        names: {
          session: 'wp_assistant_session',
          interaction: 'wp_assistant_request',
          resume: 'wp_assistant_resume',
        },
        keys: [
          createHmac('sha256', requireEnv(JWT_SECRET))
            .update('assistant-oauth-cookies')
            .digest('hex'),
        ],
        short: { httpOnly: true, sameSite: 'lax', path: ASSISTANT_REQUESTS_PATH },
        long: { httpOnly: true, sameSite: 'lax', path: '/oauth' },
      },
      // The library insists on a signing key, and its default one is public. Ours lasts until the
      // next restart, because nothing we issue is signed: tokens are opaque and looked up.
      jwks: {
        keys: [
          generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }),
        ],
      } as Configuration['jwks'],
      enabledJWA: { idTokenSigningAlgValues: ['ES256'] },
      interactions: {
        url: (_ctx, interaction) => appUrl(`/assistant/permission/${interaction.uid}`),
      },
      findAccount: async (_ctx, sub) => {
        const user = await this.prisma.user.findUnique({
          where: { id: sub },
          select: { id: true },
        });
        return user ? { accountId: user.id, claims: () => ({ sub: user.id }) } : undefined;
      },
      // A person sees our own "this link no longer works" page. The reason is in the log.
      renderError: (ctx) => {
        ctx.redirect(appUrl('/assistant/permission/invalid'));
      },
      fetch: (url, options) => {
        // The library refuses private addresses through this dispatcher, but only warns and goes
        // ahead when it could not set it up. A client id is a URL any stranger can choose.
        if (!(options as { dispatcher?: unknown }).dispatcher) {
          throw new Error('refusing to fetch a client document without address checks');
        }
        return globalThis.fetch(url, options);
      },
    };
  }
}

function isPlainPublicUrl(value: string): boolean {
  const url = URL.parse(value);
  return !!url && !url.port && /\.[a-z][a-z0-9-]*$/i.test(url.hostname);
}

type Next = () => Promise<void>;

/** An assistant that names no permission is asking for whatever we offer. */
async function askForAllPermissionsWhenNoneNamed(ctx: KoaContextWithOIDC, next: Next) {
  if (ctx.path === AUTHORIZATION_PATH && ctx.method === 'GET') {
    const scopes = String(ctx.query.scope ?? '')
      .split(' ')
      .filter(Boolean);
    if (!scopes.some((s) => PERMISSIONS.includes(s))) {
      ctx.query = { ...ctx.query, scope: [...scopes, ...allowedPermissions()].join(' ') };
    }
  }
  await next();
}

/** The library would remember the person in this browser and skip the question next time. Every
 *  connection gets its own yes, from whoever is signed in to the app at that moment. */
async function forgetBrowserSession(ctx: KoaContextWithOIDC, next: Next) {
  try {
    await next();
  } finally {
    if (ctx.path.startsWith(`${AUTHORIZATION_PATH}/`)) await ctx.oidc?.session?.destroy();
  }
}
