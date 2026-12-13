import { Prisma } from '@prisma/client';
import { badRequest } from './errors.js';

/**
 * ADR-146 (master brief Phase 12) — every list filters on its own fields, on the server.
 *
 * The fields a list may filter on are read off the model itself, so a field added later is filterable
 * without anyone remembering to add it. Left out: keys and housekeeping (ids, the organisation, deletion
 * marks), anything secret-shaped (hashes, tokens, passwords), and JSON blobs.
 *
 * In the query string, beside the usual `q`, `page`, `sort` and `order`:
 *   f.title=کمپین             partial match, ignoring case
 *   f.title.eq=کمپین نوروز    exact match
 *   f.state=ACTIVE,ON_HOLD     any of these (states, kinds, people, clients, projects …)
 *   f.dueDate.from=2026-12-01  on or after (a day reads as that day in Tehran)
 *   f.dueDate.to=2026-12-31    on or before, to the end of that day
 *   f.amount.from=1000000      numeric ranges, the same way
 *   f.assigneeId.empty=true    has none (false: has one)
 *   f.assignee.departmentId=…  the department of the person in that field
 * Every filter given must hold (they combine with AND), and they narrow what the reader may already see:
 * they are added to the list's own organisation and visibility conditions, never in place of them.
 */
export type FilterKind = 'text' | 'enum' | 'date' | 'number' | 'boolean' | 'ref';
export interface FilterField {
  key: string;
  kind: FilterKind;
  nullable: boolean;
  /** For a reference: the model it points to, e.g. "user". */
  target?: string;
  /** For a person's department: the relation to the person, and the column that holds them. */
  via?: { relation: string; column: string };
  /** Number fields stored as whole numbers. */
  integer?: boolean;
}

const HIDDEN = new Set([
  'id', 'organizationId', 'deletedAt', 'authVersion', 'legacyRef', 'updatedById', 'reusedSessionId',
  'avatarDocumentId', 'waiverId', 'storageKey', 'checksum', 'sha256', 'mimeType',
]);
const SECRET = /hash|token|secret|password|otp|salt|apikey|credential/i;
/** Text columns that hold one of a short set of values: chosen from a list rather than typed. */
const CATEGORY = new Set([
  'state', 'status', 'kind', 'type', 'channel', 'priority', 'category', 'currency', 'departmentCode',
  'targetDepartmentCode', 'source', 'unit', 'city', 'province', 'industry', 'pricingModel', 'saleTerms',
  'form', 'sourceKind', 'segment', 'size', 'tier', 'stage', 'format',
]);

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const modelOf = (name: string) => Prisma.dmmf.datamodel.models.find((m) => m.name.toLowerCase() === name.toLowerCase());

/** The fields a list of this model filters on, less any the list keeps out. */
export function filterFieldsOf(model: string, deny: readonly string[] = []): FilterField[] {
  const m = modelOf(model);
  if (!m) return [];
  const refs = new Map<string, { relation: string; target: string }>();
  for (const f of m.fields) {
    if (f.kind === 'object' && !f.isList && f.relationFromFields?.length === 1) refs.set(f.relationFromFields[0]!, { relation: f.name, target: f.type });
  }
  const out: FilterField[] = [];
  for (const f of m.fields) {
    if (f.isList || f.kind === 'object' || HIDDEN.has(f.name) || SECRET.test(f.name) || deny.includes(f.name)) continue;
    const nullable = !f.isRequired;
    const ref = refs.get(f.name);
    if (ref) {
      if (ref.target === 'Organization') continue;
      out.push({ key: f.name, kind: 'ref', target: lowerFirst(ref.target), nullable });
      if (ref.target === 'User' && !deny.includes(`${ref.relation}.departmentId`)) {
        out.push({ key: `${ref.relation}.departmentId`, kind: 'ref', target: 'department', nullable: true, via: { relation: ref.relation, column: f.name } });
      }
      continue;
    }
    if (f.kind === 'enum') { out.push({ key: f.name, kind: 'enum', nullable }); continue; }
    switch (f.type) {
      case 'String': out.push({ key: f.name, kind: CATEGORY.has(f.name) ? 'enum' : 'text', nullable }); break;
      case 'DateTime': out.push({ key: f.name, kind: 'date', nullable }); break;
      case 'Int': case 'BigInt': out.push({ key: f.name, kind: 'number', nullable, integer: true }); break;
      case 'Float': case 'Decimal': out.push({ key: f.name, kind: 'number', nullable }); break;
      case 'Boolean': out.push({ key: f.name, kind: 'boolean', nullable }); break;
      default: break; // Json, Bytes: nothing a person filters on
    }
  }
  return out;
}

/** Fields a list sorts by: the ones it names, and every plain field it filters on. */
export const sortableOf = (fields: FilterField[], named: readonly string[]) =>
  [...new Set([...named, ...fields.filter((f) => !f.via).map((f) => f.key)])];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPS = new Set(['eq', 'from', 'to', 'empty']);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function dateOf(value: string, end: boolean, key: string): Date {
  // A bare day is that day in Tehran (no daylight saving since 2022): from its first moment, or to its last.
  const d = new Date(DAY.test(value) ? `${value}T${end ? '23:59:59.999' : '00:00:00'}+03:30` : value);
  if (Number.isNaN(d.getTime())) throw badRequest('FILTER_INVALID', 'مقدار فیلتر معتبر نیست.', { field: key, value });
  return d;
}

function numberOf(value: string, field: FilterField): number | bigint {
  const n = Number(value.replace(/[,٬\s]/g, ''));
  if (!Number.isFinite(n) || (field.integer && !Number.isInteger(n))) throw badRequest('FILTER_INVALID', 'مقدار فیلتر معتبر نیست.', { field: field.key, value });
  return n;
}

/** The query's filters as Prisma conditions, all of which must hold. An unknown or ill-formed filter is refused. */
export function filterWhere(fields: FilterField[], query: unknown): Record<string, unknown>[] {
  const conds: Record<string, unknown>[] = [];
  for (const [raw, rawValue] of Object.entries((query ?? {}) as Record<string, unknown>)) {
    if (!raw.startsWith('f.')) continue;
    let key = raw.slice(2);
    let op = '';
    const dot = key.lastIndexOf('.');
    if (dot > 0 && OPS.has(key.slice(dot + 1))) { op = key.slice(dot + 1); key = key.slice(0, dot); }
    const field = fields.find((f) => f.key === key);
    if (!field) throw badRequest('FILTER_UNKNOWN', 'این فهرست با این فیلتر جستجو نمی‌شود.', { field: key });
    const value = String(Array.isArray(rawValue) ? rawValue[0] : rawValue ?? '').trim();
    if (!value) continue;

    const wrap = (c: unknown): Record<string, unknown> =>
      field.via ? { [field.via.relation]: { is: { departmentId: c } } } : { [field.key]: c };

    if (op === 'empty') {
      const none = value === 'true' || value === '1';
      if (field.via) conds.push(none ? { [field.via.column]: null } : { [field.via.relation]: { is: { departmentId: { not: null } } } });
      else conds.push(none ? { [field.key]: null } : { NOT: { [field.key]: null } });
      continue;
    }
    switch (field.kind) {
      case 'text':
        conds.push(wrap(op === 'eq' ? { equals: value } : { contains: value, mode: 'insensitive' }));
        break;
      case 'enum': case 'ref': {
        const list = [...new Set(value.split(',').map((v) => v.trim()).filter(Boolean))].slice(0, 200);
        if (field.kind === 'ref' && list.some((v) => !UUID.test(v))) throw badRequest('FILTER_INVALID', 'مقدار فیلتر معتبر نیست.', { field: key, value });
        conds.push(wrap({ in: list }));
        break;
      }
      case 'boolean':
        if (!['true', 'false'].includes(value)) throw badRequest('FILTER_INVALID', 'مقدار فیلتر معتبر نیست.', { field: key, value });
        conds.push(wrap(value === 'true'));
        break;
      case 'date':
        if (op === 'eq') { conds.push(wrap({ gte: dateOf(value, false, key), lte: dateOf(value, true, key) })); break; }
        conds.push(wrap(op === 'to' ? { lte: dateOf(value, true, key) } : { gte: dateOf(value, false, key) }));
        break;
      case 'number':
        conds.push(wrap(op === 'to' ? { lte: numberOf(value, field) } : op === 'from' ? { gte: numberOf(value, field) } : { equals: numberOf(value, field) }));
        break;
    }
  }
  return conds;
}
