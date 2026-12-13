-- ADR-148 (master brief Phase 11): a brief's stored completeness, worked out again from its own fields.
-- Briefs made from the sales journey, and briefs edited later, kept the score they were made with (often 0),
-- so a complete brief still read as incomplete. Only the two derived columns are written; no field a person
-- entered is touched, and only rows whose stored answer differs are updated. From now on the API works the
-- answer out on every save, with the same rule (packages/contracts/src/brief.ts).
WITH fresh AS (
  SELECT id,
    round(100.0 * ((CASE WHEN nullif(btrim(coalesce("businessObjective", ''), E' \t\r\n'), '') IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN nullif(btrim(coalesce("targetAudience", ''), E' \t\r\n'), '') IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN nullif(btrim(coalesce("scope", ''), E' \t\r\n'), '') IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN nullif(btrim(coalesce("expectedDeliverables", ''), E' \t\r\n'), '') IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN "budgetRange" IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN "desiredDeadline" IS NOT NULL THEN 1 ELSE 0 END)) / 6)::int AS score,
    array_remove(ARRAY[
    CASE WHEN NOT (nullif(btrim(coalesce("businessObjective", ''), E' \t\r\n'), '') IS NOT NULL) THEN 'هدف کسب‌وکار' END,
    CASE WHEN NOT (nullif(btrim(coalesce("targetAudience", ''), E' \t\r\n'), '') IS NOT NULL) THEN 'مخاطب هدف' END,
    CASE WHEN NOT (nullif(btrim(coalesce("scope", ''), E' \t\r\n'), '') IS NOT NULL) THEN 'Scope درخواستی' END,
    CASE WHEN NOT (nullif(btrim(coalesce("expectedDeliverables", ''), E' \t\r\n'), '') IS NOT NULL) THEN 'خروجی‌های مورد انتظار' END,
    CASE WHEN NOT ("budgetRange" IS NOT NULL) THEN 'بودجه تقریبی' END,
    CASE WHEN NOT ("desiredDeadline" IS NOT NULL) THEN 'زمان مورد انتظار' END
    ]::text[], NULL) AS missing
  FROM "briefs"
)
UPDATE "briefs" b SET "completenessScore" = fresh.score, "missingItems" = fresh.missing
FROM fresh
WHERE fresh.id = b.id AND (b."completenessScore" IS DISTINCT FROM fresh.score OR b."missingItems" IS DISTINCT FROM fresh.missing);
