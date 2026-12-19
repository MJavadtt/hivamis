-- Security mission 2026-12-19: temporary blocks the shield raises on hostile network addresses.
-- CreateTable
CREATE TABLE "ip_blocks" (
    "id" TEXT NOT NULL,
    "ipAddress" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "strike" INTEGER NOT NULL DEFAULT 1,
    "blockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "until" TIMESTAMP(3) NOT NULL,
    "liftedAt" TIMESTAMP(3),
    "liftedById" TEXT,
    "liftNote" TEXT,

    CONSTRAINT "ip_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ip_blocks_ipAddress_until_idx" ON "ip_blocks"("ipAddress", "until");

-- CreateIndex
CREATE INDEX "ip_blocks_blockedAt_idx" ON "ip_blocks"("blockedAt");
