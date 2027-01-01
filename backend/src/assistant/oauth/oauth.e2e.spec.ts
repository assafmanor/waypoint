import 'reflect-metadata';
import { createHash, randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module';
import { signAccessToken } from '../../auth/token.util';
import { ASSISTANT_ACCESS, DEV_AUTH, GOOGLE_OAUTH_REDIRECT_URI } from '../../common/env';
import { PrismaService } from '../../prisma/prisma.service';
import { AssistantConnectionsService } from './assistant-connections.service';

// The whole sign-in against the real app and database: what matters here is what the library,
// our storage and the app's own guards do together.
const REDIRECT = 'https://assistant.example/callback';
const tag = randomBytes(4).toString('hex');
const ANA = { id: `oauth-ana-${tag}`, email: `ana-${tag}@example.com` };
const BEN = { id: `oauth-ben-${tag}`, email: `ben-${tag}@example.com` };
const TRIP = `oauth-trip-${tag}`;
const BENS_TRIP = `oauth-ben-trip-${tag}`;

let app: INestApplication;
let prisma: PrismaService;
let origin: string;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  vi.spyOn(ThrottlerGuard.prototype, 'canActivate').mockResolvedValue(true);
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as { port: number };
  origin = `http://localhost:${port}`;
  prisma = app.get(PrismaService);
  for (const user of [ANA, BEN]) {
    await prisma.user.create({ data: { ...user, displayName: user.id } });
  }
  for (const [id, user] of [
    [TRIP, ANA],
    [BENS_TRIP, BEN],
  ] as const) {
    await prisma.trip.create({
      data: {
        id,
        name: id,
        destination: 'Rome',
        startDate: new Date('2027-01-01'),
        endDate: new Date('2027-01-05'),
        timezone: 'Europe/Rome',
        currency: 'EUR',
        createdBy: user.id,
        updatedBy: user.id,
        memberships: { create: { userId: user.id, role: 'admin' } },
      },
    });
  }
});

afterAll(async () => {
  const users = { in: [ANA.id, BEN.id] };
  const rows = await prisma.assistantConnection.findMany({ where: { userId: users } });
  await prisma.oAuthRecord.deleteMany({
    where: {
      OR: [
        { grantId: { in: rows.map((r) => r.oauthGrantId!) } },
        { id: { in: rows.map((r) => r.clientId) } },
      ],
    },
  });
  await prisma.trip.deleteMany({ where: { createdBy: users } });
  await prisma.user.deleteMany({ where: { id: users } });
  await app.close();
});

beforeEach(() => {
  vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
  vi.stubEnv(DEV_AUTH, '');
  vi.stubEnv(GOOGLE_OAUTH_REDIRECT_URI, `${origin}/auth/google/callback`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A browser: follows nothing by itself, and sends a cookie only where its path allows. */
class Browser {
  private jar = new Map<string, { value: string; path: string }>();

  async go(url: string, init: RequestInit = {}) {
    const { pathname } = new URL(url);
    const cookie = [...this.jar]
      .filter(([, c]) => pathname.startsWith(c.path))
      .map(([name, c]) => `${name}=${c.value}`)
      .join('; ');
    const headers = { ...(init.headers as Record<string, string>), ...(cookie && { cookie }) };
    const res = await realFetch(url, { ...init, headers, redirect: 'manual' });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split('; ');
      const [name, value] = pair.split(/=(.*)/s);
      const path = attributes.find((a) => a.toLowerCase().startsWith('path='))?.slice(5) ?? '/';
      if (value) this.jar.set(name, { value, path });
      else this.jar.delete(name);
    }
    return res;
  }

  /** The app's own calls from the permission page. */
  api(user: typeof ANA, path: string, body?: unknown) {
    return this.go(`${origin}/me/assistant-requests/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${signAccessToken({ sub: user.id, email: user.email })}`,
        'content-type': 'application/json',
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }
}

const post = (path: string, body: Record<string, string>) =>
  realFetch(origin + path, { method: 'POST', body: new URLSearchParams(body) });

const register = (metadata: Record<string, unknown> = {}) =>
  realFetch(`${origin}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Helper', redirect_uris: [REDIRECT], ...metadata }),
  });

const newClient = async (metadata?: Record<string, unknown>) =>
  ((await (await register(metadata)).json()) as { client_id: string }).client_id;

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');

function authorizeUrl(clientId: string, extra: Record<string, string | undefined> = {}) {
  const params = {
    client_id: clientId,
    response_type: 'code',
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st',
    scope: 'read plans bookings offline_access',
    resource: `${origin}/mcp`,
    ...extra,
  };
  const given = Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined);
  return `${origin}/oauth/auth?${new URLSearchParams(given)}`;
}

/** Up to the permission page; answers with the request's id. */
async function start(
  browser: Browser,
  clientId: string,
  extra?: Record<string, string | undefined>,
) {
  const res = await browser.go(authorizeUrl(clientId, extra));
  const id = /\/assistant\/permission\/([\w-]+)$/.exec(res.headers.get('location') ?? '')?.[1];
  expect(id, `no permission page: ${res.headers.get('location')}`).toBeTruthy();
  return id!;
}

const YES = { permissions: ['read'], allTrips: true, tripIds: [], secretsAllowed: false };

/** From the person's answer to what the assistant receives. */
async function finish(browser: Browser, answer: Response) {
  expect(answer.status).toBe(200);
  const { redirectUrl } = (await answer.json()) as { redirectUrl: string };
  expect(redirectUrl.startsWith(`${origin}/oauth/`)).toBe(true);
  return new URL((await browser.go(redirectUrl)).headers.get('location')!);
}

const redeem = (clientId: string, code: string, extra: Record<string, string> = {}) =>
  post('/oauth/token', {
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    resource: `${origin}/mcp`,
    ...extra,
  });

interface Tokens {
  access_token: string;
  refresh_token: string;
  scope: string;
}

async function connect(user = ANA, input: Record<string, unknown> = {}) {
  const browser = new Browser();
  const clientId = await newClient();
  const id = await start(browser, clientId);
  const back = await finish(browser, await browser.api(user, `${id}/grant`, { ...YES, ...input }));
  const res = await redeem(clientId, back.searchParams.get('code')!);
  expect(res.status).toBe(200);
  return {
    browser,
    clientId,
    code: back.searchParams.get('code')!,
    ...((await res.json()) as Tokens),
  };
}

const refresh = (clientId: string, token: string) =>
  post('/oauth/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: token });

const mcp = (token: string) =>
  realFetch(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });

async function callTool(token: string, name: string, args: Record<string, unknown>) {
  const res = await realFetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  return res.text();
}

const asUser = (user: typeof ANA, path: string, init: RequestInit = {}) =>
  realFetch(origin + path, {
    ...init,
    headers: { authorization: `Bearer ${signAccessToken({ sub: user.id, email: user.email })}` },
  });

const connections = async (user = ANA) =>
  (await (await asUser(user, '/me/assistants')).json()) as { id: string; domain: string }[];

describe('finding the sign-in server', () => {
  it('leads from a refusal at /mcp to addresses that agree with each other', async () => {
    const refused = await realFetch(`${origin}/mcp`, { method: 'POST' });
    expect(refused.status).toBe(401);
    const header = refused.headers.get('www-authenticate')!;
    expect(header).toContain('scope="read plans bookings"');

    const pointer = /resource_metadata="([^"]+)"/.exec(header)![1];
    const resource = await (await realFetch(pointer)).json();
    expect(resource).toMatchObject({ resource: `${origin}/mcp`, authorization_servers: [origin] });

    for (const name of ['oauth-authorization-server', 'openid-configuration']) {
      expect(await (await realFetch(`${origin}/.well-known/${name}`)).json()).toMatchObject({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/auth`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        code_challenge_methods_supported: ['S256'],
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
        token_endpoint_auth_methods_supported: expect.arrayContaining(['none']),
      });
    }
  });

  it('hands out its own addresses whatever host the caller names', async () => {
    const res = await realFetch(`${origin}/.well-known/oauth-authorization-server`, {
      headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
    });
    expect(await res.json()).toMatchObject({ token_endpoint: `${origin}/oauth/token` });
  });

  it('is not there while the switch is off, but disconnecting still is', async () => {
    const { access_token } = await connect(BEN);
    vi.stubEnv(ASSISTANT_ACCESS, 'off');
    for (const path of ['/.well-known/oauth-authorization-server', '/oauth/auth', '/oauth/jwks']) {
      expect((await realFetch(origin + path)).status).toBe(404);
    }
    expect((await register()).status).toBe(404);
    expect((await mcp(access_token)).status).toBe(404);
    const [mine] = await connections(BEN);
    const gone = await asUser(BEN, `/me/assistants/${mine.id}`, { method: 'DELETE' });
    expect(gone.status).toBe(204);
  });
});

describe('connecting', () => {
  it('asks, then hands the assistant a token that only /mcp accepts', async () => {
    const browser = new Browser();
    const clientId = await newClient({ client_name: 'Claude\u202e  \u0007Helper' });
    const id = await start(browser, clientId);

    expect(await (await browser.api(ANA, id)).json()).toEqual({
      id,
      name: 'Claude Helper',
      domain: 'assistant.example',
      permissions: ['read', 'plans', 'bookings'],
    });
    const answer = await browser.api(ANA, `${id}/grant`, {
      permissions: ['read', 'plans'],
      allTrips: false,
      tripIds: [TRIP],
      secretsAllowed: true,
    });
    const back = await finish(browser, answer);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('st');
    expect(back.searchParams.get('iss')).toBe(origin);

    const tokens = (await (
      await redeem(clientId, back.searchParams.get('code')!)
    ).json()) as Tokens;
    expect(tokens.scope.split(' ')).toEqual(expect.arrayContaining(['read', 'plans']));
    expect(tokens.scope).not.toContain('bookings');

    expect((await mcp(tokens.access_token)).status).not.toBe(401);
    expect((await mcp(tokens.refresh_token)).status).toBe(401);
    const onApp = await realFetch(`${origin}/me`, {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(onApp.status).toBe(401);

    const row = await prisma.assistantConnection.findFirstOrThrow({ where: { clientId } });
    expect(row).toMatchObject({
      userId: ANA.id,
      permissions: ['read', 'plans'],
      allTrips: false,
      tripIds: [TRIP],
      secretsAllowed: true,
      // This answer came from a page that did not mention them.
      documentNamesAllowed: false,
    });
    expect(row.lastUsedAt).not.toBeNull();
    expect(await connections()).toContainEqual(expect.objectContaining({ id: row.id }));
    expect(await connections(BEN)).toEqual([]);

    // A copy of the database must not be a set of working tokens.
    const stored = JSON.stringify(
      await prisma.oAuthRecord.findMany({ where: { grantId: row.oauthGrantId } }),
    );
    expect(stored).not.toContain(tokens.access_token);
    expect(stored).not.toContain(tokens.refresh_token);
  });

  it('asks again every time, whoever used this browser before', async () => {
    const { browser, clientId } = await connect(ANA);
    for (const prompt of [undefined, 'consent', 'login']) {
      const id = await start(browser, clientId, { prompt });
      const back = await finish(browser, await browser.api(BEN, `${id}/grant`, YES));
      expect(back.searchParams.get('code')).toBeTruthy();
    }
    const silent = await browser.go(authorizeUrl(clientId, { prompt: 'none' }));
    expect(new URL(silent.headers.get('location')!).searchParams.get('error')).toBeTruthy();
  });

  it('works for an assistant that names no scope and no resource', async () => {
    const browser = new Browser();
    const clientId = await newClient();
    const id = await start(browser, clientId, { scope: undefined, resource: undefined });
    const { permissions } = (await (await browser.api(ANA, id)).json()) as {
      permissions: string[];
    };
    expect(permissions).toEqual(['read', 'plans', 'bookings']);
    const back = await finish(browser, await browser.api(ANA, `${id}/grant`, YES));
    const res = await post('/oauth/token', {
      grant_type: 'authorization_code',
      client_id: clientId,
      code: back.searchParams.get('code')!,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    });
    const { access_token } = (await res.json()) as Tokens;
    expect((await mcp(access_token)).status).not.toBe(401);
  });

  it('tells the assistant when the person says no, and stores no connection', async () => {
    const browser = new Browser();
    const clientId = await newClient();
    const id = await start(browser, clientId);
    const back = await finish(browser, await browser.api(ANA, `${id}/decline`, {}));
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(await prisma.assistantConnection.count({ where: { clientId } })).toBe(0);
  });

  it('identifies an assistant by its published document, on any local port', async () => {
    const clientId = 'https://code.example/client-metadata';
    const fetchDocument = vi.fn((_url: string, _options: { dispatcher?: unknown }) =>
      Promise.resolve(
        Response.json({
          client_id: clientId,
          client_name: 'Code',
          client_uri: 'https://claude.ai',
          redirect_uris: ['http://localhost/callback'],
          grant_types: ['authorization_code', 'refresh_token', 'urn:something:else'],
          scope: 'openid something',
          token_endpoint_auth_method: 'none',
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchDocument);
    const browser = new Browser();
    const redirect_uri = 'http://localhost:3118/callback';
    const id = await start(browser, clientId, { redirect_uri });
    expect(fetchDocument.mock.calls[0][1].dispatcher).toBeTruthy();
    // Null, although the document says it comes from claude.ai.
    expect(await (await browser.api(ANA, id)).json()).toMatchObject({ name: 'Code', domain: null });

    const back = await finish(browser, await browser.api(ANA, `${id}/grant`, YES));
    const res = await redeem(clientId, back.searchParams.get('code')!, { redirect_uri });
    expect(res.status).toBe(200);
  });
});

describe('refusing', () => {
  it('does not let one person answer a request started in another browser', async () => {
    const attacker = new Browser();
    const id = await start(attacker, await newClient());
    const victim = new Browser();
    expect((await victim.api(ANA, id)).status).toBe(404);
    expect((await victim.api(ANA, `${id}/grant`, YES)).status).toBe(404);
    // Even one who is in the middle of connecting something of their own.
    await start(victim, await newClient());
    expect((await victim.api(ANA, `${id}/grant`, YES)).status).toBe(404);
  });

  it('takes one answer per request, even when two arrive together', async () => {
    const browser = new Browser();
    const clientId = await newClient();
    const id = await start(browser, clientId);
    const answers = await Promise.all([1, 2, 3].map(() => browser.api(ANA, `${id}/grant`, YES)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 404, 404]);
    expect((await browser.api(ANA, id)).status).toBe(404);
    expect(await prisma.assistantConnection.count({ where: { clientId } })).toBe(1);
  });

  it('needs a signed-in person', async () => {
    const browser = new Browser();
    const id = await start(browser, await newClient());
    const res = await browser.go(`${origin}/me/assistant-requests/${id}`);
    expect(res.status).toBe(401);
  });

  it.each([
    ['a permission that was not requested', { permissions: ['read', 'plans'] }],
    ['no permission', { permissions: [] }],
    ['no trips', { allTrips: false }],
    ["someone else's trip", { allTrips: false, tripIds: [TRIP, BENS_TRIP] }],
  ])('refuses %s and leaves the request open', async (_what, bad) => {
    const browser = new Browser();
    const id = await start(browser, await newClient(), { scope: 'read' });
    expect((await browser.api(ANA, `${id}/grant`, { ...YES, ...bad })).status).toBe(400);
    expect((await browser.api(ANA, id)).status).toBe(200);
  });

  it('caps what is offered and what is held at the deployment switch', async () => {
    const { access_token } = await connect(ANA, { permissions: ['read', 'plans'] });
    vi.stubEnv(ASSISTANT_ACCESS, 'read');
    const held = await app.get(AssistantConnectionsService).authenticate(access_token);
    expect(held?.permissions).toEqual(['read']);

    const browser = new Browser();
    const id = await start(browser, await newClient());
    expect(await (await browser.api(ANA, id)).json()).toMatchObject({ permissions: ['read'] });
    const over = await browser.api(ANA, `${id}/grant`, { ...YES, permissions: ['read', 'plans'] });
    expect(over.status).toBe(400);
  });

  it.each([
    ['an unregistered redirect address', { redirect_uri: 'https://evil.example/callback' }],
    ['an unknown client', { client_id: 'nobody' }],
  ])('never sends the browser to %s', async (_what, extra) => {
    const res = await new Browser().go(authorizeUrl(await newClient(), extra));
    expect(res.headers.get('location')).toMatch(/\/assistant\/permission\/invalid$/);
  });

  it.each([
    ['no PKCE', { code_challenge: undefined, code_challenge_method: undefined }],
    ['plain PKCE', { code_challenge: verifier, code_challenge_method: 'plain' }],
    ['another resource', { resource: 'https://elsewhere.example/mcp' }],
  ])('returns an error for %s', async (_what, extra) => {
    const res = await new Browser().go(authorizeUrl(await newClient(), extra));
    const back = new URL(res.headers.get('location')!);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('error')).toBeTruthy();
  });

  it.each([
    'http://assistant.example/callback',
    'javascript:alert(1)',
    'data:text/html,x',
    'https://assistant.example/callback#x',
  ])('refuses to register %s', async (uri) => {
    expect((await register({ redirect_uris: [uri] })).status).toBe(400);
  });

  it('issues no secret unless one is asked for, and holds the assistant to it if so', async () => {
    expect(await (await register()).json()).not.toHaveProperty('client_secret');

    const secret = { token_endpoint_auth_method: 'client_secret_post' };
    const client = (await (await register(secret)).json()) as Record<string, string>;
    const browser = new Browser();
    const id = await start(browser, client.client_id);
    const back = await finish(browser, await browser.api(ANA, `${id}/grant`, YES));
    const code = back.searchParams.get('code')!;
    expect((await redeem(client.client_id, code)).status).toBe(401);
    const { client_secret } = client;
    expect((await redeem(client.client_id, code, { client_secret })).status).toBe(200);
  });

  it('refuses an oversized registration', async () => {
    expect((await register({ client_name: 'x'.repeat(6000) })).status).toBe(413);
  });

  it.each([
    'https://127.0.0.1/client',
    'https://[::1]/client',
    'https://localhost/client',
    'https://assistant.example:8443/client',
    'http://assistant.example/client',
  ])('does not fetch a client document from %s', async (clientId) => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    await new Browser().go(authorizeUrl(clientId));
    expect(fetched).not.toHaveBeenCalled();
  });

  it('does not redeem a code twice or with the wrong proof', async () => {
    const browser = new Browser();
    const clientId = await newClient();
    const id = await start(browser, clientId);
    const back = await finish(browser, await browser.api(ANA, `${id}/grant`, YES));
    const code = back.searchParams.get('code')!;

    const wrong = await redeem(clientId, code, { code_verifier: 'x'.repeat(43) });
    expect(wrong.status).toBe(400);
    const other = await redeem(await newClient(), code);
    expect(other.status).toBe(400);

    const both = await Promise.all([redeem(clientId, code), redeem(clientId, code)]);
    expect(both.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
    expect((await redeem(clientId, code)).status).toBe(400);
  });

  it('answers with only the trips the person picked', async () => {
    const other = `${TRIP}-second`;
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: TRIP } });
    await prisma.trip.create({
      data: { ...trip, id: other, memberships: { create: { userId: ANA.id, role: 'admin' } } },
    });
    const list = async (input: Record<string, unknown>) =>
      callTool((await connect(ANA, input)).access_token, 'list_trips', {});
    expect(await list({ allTrips: true })).toContain(other);
    const picked = await list({ allTrips: false, tripIds: [TRIP] });
    expect(picked).toContain(TRIP);
    expect(picked).not.toContain(other);
  });

  it('changes a trip only for a person who allowed that, and records who did it', async () => {
    const add = async (permissions: string[]) => {
      const { access_token, clientId } = await connect(ANA, { permissions });
      const ideas = [{ title: `Idea from ${permissions}` }];
      await callTool(access_token, 'add_ideas', { trip: TRIP, ideas });
      return clientId;
    };
    await add(['read']);
    expect(await prisma.maybeItem.count({ where: { tripId: TRIP } })).toBe(0);

    const clientId = await add(['read', 'plans']);
    const idea = await prisma.maybeItem.findFirstOrThrow({ where: { tripId: TRIP } });
    const change = await prisma.change.findFirstOrThrow({
      where: { entityId: idea.id },
      include: { assistantRequest: { include: { connection: true } } },
    });
    expect(change.assistantRequest?.connection.clientId).toBe(clientId);
  });

  it('does not accept an app token, a made-up one, or DEV_AUTH at /mcp', async () => {
    vi.stubEnv(DEV_AUTH, '1');
    const appToken = signAccessToken({ sub: ANA.id, email: ANA.email });
    for (const token of [appToken, 'made-up']) {
      const res = await mcp(token);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
    }
  });
});

describe('ending', () => {
  it('stops at once when the person disconnects', async () => {
    const { clientId, access_token, refresh_token } = await connect();
    const { id } = await prisma.assistantConnection.findFirstOrThrow({ where: { clientId } });
    const path = `/me/assistants/${id}`;

    expect((await asUser(BEN, path, { method: 'DELETE' })).status).toBe(404);
    expect((await mcp(access_token)).status).not.toBe(401);

    expect((await asUser(ANA, path, { method: 'DELETE' })).status).toBe(204);
    expect((await mcp(access_token)).status).toBe(401);
    const refused = await refresh(clientId, refresh_token);
    expect(await refused.json()).toMatchObject({ error: 'invalid_grant' });
    expect((await connections()).map((c) => c.id)).not.toContain(id);
    expect((await asUser(ANA, path, { method: 'DELETE' })).status).toBe(404);
    // Kept, because the change log names it.
    expect(await prisma.assistantConnection.count({ where: { id } })).toBe(1);
  });

  it('renews, and ends the connection when an old renewal token comes back', async () => {
    const { clientId, refresh_token } = await connect();
    const next = (await (await refresh(clientId, refresh_token)).json()) as Tokens;
    expect(next.refresh_token).not.toBe(refresh_token);
    expect((await mcp(next.access_token)).status).not.toBe(401);

    expect((await refresh(clientId, refresh_token)).status).toBe(400);
    expect((await mcp(next.access_token)).status).toBe(401);
    expect((await refresh(clientId, next.refresh_token)).status).toBe(400);
  });

  it('leaves the list when the assistant signs itself out', async () => {
    const { clientId, refresh_token } = await connect();
    const { id } = await prisma.assistantConnection.findFirstOrThrow({ where: { clientId } });
    expect((await connections()).map((c) => c.id)).toContain(id);
    const res = await post('/oauth/revoke', { client_id: clientId, token: refresh_token });
    expect(res.status).toBe(200);
    expect((await connections()).map((c) => c.id)).not.toContain(id);
  });

  it('clears what expired and registrations nobody used, and keeps the rest', async () => {
    const { clientId, access_token } = await connect();
    const unused = await newClient();
    const service = app.get(AssistantConnectionsService);
    const old = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
    await prisma.oAuthRecord.updateMany({
      where: { kind: 'Client', id: { in: [clientId, unused] } },
      data: { createdAt: old },
    });
    const expired = { kind: 'AccessToken', id: `expired-${tag}` };
    await prisma.oAuthRecord.create({ data: { ...expired, payload: {}, expiresAt: old } });

    await service.sweep();
    const left = await prisma.oAuthRecord.findMany({
      where: { id: { in: [clientId, unused, expired.id] } },
    });
    expect(left.map((r) => r.id)).toEqual([clientId]);
    expect((await mcp(access_token)).status).not.toBe(401);
  });
});
