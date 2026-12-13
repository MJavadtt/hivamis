-- ADR-140: when a permission split out of an older one reached this server. Role grants saved before
-- that moment hold the new permission wherever they held the old (report.export where report.read);
-- grants saved after it say exactly what the administrator chose. The server writes the row the first time
-- it starts with the split (right after this migration); no existing row is changed.
CREATE TABLE "permission_splits" (
    "permission" TEXT NOT NULL,
    "arrivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "permission_splits_pkey" PRIMARY KEY ("permission")
);
