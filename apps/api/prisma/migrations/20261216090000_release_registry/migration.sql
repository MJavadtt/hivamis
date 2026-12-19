-- ADR-152: which release ran here, and when it was really deployed.
-- CreateTable
CREATE TABLE "release_deployments" (
    "id" TEXT NOT NULL,
    "releaseVersion" TEXT NOT NULL,
    "build" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'STARTUP',
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deployedAt" TIMESTAMP(3),

    CONSTRAINT "release_deployments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "release_deployments_status_deployedAt_idx" ON "release_deployments"("status", "deployedAt");

-- CreateIndex
CREATE UNIQUE INDEX "release_deployments_releaseVersion_build_key" ON "release_deployments"("releaseVersion", "build");
