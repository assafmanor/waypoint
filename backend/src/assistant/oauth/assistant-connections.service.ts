import {
  BadRequestException,
  Injectable,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import type { AssistantConnection as ConnectionRow } from '@prisma/client';
import {
  ERROR_CODE,
  type AssistantConnection,
  type AssistantPermission,
  type AssistantPermissionRequest,
  type GrantAssistantInput,
} from '@waypoint/shared';
import type { Request, Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { allowedPermissions, mcpResource } from './oauth-metadata';
import { OAuthProviderService } from './oauth-provider.service';
import { recordId } from './oauth-record.adapter';

const HOUR_MS = 60 * 60 * 1000;
const LAST_USED_STEP_MS = 60 * 1000;
/** A registration nobody connected with. Kept a few days for someone who adds the address now
 *  and signs in later. */
const UNUSED_CLIENT_MS = 3 * 24 * HOUR_MS;
const MAX_NAME_LENGTH = 60;
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** What a person connected, from their yes on the permission page to disconnecting. */
@Injectable()
export class AssistantConnectionsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(AssistantConnectionsService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly oauth: OAuthProviderService,
  ) {}

  async getRequest(req: Request, res: Response, id: string): Promise<AssistantPermissionRequest> {
    const { request } = await this.open(req, res, id);
    return request;
  }

  async grant(
    req: Request,
    res: Response,
    id: string,
    userId: string,
    input: GrantAssistantInput,
  ): Promise<string> {
    const { interaction, request } = await this.open(req, res, id);
    const permissions = [...new Set(input.permissions)];
    if (!permissions.every((p) => request.permissions.includes(p))) {
      throw invalid('A permission was not requested or is not available');
    }
    const tripIds = input.allTrips ? [] : [...new Set(input.tripIds)];
    if (!input.allTrips) await this.assertOwnTrips(userId, tripIds);

    await this.claim(id);

    const { Grant } = this.oauth.provider;
    const clientId = String(interaction.params.client_id);
    const grant = new Grant({ accountId: userId, clientId });
    const asked = String(interaction.params.scope ?? '').split(' ');
    const refused = asked.filter((s) => !permissions.includes(s as AssistantPermission));
    for (const resource of [interaction.params.resource ?? mcpResource()].flat()) {
      grant.addResourceScope(String(resource), permissions.join(' '));
      // Named as refused, or the library asks the question again.
      if (refused.length) grant.rejectResourceScope(String(resource), refused.join(' '));
    }
    grant.addOIDCScope(asked.filter((s) => s === 'offline_access' || s === 'openid').join(' '));
    const oauthGrantId = await grant.save();

    await this.prisma.assistantConnection.create({
      data: {
        userId,
        clientId,
        oauthGrantId,
        name: request.name,
        domain: request.domain,
        permissions,
        allTrips: input.allTrips,
        tripIds,
        secretsAllowed: input.secretsAllowed,
        documentNamesAllowed: input.documentNamesAllowed && permissions.includes('read'),
      },
    });

    interaction.result = {
      login: { accountId: userId, remember: false },
      consent: { grantId: oauthGrantId },
    };
    await interaction.persist();
    return interaction.returnTo;
  }

  async decline(req: Request, res: Response, id: string): Promise<string> {
    const { interaction } = await this.open(req, res, id);
    await this.claim(id);
    interaction.result = { error: 'access_denied', error_description: 'The person said no' };
    await interaction.persist();
    return interaction.returnTo;
  }

  /** The waiting request, if THIS browser started it. Without that check, someone could send
   *  their own link to another person and collect a token for that person's trips. */
  private async open(req: Request, res: Response, id: string) {
    const { provider } = this.oauth;
    try {
      const interaction = await provider.interactionDetails(req, res);
      if (interaction.uid !== id || interaction.result) throw new Error('not this request');
      const client = await provider.Client.find(String(interaction.params.client_id));
      if (!client) throw new Error('unknown client');

      const asked = String(interaction.params.scope ?? '').split(' ');
      const domain = domainOf(String(interaction.params.redirect_uri));
      const request: AssistantPermissionRequest = {
        id,
        name: cleanName(client.clientName) || domain || 'AI',
        domain,
        permissions: allowedPermissions().filter((p) => asked.includes(p)),
      };
      return { interaction, request };
    } catch (err) {
      this.log.debug(`permission request unusable: ${(err as Error).message}`);
      throw new NotFoundException();
    }
  }

  /** One answer per request, even when two arrive together. */
  private async claim(id: string): Promise<void> {
    const { count } = await this.prisma.oAuthRecord.updateMany({
      where: { kind: 'Interaction', id: recordId('Interaction', id), consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException();
  }

  private async assertOwnTrips(userId: string, tripIds: string[]): Promise<void> {
    if (tripIds.length === 0) throw invalid('Choose at least one trip');
    const own = await this.prisma.membership.count({ where: { userId, tripId: { in: tripIds } } });
    if (own !== tripIds.length) throw invalid('Unknown trip');
  }

  /** Only what still works: a connection whose assistant never finished, signed itself out or
   *  went unused too long has no live token left. */
  async list(userId: string): Promise<Omit<AssistantConnection, 'waiting'>[]> {
    const rows = await this.prisma.assistantConnection.findMany({
      where: { userId, revokedAt: null, oauthGrantId: { not: null } },
      orderBy: { createdAt: 'desc' },
    });
    const live = await this.prisma.oAuthRecord.findMany({
      where: {
        kind: { in: ['AccessToken', 'RefreshToken'] },
        grantId: { in: rows.map((r) => r.oauthGrantId!) },
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { grantId: true },
      distinct: ['grantId'],
    });
    const liveGrants = new Set(live.map((r) => r.grantId));
    return rows.filter((r) => liveGrants.has(r.oauthGrantId)).map(toConnectionDto);
  }

  async disconnect(userId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.assistantConnection.findFirst({
        where: { id, userId, revokedAt: null },
      });
      if (!row) throw new NotFoundException();
      await tx.assistantConnection.update({ where: { id }, data: { revokedAt: new Date() } });
      if (!row.oauthGrantId) return;
      await tx.oAuthRecord.deleteMany({
        where: {
          OR: [
            { grantId: row.oauthGrantId },
            { kind: 'Grant', id: recordId('Grant', row.oauthGrantId) },
          ],
        },
      });
    });
  }

  /** The connection behind an assistant's token, or null. `permissions` comes back capped by the
   *  deployment's switch. */
  async authenticate(token: string): Promise<ConnectionRow | null> {
    const found = await this.oauth.provider.AccessToken.find(token);
    if (!found?.grantId || !found.isValid || found.aud !== mcpResource()) return null;
    const row = await this.prisma.assistantConnection.findUnique({
      where: { oauthGrantId: found.grantId },
    });
    if (!row || row.revokedAt || row.userId !== found.accountId) return null;

    const now = Date.now();
    if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > LAST_USED_STEP_MS) {
      await this.prisma.assistantConnection.updateMany({
        where: { id: row.id },
        data: { lastUsedAt: new Date(now) },
      });
    }
    const allowed = allowedPermissions();
    return { ...row, permissions: row.permissions.filter((p) => allowed.includes(p)) };
  }

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV !== 'production') return;
    this.timer = setInterval(() => {
      this.sweep().catch((err) => this.log.error(`sign-in cleanup failed: ${String(err)}`));
    }, HOUR_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The library never deletes what expired. A client stays while any connection, even an ended
   *  one, came from it: assistants reuse their registration to connect again. */
  async sweep(nowMs = Date.now()): Promise<void> {
    await this.prisma.oAuthRecord.deleteMany({ where: { expiresAt: { lt: new Date(nowMs) } } });
    await this.prisma.$executeRaw`
      DELETE FROM "OAuthRecord" r
      WHERE r."kind" = 'Client' AND r."createdAt" < ${new Date(nowMs - UNUSED_CLIENT_MS)}
        AND NOT EXISTS (SELECT 1 FROM "AssistantConnection" a WHERE a."clientId" = r."id")`;
  }
}

const invalid = (message: string) =>
  new BadRequestException({ error: { code: ERROR_CODE.VALIDATION_ERROR, message } });

/** Who receives the answer. The redirect address decides that; a name or a website the assistant
 *  gave for itself does not. Null for a program on the person's own computer. */
function domainOf(redirectUri: string): string | null {
  const url = URL.parse(redirectUri);
  if (url?.protocol !== 'https:' || LOOPBACK_HOSTS.includes(url.hostname)) return null;
  return url.hostname;
}

/** Any stranger can choose this text, and it stands beside our own words. Control and direction
 *  characters go, so it cannot reorder the sentence around it. */
function cleanName(name: string | undefined): string {
  const text = (name ?? '').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, MAX_NAME_LENGTH).join('');
}

const toConnectionDto = (row: ConnectionRow): Omit<AssistantConnection, 'waiting'> => ({
  id: row.id,
  name: row.name,
  domain: row.domain,
  permissions: row.permissions,
  allTrips: row.allTrips,
  tripIds: row.tripIds,
  secretsAllowed: row.secretsAllowed,
  createdAt: row.createdAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});
