import { prisma } from '../db.js';

/**
 * ADR-142 — the ids an audit event carries, named as people read them: a person by their name, a client by
 * its legal name, a project as «PRJ-000010 — کمپین …». Only within the reader's organisation; an id that
 * names nothing there stays unnamed (and the screen says «مورد حذف‌شده یا نامشخص», never the id).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** Every id in a value: itself, an array's items, an object's own values (one level down). */
export function idsIn(value: unknown, into: Set<string>, depth = 0): void {
  if (isId(value)) { into.add(value); return; }
  if (depth > 1 || value == null || typeof value !== 'object') return;
  for (const v of Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)) idsIn(v, into, depth + 1);
}

type Row = Record<string, unknown> & { id: string };
const both = (a: unknown, b: unknown) => (a && b ? `${a} — ${b}` : String(a ?? b ?? ''));

/** Where a named thing may be: the model, the fields to read, how to say it. */
const SOURCES: { model: string; select: Record<string, true>; say: (r: Row) => string }[] = [
  { model: 'user', select: { fullName: true }, say: (r) => String(r.fullName) },
  { model: 'company', select: { legalName: true }, say: (r) => String(r.legalName) },
  { model: 'contact', select: { fullName: true }, say: (r) => String(r.fullName) },
  { model: 'department', select: { nameFa: true }, say: (r) => String(r.nameFa) },
  { model: 'team', select: { nameFa: true }, say: (r) => String(r.nameFa) },
  { model: 'position', select: { nameFa: true }, say: (r) => String(r.nameFa) },
  { model: 'project', select: { code: true, name: true }, say: (r) => both(r.code, r.name) },
  { model: 'lead', select: { code: true, name: true }, say: (r) => both(r.code, r.name) },
  { model: 'opportunity', select: { code: true, title: true }, say: (r) => both(r.code, r.title) },
  { model: 'brief', select: { code: true, title: true }, say: (r) => both(r.code, r.title) },
  { model: 'proposal', select: { code: true, title: true }, say: (r) => both(r.code, r.title) },
  { model: 'contract', select: { code: true, title: true }, say: (r) => both(r.code, r.title) },
  { model: 'invoice', select: { number: true }, say: (r) => String(r.number) },
  { model: 'workOrder', select: { code: true, title: true }, say: (r) => both(r.code, r.title) },
  { model: 'task', select: { code: true, title: true }, say: (r) => both(r.code, r.title) },
  { model: 'deliverable', select: { code: true, name: true }, say: (r) => both(r.code, r.name) },
  { model: 'changeRequest', select: { code: true, title: true }, say: (r) => both(r.code, r.title) },
  { model: 'revision', select: { code: true }, say: (r) => String(r.code) },
  { model: 'qcReview', select: { code: true }, say: (r) => String(r.code) },
  { model: 'meeting', select: { code: true }, say: (r) => String(r.code) },
  { model: 'formSubmission', select: { code: true }, say: (r) => String(r.code) },
  { model: 'document', select: { fileName: true }, say: (r) => String(r.fileName) },
  { model: 'supplier', select: { name: true }, say: (r) => String(r.name) },
  { model: 'venue', select: { code: true, name: true }, say: (r) => both(r.code, r.name) },
  { model: 'siteProject', select: { code: true, name: true }, say: (r) => both(r.code, r.name) },
  { model: 'booking', select: { code: true, title: true }, say: (r) => both(r.code, r.title) },
];

/** The names of these ids in this organisation; what is not found is left out. */
export async function nameIds(organizationId: string, ids: Iterable<string>): Promise<Record<string, string>> {
  const left = new Set([...ids].filter(isId));
  const out: Record<string, string> = {};
  const db = prisma as unknown as Record<string, { findMany: (a: object) => Promise<Row[]> }>;
  for (const s of SOURCES) {
    if (!left.size) break;
    const rows = await db[s.model]!.findMany({
      where: { id: { in: [...left] }, organizationId }, select: { id: true, ...s.select }, take: left.size,
    });
    for (const r of rows) { out[r.id] = s.say(r); left.delete(r.id); }
  }
  return out;
}
