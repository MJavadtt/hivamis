import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Permission } from '@hiva/contracts';
import { prisma } from '../db.js';
import { badRequest } from './errors.js';
import { filterFieldsOf, sortableOf, type FilterField } from './filters.js';
import { nameIds } from '../audit/names.js';
import { actorFrom } from './http.js';

/** ADR-146: every filterable list's fields and read permission, by path ("/projects") — for saved filters. */
export const LIST_FILTERS = new Map<string, { fields: FilterField[]; read: Permission }>();

export interface ListFilterOptions {
  /** The list's path, without the leading slash: "projects", "invoices", "metro/bookings". */
  path: string;
  /** The Prisma model the list reads: "project", "invoice", "metroBooking". */
  model: string;
  read: Permission;
  /** Fields this list does not offer as filters. */
  deny?: readonly string[];
  /** Columns the list sorts on (beside those its filters name); default created/updated. */
  sortable?: readonly string[];
  /** The rows this reader may see in the list: organisation and visibility, never wider than the list itself. */
  base: (req: FastifyRequest) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

/**
 * ADR-146 (extended by ADR-151) — `/<path>/filter-fields` and `/<path>/filter-options` for one list.
 * registerCrud uses it for every standard list; a list with its own route (invoices, bookings, metro
 * bookings) uses it the same way, and adds `filterWhere(fields, req.query)` to its own `where`.
 */
export function registerListFilters(app: FastifyInstance, opts: ListFilterOptions): { fields: FilterField[]; sortable: string[] } {
  const fields = filterFieldsOf(opts.model, opts.deny);
  const sortable = sortableOf(fields, opts.sortable ?? ['createdAt', 'updatedAt']);
  LIST_FILTERS.set(`/${opts.path}`, { fields, read: opts.read });
  const guard = { preHandler: [app.authenticate, app.requirePermissions(opts.read)] };

  app.get(`/${opts.path}/filter-fields`, guard, async () => ({
    fields: fields.map(({ via, ...f }) => ({ ...f, ...(via ? { via: via.column } : {}) })),
    sortable,
  }));

  /** The choices for a pick-from-list filter: only values the reader's own rows of this list hold, by name. */
  app.get(`/${opts.path}/filter-options`, guard, async (req) => {
    const actor = actorFrom(req);
    const { field: key, q, ids } = req.query as { field?: string; q?: string; ids?: string };
    const field = fields.find((f) => f.key === key && (f.kind === 'ref' || f.kind === 'enum'));
    if (!field) throw badRequest('FILTER_UNKNOWN', 'این فهرست با این فیلتر جستجو نمی‌شود.', { field: key });
    const where = await opts.base(req);
    const column = field.via?.column ?? field.key;
    const groups: Record<string, unknown>[] = await (prisma as any)[opts.model].groupBy({
      by: [column], where: field.nullable || field.via ? { AND: [where, { NOT: { [column]: null } }] } : where,
      orderBy: { [column]: 'asc' }, take: 2000,
    });
    let values = groups.map((g) => g[column]).filter((v) => v != null).map(String);
    if (field.via) {
      const people = await prisma.user.findMany({
        where: { id: { in: values }, organizationId: actor.organizationId, departmentId: { not: null } },
        select: { departmentId: true }, distinct: ['departmentId'], take: 2000,
      });
      values = people.map((p) => p.departmentId!);
    }
    if (field.kind === 'enum') return { field: key, options: values.map((value) => ({ value })) };
    const names = await nameIds(actor.organizationId, values);
    const needle = q?.trim().toLowerCase();
    const wanted = new Set((ids ?? '').split(',').filter(Boolean));
    const options = values.filter((v) => names[v])
      .map((value) => ({ value, label: names[value]! }))
      .filter((o) => !needle || wanted.has(o.value) || o.label.toLowerCase().includes(needle))
      .sort((a, b) => a.label.localeCompare(b.label, 'fa'))
      .slice(0, 200);
    return { field: key, options };
  });
  return { fields, sortable };
}
