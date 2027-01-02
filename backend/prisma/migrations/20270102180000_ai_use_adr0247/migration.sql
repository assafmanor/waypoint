-- ADR-0247: what Travelive's own AI calls cost, and who made them. Never what was in them.
-- CreateEnum
CREATE TYPE "AiOutcome" AS ENUM ('running', 'answered', 'unusable', 'failed');

-- CreateTable
CREATE TABLE "AiUse" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "job" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "outcome" "AiOutcome" NOT NULL DEFAULT 'running',
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costMicroUsd" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AiUse_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiUse_userId_job_createdAt_idx" ON "AiUse"("userId", "job", "createdAt");

-- CreateIndex
CREATE INDEX "AiUse_createdAt_idx" ON "AiUse"("createdAt");

-- AddForeignKey
ALTER TABLE "AiUse" ADD CONSTRAINT "AiUse_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

