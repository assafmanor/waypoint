import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { decryptAtRest } from '../common/crypto.util';
import { requireEnv, TOKEN_ENCRYPTION_KEY } from '../common/env';
import { EnrichmentImagePipeline } from '../enrichment/image-pipeline';
import { EnrichmentFetcher } from '../enrichment/outbound-fetch';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import * as googleClient from './google-oauth.client';
import { verifyAccessToken } from './token.util';

// The live map build is the server's answer, not a constant, so `/me` reads it from
// `map/planet.ts` (ADR-0187 §1 amendment). Stubbed: nothing here should touch upstream.
vi.mock('../map/planet', () => ({
  livePlanetBuild: () => '20260821',
  archiveVintage: () => 'v7',
}));

vi.mock('./google-oauth.client', async () => {
  const actual = await vi.importActual<typeof googleClient>('./google-oauth.client');
  return {
    ...actual,
    exchangeGoogleCode: vi.fn(),
    fetchGoogleUserinfo: vi.fn(),
    revokeGoogleToken: vi.fn(),
  };
});

const GOOGLE_TOKENS = {
  access_token: 'g-access-token',
  refresh_token: 'g-refresh-token',
  id_token: 'g-id-token',
  expires_in: 3600,
  scope: 'openid email profile',
};

function fakeUserinfo(sub: string, email: string, emailVerified = true) {
  return { sub, email, email_verified: emailVerified, name: 'Test User' };
}

describe('AuthService', () => {
  const prisma = new PrismaService();
  // The image pipeline is a REAL one over a fetcher that never reaches a socket: these specs
  // are about what the rows and the bytes do, and an outbound call inside them would be a
  // network dependency in a DB test. The Google-copy path has its own spec.
  const service = new AuthService(prisma, new EnrichmentImagePipeline(new EnrichmentFetcher()));
  const createdUserIds: string[] = [];

  beforeEach(() => {
    vi.mocked(googleClient.exchangeGoogleCode).mockResolvedValue(GOOGLE_TOKENS);
    vi.mocked(googleClient.revokeGoogleToken).mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds.splice(0) } } });
  });

  it('upserts User + AuthIdentity and issues a session on first sign-in', async () => {
    const sub = `sub-${randomUUID()}`;
    const email = `${randomUUID()}@example.com`;
    vi.mocked(googleClient.fetchGoogleUserinfo).mockResolvedValue(fakeUserinfo(sub, email));

    const result = await service.handleGoogleCallback('code', 'verifier');
    expect(result).not.toBeNull();

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    createdUserIds.push(user.id);

    const identity = await prisma.authIdentity.findUniqueOrThrow({
      where: { provider_providerAccountId: { provider: 'google', providerAccountId: sub } },
    });
    expect(identity.scopes).toEqual(['openid', 'email', 'profile']);
    const tokenKey = requireEnv(TOKEN_ENCRYPTION_KEY);
    expect(decryptAtRest(identity.refreshTokenEnc!, tokenKey, TOKEN_ENCRYPTION_KEY)).toBe(
      'g-refresh-token',
    );

    const payload = verifyAccessToken(result!.accessToken);
    expect(payload).toEqual({ sub: user.id, email });

    const sessions = await prisma.session.findMany({ where: { userId: user.id } });
    expect(sessions).toHaveLength(1);
  });

  // B-12: account-linking keys on email, so an unverified Google email must be
  // rejected — otherwise it could link into a real user's account.
  it('rejects an unverified Google email and provisions nothing', async () => {
    const sub = `sub-${randomUUID()}`;
    const email = `${randomUUID()}@example.com`;
    vi.mocked(googleClient.fetchGoogleUserinfo).mockResolvedValue(fakeUserinfo(sub, email, false));

    await expect(service.handleGoogleCallback('code', 'verifier')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
  });

  it('returns null (needs consent retry) when Google omits a refresh token and none is stored', async () => {
    const sub = `sub-${randomUUID()}`;
    const email = `${randomUUID()}@example.com`;
    vi.mocked(googleClient.fetchGoogleUserinfo).mockResolvedValue(fakeUserinfo(sub, email));
    vi.mocked(googleClient.exchangeGoogleCode).mockResolvedValue({
      ...GOOGLE_TOKENS,
      refresh_token: undefined,
    });

    const result = await service.handleGoogleCallback('code', 'verifier');
    expect(result).toBeNull();

    const user = await prisma.user.findUnique({ where: { email } });
    if (user) createdUserIds.push(user.id);
  });

  const signIn = async () => {
    const email = `${randomUUID()}@example.com`;
    vi.mocked(googleClient.fetchGoogleUserinfo).mockResolvedValue(
      fakeUserinfo(`sub-${randomUUID()}`, email),
    );
    const { refreshToken } = (await service.handleGoogleCallback('code', 'verifier'))!;
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    createdUserIds.push(user.id);
    return { refreshToken, userId: user.id };
  };

  it('keeps a client signed in when the reply to its refresh was lost, however often', async () => {
    const { refreshToken } = await signIn();
    const lost = await service.refresh(refreshToken);
    const lostAgain = await service.refresh(refreshToken);
    const received = await service.refresh(refreshToken);
    expect(lostAgain.refreshToken).toBe(lost.refreshToken);
    expect(received.refreshToken).toBe(lost.refreshToken);

    await expect(service.refresh(received.refreshToken)).resolves.toBeDefined();
  });

  it('gives concurrent refreshes of one token the same successor, and it works', async () => {
    const { refreshToken } = await signIn();
    const all = await Promise.all(Array.from({ length: 5 }, () => service.refresh(refreshToken)));
    expect(new Set(all.map((r) => r.refreshToken)).size).toBe(1);
    await expect(service.refresh(all[0]!.refreshToken)).resolves.toBeDefined();
  });

  it('logout after a lost reply ends the session the client no longer holds', async () => {
    const { refreshToken, userId } = await signIn();
    const lost = await service.refresh(refreshToken);
    await service.logout(refreshToken);
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
    await expect(service.refresh(lost.refreshToken)).rejects.toThrow(UnauthorizedException);
  });

  it('rotates the refresh token, and the old one dies once the new one is used', async () => {
    const sub = `sub-${randomUUID()}`;
    const email = `${randomUUID()}@example.com`;
    vi.mocked(googleClient.fetchGoogleUserinfo).mockResolvedValue(fakeUserinfo(sub, email));
    const first = await service.handleGoogleCallback('code', 'verifier');
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    createdUserIds.push(user.id);

    const rotated = await service.refresh(first!.refreshToken);
    expect(rotated.refreshToken).not.toEqual(first!.refreshToken);
    expect(verifyAccessToken(rotated.accessToken)?.sub).toBe(user.id);

    await service.refresh(rotated.refreshToken);
    await expect(service.refresh(first!.refreshToken)).rejects.toThrow(UnauthorizedException);
  });

  it('logout deletes the session and clears + revokes the Google refresh token', async () => {
    const sub = `sub-${randomUUID()}`;
    const email = `${randomUUID()}@example.com`;
    vi.mocked(googleClient.fetchGoogleUserinfo).mockResolvedValue(fakeUserinfo(sub, email));
    const result = await service.handleGoogleCallback('code', 'verifier');
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    createdUserIds.push(user.id);

    await service.logout(result!.refreshToken);

    expect(googleClient.revokeGoogleToken).toHaveBeenCalledWith('g-refresh-token');
    const sessions = await prisma.session.findMany({ where: { userId: user.id } });
    expect(sessions).toHaveLength(0);
    const identity = await prisma.authIdentity.findUniqueOrThrow({
      where: { provider_providerAccountId: { provider: 'google', providerAccountId: sub } },
    });
    expect(identity.refreshTokenEnc).toBeNull();
  });

  it('logout still signs out when no key can open the stored Google token', async () => {
    const sub = `sub-${randomUUID()}`;
    const email = `${randomUUID()}@example.com`;
    vi.mocked(googleClient.fetchGoogleUserinfo).mockResolvedValue(fakeUserinfo(sub, email));
    const result = await service.handleGoogleCallback('code', 'verifier');
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    createdUserIds.push(user.id);
    vi.mocked(googleClient.revokeGoogleToken).mockClear();
    vi.stubEnv(TOKEN_ENCRYPTION_KEY, Buffer.alloc(32, 9).toString('base64'));

    try {
      await expect(service.logout(result!.refreshToken)).resolves.toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }

    expect(googleClient.revokeGoogleToken).not.toHaveBeenCalled();
    const identity = await prisma.authIdentity.findUniqueOrThrow({
      where: { provider_providerAccountId: { provider: 'google', providerAccountId: sub } },
    });
    expect(identity.refreshTokenEnc).toBeNull();
  });

  it('logout is idempotent for an unknown/already-invalidated refresh token', async () => {
    await expect(service.logout('not-a-real-token')).resolves.toBeUndefined();
  });

  it('getMe returns the user and their memberships', async () => {
    const sub = `sub-${randomUUID()}`;
    const email = `${randomUUID()}@example.com`;
    vi.mocked(googleClient.fetchGoogleUserinfo).mockResolvedValue(fakeUserinfo(sub, email));
    await service.handleGoogleCallback('code', 'verifier');
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    createdUserIds.push(user.id);

    const me = await service.getMe(user.id);
    expect(me.user.id).toBe(user.id);
    expect(me.memberships).toEqual([]);
    // What this server can do about the map: which live planet build it is serving. The client
    // builds its detail URL from this rather than from a build id compiled into the bundle —
    // upstream deletes a daily after about a week, and a pinned one took every label off the
    // online map (ADR-0187 §1 amendment).
    // …and which vintage of the OFFLINE archives it is cutting, so a device can tell that the
    // map it downloaded has been superseded (ADR-0186 §6 amendment).
    expect(me.map).toEqual({ liveBuild: '20260821', archiveVintage: 'v7' });
  });
});
