/**
 * Master brief Phase 18 — "prevent orphaned records", checked rather than assumed. Prints one read-only SQL
 * script that counts, for every table naming a record by `entityType` + `entityId` (notes, clocks,
 * waivers, notices, step-back requests, memory, import links), the rows whose record no longer exists.
 * Real foreign keys (306 of them) are the database's own guarantee; these polymorphic links are the
 * ones it cannot keep, so this is where an orphan could hide. History (audit rows, transitions) names
 * deleted records on purpose and is left out.
 *
 *   pnpm --filter @hiva/api exec tsx scripts/integrity-sql.ts > integrity.sql
 *   psql … -At < integrity.sql        # one line per table and kind that has orphans: table|kind|count
 *
 * The script runs in a READ ONLY transaction: it can be pointed at production safely, and changes nothing.
 * A kind the schema does not know (an old name) is reported as `table|kind|unknown-kind|count`.
 */
import { Prisma } from '@prisma/client';

const models = Prisma.dmmf.datamodel.models;
const KEEPS_NAMING = new Set(['AuditEvent', 'StateTransition', 'SecurityAlert', 'AiInteraction']);
const tableOf = (m: (typeof models)[number]) => m.dbName ?? m.name;
const byKind = new Map(models.map((m) => [m.name[0]!.toLowerCase() + m.name.slice(1), m]));
const polymorphic = models.filter((m) => !KEEPS_NAMING.has(m.name)
  && ['entityType', 'entityId'].every((n) => m.fields.some((f) => f.name === n && f.kind === 'scalar')));

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

const lines: string[] = ['BEGIN TRANSACTION READ ONLY;'];
for (const m of polymorphic) {
  const t = tableOf(m);
  lines.push(`-- ${m.name}: kinds the schema does not know`);
  lines.push(`SELECT ${lit(t)}, x.${q('entityType')}, 'unknown-kind', count(*) FROM ${q(t)} x
  WHERE x.${q('entityId')} IS NOT NULL AND x.${q('entityType')} NOT IN (${[...byKind.keys()].map(lit).join(', ')})
  GROUP BY 1, 2;`);
  // Every known kind: the rows naming a record of it that is not there. The (entityType, entityId) index answers each.
  for (const [kind, km] of byKind) {
    if (!km.fields.some((f) => f.name === 'id' && f.isId)) continue;
    lines.push(`SELECT ${lit(t)}, ${lit(kind)}, count(*) FROM ${q(t)} x
  WHERE x.${q('entityType')} = ${lit(kind)} AND x.${q('entityId')} IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM ${q(tableOf(km))} r WHERE r.id::text = x.${q('entityId')}::text)
  HAVING count(*) > 0;`);
  }
}
lines.push('COMMIT;');
process.stdout.write(`${lines.join('\n')}\n`);
