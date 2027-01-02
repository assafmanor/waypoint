import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Prisma, type Document as PrismaDocument } from '@prisma/client';
import {
  ENTITY_TYPE,
  ERROR_CODE,
  isAllowedDocumentMimeType,
  type CreateDocumentInput,
  type DocumentSummary,
  type TripDocument,
  type UpdateDocumentInput,
} from '@waypoint/shared';
import { decryptAtRest, documentKeys, encryptAtRest } from '../common/crypto.util';
import { PrismaService } from '../prisma/prisma.service';
import { ChangeService } from '../sync/change.service';
import { toDocumentSummaryDto } from '../trips/trips.mapper';
import { deleteObject, getObject, putObject } from '../common/storage';

const toDocumentDto = (d: PrismaDocument): TripDocument => ({
  ...toDocumentSummaryDto(d),
  fileRef: d.fileRef,
});

function encryptNumber(number: string | undefined): string | null {
  if (!number) return null;
  const keys = documentKeys();
  return encryptAtRest(number, keys.current, keys.name);
}

export interface UploadedFile {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

/** Reject any upload outside the document allow-list before it is encrypted or
 *  stored (backend-review B-03), so an executable "document" (HTML/SVG/XHTML)
 *  never reaches storage and no orphan blob is written for a rejected type. */
function assertAllowedMime(mimeType: string): void {
  if (!isAllowedDocumentMimeType(mimeType)) {
    throw new UnsupportedMediaTypeException({
      error: {
        code: ERROR_CODE.UNSUPPORTED_MEDIA_TYPE,
        message: `Unsupported file type: ${mimeType}`,
      },
    });
  }
}

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly changes: ChangeService,
  ) {}

  async list(tripId: string): Promise<DocumentSummary[]> {
    const documents = await this.prisma.document.findMany({
      where: { tripId },
      orderBy: { createdAt: 'asc' },
    });
    return documents.map(toDocumentSummaryDto);
  }

  async create(
    tripId: string,
    actorUserId: string,
    input: CreateDocumentInput,
    file: UploadedFile,
  ): Promise<TripDocument> {
    assertAllowedMime(file.mimetype);
    await this.assertOwnerIsMember(tripId, input.ownerUserId);
    const id = input.id ?? randomUUID();

    // Idempotent re-POST (ADR-0018/0056): an offline-outbox flush can retry an
    // upload whose first attempt already landed. If this client id already exists,
    // return it as already-applied *before* encrypting + storing bytes — so a retry
    // never orphans a second blob that no row references.
    const existing = await this.prisma.document.findFirst({ where: { id, tripId } });
    if (existing) return toDocumentDto(existing);

    const fileRef = randomUUID();
    const keys = documentKeys();
    const encrypted = encryptAtRest(file.buffer.toString('base64'), keys.current, keys.name);
    await putObject(fileRef, Buffer.from(encrypted, 'base64'));

    try {
      const { entity } = await this.changes.mutate({
        tripId,
        actorUserId,
        entityType: ENTITY_TYPE.DOCUMENT,
        entityId: id,
        action: 'create',
        // **The whole row, not the input** (field report #33). Both devices build their
        // document row from this payload — the uploader's included, since the outbox flush
        // discards `uploadDocument`'s response and waits for its own WS echo — and a payload
        // without `updatedAt` gave every fresh upload a row with no version to read content
        // by (ADR-0055 keys the client blob cache on it).
        after: toDocumentSummaryDto,
        apply: (tx) =>
          tx.document.create({
            data: {
              id,
              tripId,
              type: input.type,
              title: input.title,
              fileRef,
              mimeType: file.mimetype,
              sizeBytes: file.size,
              ownerUserId: input.ownerUserId,
              expiresOn: input.expiresOn,
              numberEnc: encryptNumber(input.number),
              updatedBy: actorUserId,
            },
          }),
      });
      return toDocumentDto(entity);
    } catch (err) {
      // Lost a concurrent race on the same client id (the pre-check missed a
      // near-simultaneous first POST): the row exists now, so the blob we just
      // stored is an orphan. Drop it and return the winning row (ADR-0056).
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        await deleteObject(fileRef).catch(() => undefined);
        return toDocumentDto(await this.requireDocument(tripId, id));
      }
      throw err;
    }
  }

  /** Rename / change type, and optionally replace the file (ADR-0052). A new file
   *  is encrypted to a fresh blob and swapped in; the old blob is deleted only
   *  after the row commits, so a mid-flight failure orphans a blob rather than
   *  losing the document (same posture as create). */
  async update(
    tripId: string,
    actorUserId: string,
    documentId: string,
    input: UpdateDocumentInput,
    file: UploadedFile | undefined,
  ): Promise<TripDocument> {
    const existing = await this.requireDocument(tripId, documentId);

    let fileFields: { fileRef: string; mimeType: string; sizeBytes: number } | undefined;
    if (file) {
      assertAllowedMime(file.mimetype);
      const fileRef = randomUUID();
      const keys = documentKeys();
      const encrypted = encryptAtRest(file.buffer.toString('base64'), keys.current, keys.name);
      await putObject(fileRef, Buffer.from(encrypted, 'base64'));
      fileFields = { fileRef, mimeType: file.mimetype, sizeBytes: file.size };
    }

    const { entity } = await this.changes.mutate({
      tripId,
      actorUserId,
      entityType: ENTITY_TYPE.DOCUMENT,
      entityId: documentId,
      action: 'update',
      before: toDocumentSummaryDto(existing),
      // Symmetric with `before`, and for the same reason `create` states the row: a rename
      // that publishes only the fields it changed leaves every peer's `updatedAt` at the
      // value it had before the edit.
      after: toDocumentSummaryDto,
      apply: (tx) =>
        tx.document.update({
          where: { id: documentId },
          data: {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.type !== undefined ? { type: input.type } : {}),
            ...(input.expiresOn !== undefined ? { expiresOn: input.expiresOn || null } : {}),
            ...(input.number !== undefined ? { numberEnc: encryptNumber(input.number) } : {}),
            ...(fileFields ?? {}),
            updatedBy: actorUserId,
          },
        }),
    });

    if (fileFields) await deleteObject(existing.fileRef).catch(() => undefined);
    return toDocumentDto(entity);
  }

  /** Delete the row and its encrypted blob (ADR-0015/0034 — no orphaned ciphertext). */
  async remove(tripId: string, actorUserId: string, documentId: string): Promise<void> {
    const existing = await this.requireDocument(tripId, documentId);
    await this.changes.mutate({
      tripId,
      actorUserId,
      entityType: ENTITY_TYPE.DOCUMENT,
      entityId: documentId,
      action: 'delete',
      before: toDocumentSummaryDto(existing),
      apply: (tx) => tx.document.delete({ where: { id: documentId } }),
    });
    await deleteObject(existing.fileRef).catch(() => undefined);
  }

  async getNumber(tripId: string, documentId: string): Promise<{ number: string | null }> {
    const { numberEnc } = await this.requireDocument(tripId, documentId);
    if (!numberEnc) return { number: null };
    const keys = documentKeys();
    return { number: decryptAtRest(numberEnc, keys.current, keys.name, keys.previous) };
  }

  async getContent(
    tripId: string,
    documentId: string,
  ): Promise<{ buffer: Buffer; mimeType: string; title: string }> {
    const document = await this.requireDocument(tripId, documentId);
    // The row exists but its blob may not (storage misconfigured, or a blob lost to
    // an ephemeral filesystem on redeploy — the failure mode ADR-0031's S3 choice
    // guards against). Surface a clean 404 rather than leaking a raw ENOENT 500.
    let stored: Buffer;
    try {
      stored = await getObject(document.fileRef);
    } catch {
      throw new NotFoundException('Document content unavailable');
    }
    const keys = documentKeys();
    const decrypted = decryptAtRest(
      stored.toString('base64'),
      keys.current,
      keys.name,
      keys.previous,
    );
    return {
      buffer: Buffer.from(decrypted, 'base64'),
      mimeType: document.mimeType,
      title: document.title,
    };
  }

  /** A document's `ownerUserId` (client-supplied) must be a member of the trip
   *  (B-13) — otherwise a document could be attributed to a non-member. */
  private async assertOwnerIsMember(tripId: string, ownerUserId?: string): Promise<void> {
    if (!ownerUserId) return;
    const membership = await this.prisma.membership.findUnique({
      where: { tripId_userId: { tripId, userId: ownerUserId } },
      select: { id: true },
    });
    if (!membership) {
      throw new BadRequestException(`ownerUserId is not a member of this trip: ${ownerUserId}`);
    }
  }

  private async requireDocument(tripId: string, documentId: string): Promise<PrismaDocument> {
    const document = await this.prisma.document.findFirst({
      where: { id: documentId, tripId },
    });
    if (!document) throw new NotFoundException('Document not found');
    return document;
  }
}
