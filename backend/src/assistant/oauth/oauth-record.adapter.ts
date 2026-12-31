import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { errors, type Adapter, type AdapterPayload } from 'oidc-provider';
import type { PrismaService } from '../../prisma/prisma.service';

/** A client id is public. Every other id IS the credential (a token, a code, a cookie value), so
 *  only its hash is stored, as for our own refresh tokens (ADR-0020). */
const PUBLIC_ID_KIND = 'Client';

export const recordId = (kind: string, id: string): string =>
  kind === PUBLIC_ID_KIND ? id : createHash('sha256').update(id).digest('hex');

/** `oidc-provider`'s storage, in the one `OAuthRecord` table. */
export class OAuthRecordAdapter implements Adapter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kind: string,
  ) {}

  private key(id: string) {
    return { kind_id: { kind: this.kind, id: recordId(this.kind, id) } };
  }

  async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
    const { jti: _credential, ...stored } = payload;
    const data = {
      payload: stored as Prisma.InputJsonObject,
      grantId: payload.grantId ?? null,
      expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
    };
    await this.prisma.oAuthRecord.upsert({
      where: this.key(id),
      create: { ...this.key(id).kind_id, ...data },
      update: data,
    });
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    const row = await this.prisma.oAuthRecord.findUnique({ where: this.key(id) });
    if (!row) return undefined;
    return {
      ...(row.payload as AdapterPayload),
      ...(this.kind !== PUBLIC_ID_KIND && { jti: id }),
      ...(row.consumedAt && { consumed: Math.floor(row.consumedAt.getTime() / 1000) }),
    };
  }

  /** The library reads "already used?" and marks it used in two steps, so two exchanges of one
   *  code could both pass. The loser is refused here. A refresh token is left lenient: assistants
   *  do refresh twice at once, and refusing one would disconnect an honest person. */
  async consume(id: string): Promise<void> {
    const { count } = await this.prisma.oAuthRecord.updateMany({
      where: { ...this.key(id).kind_id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (count === 0 && this.kind === 'AuthorizationCode') {
      throw new errors.InvalidGrant('authorization code already used');
    }
  }

  async destroy(id: string): Promise<void> {
    await this.prisma.oAuthRecord.deleteMany({ where: this.key(id).kind_id });
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await this.prisma.oAuthRecord.deleteMany({ where: { kind: this.kind, grantId } });
  }

  // Only for tokens that end with a browser session and for device codes. We issue neither.
  findByUid(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
  findByUserCode(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
}
