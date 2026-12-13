-- CreateTable
CREATE TABLE "saved_filters" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "list" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_filters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "saved_filters_organizationId_list_idx" ON "saved_filters"("organizationId", "list");

-- CreateIndex
CREATE UNIQUE INDEX "saved_filters_userId_list_name_key" ON "saved_filters"("userId", "list", "name");

-- CreateIndex
CREATE INDEX "leads_organizationId_ownerId_idx" ON "leads"("organizationId", "ownerId");

-- CreateIndex
CREATE INDEX "opportunities_organizationId_ownerId_idx" ON "opportunities"("organizationId", "ownerId");

-- CreateIndex
CREATE INDEX "projects_organizationId_accountOwnerId_idx" ON "projects"("organizationId", "accountOwnerId");

-- CreateIndex
CREATE INDEX "tasks_organizationId_dueDate_idx" ON "tasks"("organizationId", "dueDate");

-- AddForeignKey
ALTER TABLE "saved_filters" ADD CONSTRAINT "saved_filters_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

