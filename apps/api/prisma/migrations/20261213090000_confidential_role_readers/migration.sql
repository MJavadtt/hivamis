-- ADR-141: a role whose holders read a confidential file, beside the people named one by one. Additive.
-- CreateTable
CREATE TABLE "document_role_access" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "roleCode" TEXT NOT NULL,
    "grantedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_role_access_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_role_access_roleCode_idx" ON "document_role_access"("roleCode");

-- CreateIndex
CREATE UNIQUE INDEX "document_role_access_documentId_roleCode_key" ON "document_role_access"("documentId", "roleCode");

-- AddForeignKey
ALTER TABLE "document_role_access" ADD CONSTRAINT "document_role_access_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_role_access" ADD CONSTRAINT "document_role_access_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

