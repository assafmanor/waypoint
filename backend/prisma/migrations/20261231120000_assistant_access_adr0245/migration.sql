-- ADR-0245: everything assistant access stores, in one migration, so the threads that build on it
-- never touch the schema. Additive only; the switches default to today's behaviour.
-- CreateEnum
CREATE TYPE "AssistantPermission" AS ENUM ('read', 'plans', 'bookings');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('pending', 'approved', 'declined', 'expired', 'stale');

-- CreateEnum
CREATE TYPE "ApprovalChannel" AS ENUM ('assistant', 'page');

-- AlterTable
ALTER TABLE "Change" ADD COLUMN     "assistantRequestId" TEXT;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "assistantSecretsAllowed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "assistantsAllowed" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "AssistantConnection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "oauthGrantId" TEXT,
    "name" TEXT NOT NULL,
    "domain" TEXT,
    "permissions" "AssistantPermission"[],
    "allTrips" BOOLEAN NOT NULL,
    "tripIds" TEXT[],
    "secretsAllowed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AssistantConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OAuthRecord" (
    "kind" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "grantId" TEXT,
    "uid" TEXT,
    "userCode" TEXT,
    "consumedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OAuthRecord_pkey" PRIMARY KEY ("kind","id")
);

-- CreateTable
CREATE TABLE "AssistantRequest" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    "undoneBy" TEXT,

    CONSTRAINT "AssistantRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PendingApproval" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "operations" JSONB NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "answeredAt" TIMESTAMP(3),
    "answeredVia" "ApprovalChannel",

    CONSTRAINT "PendingApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AssistantConnection_oauthGrantId_key" ON "AssistantConnection"("oauthGrantId");

-- CreateIndex
CREATE INDEX "AssistantConnection_userId_idx" ON "AssistantConnection"("userId");

-- CreateIndex
CREATE INDEX "OAuthRecord_grantId_idx" ON "OAuthRecord"("grantId");

-- CreateIndex
CREATE INDEX "OAuthRecord_kind_uid_idx" ON "OAuthRecord"("kind", "uid");

-- CreateIndex
CREATE INDEX "OAuthRecord_kind_userCode_idx" ON "OAuthRecord"("kind", "userCode");

-- CreateIndex
CREATE INDEX "OAuthRecord_expiresAt_idx" ON "OAuthRecord"("expiresAt");

-- CreateIndex
CREATE INDEX "AssistantRequest_connectionId_idx" ON "AssistantRequest"("connectionId");

-- CreateIndex
CREATE INDEX "AssistantRequest_tripId_createdAt_idx" ON "AssistantRequest"("tripId", "createdAt");

-- CreateIndex
CREATE INDEX "PendingApproval_userId_status_idx" ON "PendingApproval"("userId", "status");

-- CreateIndex
CREATE INDEX "PendingApproval_tripId_idx" ON "PendingApproval"("tripId");

-- CreateIndex
CREATE INDEX "PendingApproval_connectionId_idx" ON "PendingApproval"("connectionId");

-- CreateIndex
CREATE INDEX "Change_assistantRequestId_idx" ON "Change"("assistantRequestId");

-- AddForeignKey
ALTER TABLE "Change" ADD CONSTRAINT "Change_assistantRequestId_fkey" FOREIGN KEY ("assistantRequestId") REFERENCES "AssistantRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConnection" ADD CONSTRAINT "AssistantConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantRequest" ADD CONSTRAINT "AssistantRequest_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AssistantConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantRequest" ADD CONSTRAINT "AssistantRequest_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PendingApproval" ADD CONSTRAINT "PendingApproval_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AssistantConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PendingApproval" ADD CONSTRAINT "PendingApproval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PendingApproval" ADD CONSTRAINT "PendingApproval_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

