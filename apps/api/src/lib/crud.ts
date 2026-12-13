import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeAny } from 'zod';
import type { Permission } from '@hiva/contracts';
import { adminEditSchema, paginationSchema } from '@hiva/contracts';
import { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { filterFieldsOf, filterWhere, sortableOf, type FilterField } from './filters.js';
import { nameIds } from '../audit/names.js';
import { actorFrom, orderBy, page, parse } from './http.js';
import { allowedFor } from '../workflow/engine.js';
import { nextCode } from './codes.js';
import { assertOwnReferences, hasOrganizationColumn } from './scope.js';
import { isSystemAdmin } from '../auth/grants.js';
import { hasPermission } from '../auth/plugin.js';
import { isVisibleModel, narrowed, reachFor } from '../auth/visibility.js';

/** Whether a model carries a `code` column people see and search by. */
const hasCode = (model: string) => Prisma.dmmf.datamodel.models.some((m) => m.name.toLowerCase() === model.toLowerCase() && m.fields.some((f) => f.name === 'code' && f.kind === 'scalar' && f.type === 'String'));

export interface CrudOptions<C extends ZodTypeAny, U extends ZodTypeAny> {
  /** URL segment, e.g. "projects". */
  path: string;
  /** Prisma model name, e.g. "project". */
  model: string;
  /** Workflow entity key; when set, list rows carry the caller's available transitions. */
  workflowEntity?: string;
  permissions: { read: Permission; write: Permission };
  createSchema: C;
  updateSchema: U;
  /** Fields the client may sort by. */
  sortable?: string[];
  /**
   * How a model without its own `organizationId` reaches one, as a Prisma `where` — e.g.
   * `(organizationId) => ({ project: { organizationId } })`. Required for such a model: one with
   * neither is refused at registration, so an unscoped model fails to boot rather than leak.
   */
  scope?: (organizationId: string) => Record<string, unknown>;
  /** Fields included in the `q` free-text filter. */
  searchable?: string[];
  /** Relations included on list responses. */
  listInclude?: Record<string, unknown>;
  /** Figures a list row carries beside its own fields, computed for the page in one go (ADR-144). */
  decorateList?: (items: any[], organizationId: string) => Promise<any[]>;
  /** Relations included on detail responses. */
  detailInclude?: Record<string, unknown>;
  /** Extra Prisma `where` derived from query params (filters, scoping). */
  filter?: (req: FastifyRequest) => Record<string, unknown>;
  /** Fields this list does not offer as filters (ADR-146); all others of the model are offered. */
  filterDeny?: string[];
  /** Generate a human code (LEAD-000001 …) on create. */
  codeScope?: string;
  /** Map validated input to Prisma create data (may look things up, e.g. an exchange rate). */
  toCreate?: (input: any, actor: ReturnType<typeof actorFrom>) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Map a validated partial update to Prisma update data, given the record as it stands. */
  toUpdate?: (input: Record<string, unknown>, before: any, actor: ReturnType<typeof actorFrom>) => Promise<Record<string, unknown>>;
  /** Runs inside the create request, after the row exists — for SLA clocks and derived rows. */
  afterCreate?: (record: any, actor: ReturnType<typeof actorFrom>) => Promise<void>;
  /** Soft-delete instead of hard delete. */
  softDelete?: boolean;
  deletePermission?: Permission;
}

/** ADR-146: every registered list's filters and read permission, by path ("/projects") — for saved filters. */
export const LIST_FILTERS = new Map<string, { fields: FilterField[]; read: Permission }>();

/**
 * Registers the standard list/detail/create/update(/delete) endpoints for a domain entity,
 * with permission checks, pagination, free-text search and audit logging applied uniformly.
 * State changes are deliberately NOT part of this surface — they go through the workflow engine.
 */
export function registerCrud<C extends ZodTypeAny, U extends ZodTypeAny>(
  app: FastifyInstance,
  opts: CrudOptions<C, U>,
): void {
  const model = () => (prisma as any)[opts.model];
  // The system administrator edits every part of a record (the owner, 2026-10-30), past what the ordinary edit locks.
  const adminEdit = adminEditSchema(`/${opts.path}`, opts.createSchema);
  // ADR-146: what this list filters and sorts on, read off its model once.
  const filterFields = filterFieldsOf(opts.model, opts.filterDeny);
  const sortable = sortableOf(filterFields, opts.sortable ?? ['createdAt', 'updatedAt']);
  LIST_FILTERS.set(`/${opts.path}`, { fields: filterFields, read: opts.permissions.read });
  // Every read and write below goes through this. Audit SEC-1: contacts had no organisation column,
  // so nothing scoped them and every organisation saw every other's.
  const tenant: (organizationId: string) => Record<string, unknown> = hasOrganizationColumn(opts.model)
    ? (organizationId) => ({ organizationId })
    : opts.scope ?? (() => {
        throw new Error(`registerCrud: "${opts.model}" has no organizationId and no scope; it would serve every organisation's rows`);
      })();
  // ADR-127: of the organisation's records, the ones this person sees — every read and write below.
  const visible = isVisibleModel(opts.model) ? opts.model : null;
  const inReach = async (req: FastifyRequest, where: Record<string, unknown>) =>
    (visible ? narrowed(visible, await reachFor(req, actorFrom(req)), where) : where);

  /** ADR-146: the filters and sort orders this list offers. */
  app.get(`/${opts.path}/filter-fields`, { preHandler: [app.authenticate, app.requirePermissions(opts.permissions.read)] },
    async () => ({
      fields: filterFields.map(({ via, ...f }) => ({ ...f, ...(via ? { via: via.column } : {}) })),
      sortable,
    }));

  /**
   * ADR-146: the choices for a pick-from-list filter — only values the reader's own rows of this list hold,
   * named as people read them. A filter never shows a client, person or project the list would not.
   */
  app.get(`/${opts.path}/filter-options`, { preHandler: [app.authenticate, app.requirePermissions(opts.permissions.read)] },
    async (req) => {
      const actor = actorFrom(req);
      const { field: key, q, ids } = req.query as { field?: string; q?: string; ids?: string };
      const field = filterFields.find((f) => f.key === key && (f.kind === 'ref' || f.kind === 'enum'));
      if (!field) throw badRequest('FILTER_UNKNOWN', 'این فهرست با این فیلتر جستجو نمی‌شود.', { field: key });
      const where = await inReach(req, { ...(opts.softDelete ? { deletedAt: null } : {}), ...tenant(actor.organizationId) });
      const column = field.via?.column ?? field.key;
      const groups: Record<string, unknown>[] = await model().groupBy({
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

  app.get(`/${opts.path}`, { preHandler: [app.authenticate, app.requirePermissions(opts.permissions.read)] },
    async (req) => {
      const actor = actorFrom(req);
      const q = parse(paginationSchema, req.query);
      const own: Record<string, unknown> = {
        ...(opts.filter?.(req) ?? {}),
        ...(opts.softDelete ? { deletedAt: null } : {}),
        ...tenant(actor.organizationId),
      };
      if (q.q && opts.searchable?.length) {
        // A record's code is on every row and every document, so every list finds by it (ADR-136).
        const fields = hasCode(opts.model) && !opts.searchable.includes('code') ? [...opts.searchable, 'code'] : opts.searchable;
        own.OR = fields.map((f) => ({ [f]: { contains: q.q, mode: 'insensitive' } }));
      }
      // ADR-146: the reader's filters, every one of which must hold, within what they may see anyway.
      const filters = filterWhere(filterFields, req.query);
      if (filters.length) own.AND = [...(own.AND ? (Array.isArray(own.AND) ? own.AND : [own.AND]) : []), ...filters];
      const where = await inReach(req, own);

      const [items, total] = await Promise.all([
        model().findMany({
          where,
          include: opts.listInclude,
          // The id breaks ties, so a page never repeats or skips a row when many share the sorted value.
          orderBy: [orderBy(q.sort, q.order, sortable), { id: 'asc' }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        model().count({ where }),
      ]);

      const withMoves = opts.workflowEntity
        ? items.map((it: any) => ({
            ...it,
            availableTransitions: allowedFor(opts.workflowEntity!, it.state, actor.permissions),
          }))
        : items;
      const decorated = opts.decorateList ? await opts.decorateList(withMoves, actor.organizationId) : withMoves;

      return page(decorated, total, q);
    });

  /**
   * Tenant-scoped lookup by id.
   *
   * `findUnique` cannot take a non-unique filter, so this is `findFirst` with the organisation
   * in the predicate. A record belonging to another organisation returns 404 rather than 403:
   * a 403 would confirm the id exists, which is itself the thing tenancy withholds.
   */
  const findScoped = async (req: FastifyRequest, id: string, organizationId: string, include?: unknown) =>
    model().findFirst({ where: await inReach(req, { id, ...tenant(organizationId) }), ...(include ? { include } : {}) });

  app.get(`/${opts.path}/:id`, { preHandler: [app.authenticate, app.requirePermissions(opts.permissions.read)] },
    async (req) => {
      const actor = actorFrom(req);
      const { id } = req.params as { id: string };
      const record = await findScoped(req, id, actor.organizationId, opts.detailInclude);
      if (!record || (opts.softDelete && record.deletedAt)) throw notFound();
      return opts.workflowEntity
        ? { ...record, availableTransitions: allowedFor(opts.workflowEntity, record.state, actor.permissions) }
        : record;
    });

  app.post(`/${opts.path}`, { preHandler: [app.authenticate, app.requirePermissions(opts.permissions.write)] },
    async (req, reply) => {
      const actor = actorFrom(req);
      const input = parse(opts.createSchema, req.body);
      const base = opts.toCreate ? await opts.toCreate(input, actor) : { ...(input as object) };
      const fields = fieldsOf(opts.model);

      const data: Record<string, unknown> = { ...base };
      if (fields.has('organizationId')) data.organizationId = actor.organizationId;
      if (opts.codeScope && fields.has('code')) data.code = await nextCode(prisma, opts.codeScope);
      if (fields.has('createdById') && data.createdById == null) data.createdById = actor.id;
      // Audit SEC-12: a foreign key must name a record of the caller's own organisation.
      await assertOwnReferences(opts.model, data, actor.organizationId);

      const record = await model().create({ data });
      await opts.afterCreate?.(record, actor);
      await audit({
        organizationId: actor.organizationId, actorId: actor.id, action: 'CREATE',
        entityType: opts.model, entityId: record.id, after: record,
        ipAddress: actor.ipAddress, userAgent: actor.userAgent, requestId: actor.requestId,
      });
      return reply.code(201).send(record);
    });

  // Editing is the kind's writers' — and, for every kind, whoever holds `record.edit_all` (account; ADR-134).
  app.patch(`/${opts.path}/:id`, { preHandler: [app.authenticate, (req) => (hasPermission(req, 'record.edit_all') ? Promise.resolve() : app.requirePermissions(opts.permissions.write)(req))] },
    async (req) => {
      const actor = actorFrom(req);
      const { id } = req.params as { id: string };
      // Every field, for the system administrator and whoever holds `record.edit_all` (ADR-134).
      const input = parse(isSystemAdmin(actor) || actor.permissions.includes('record.edit_all') ? adminEdit : opts.updateSchema, req.body);
      const before = await findScoped(req, id, actor.organizationId);
      if (!before) throw notFound();
      // `state` is owned exclusively by the workflow engine.
      const { state: _ignored, ...safe } = input as Record<string, unknown>;
      const data = opts.toUpdate ? await opts.toUpdate(safe, before, actor) : safe;
      await assertOwnReferences(opts.model, data, actor.organizationId);
      const record = await model().update({ where: { id }, data });
      await audit({
        organizationId: actor.organizationId, actorId: actor.id, action: 'UPDATE',
        entityType: opts.model, entityId: id, before, after: record,
        ipAddress: actor.ipAddress, userAgent: actor.userAgent, requestId: actor.requestId,
      });
      return record;
    });

  if (opts.deletePermission) {
    app.delete(`/${opts.path}/:id`, { preHandler: [app.authenticate, app.requirePermissions(opts.deletePermission)] },
      async (req, reply) => {
        const actor = actorFrom(req);
        const { id } = req.params as { id: string };
        const before = await findScoped(req, id, actor.organizationId);
        if (!before) throw notFound();
        if (opts.softDelete) await model().update({ where: { id }, data: { deletedAt: new Date() } });
        else await model().delete({ where: { id } });
        await audit({
          organizationId: actor.organizationId, actorId: actor.id, action: 'DELETE',
          entityType: opts.model, entityId: id, before,
          ipAddress: actor.ipAddress, userAgent: actor.userAgent, requestId: actor.requestId,
        });
        return reply.code(204).send();
      });
  }
}

/**
 * Column names per model, built once from Prisma's generated DMMF.
 * Used to decide whether a model carries `organizationId`, `code` or `createdById`
 * so the factory can populate them without each caller repeating itself.
 */
const MODEL_FIELDS: Map<string, Set<string>> = (() => {
  const map = new Map<string, Set<string>>();
  for (const model of Prisma.dmmf.datamodel.models) {
    map.set(model.name.toLowerCase(), new Set(model.fields.map((f) => f.name)));
  }
  return map;
})();

function fieldsOf(model: string): Set<string> {
  const fields = MODEL_FIELDS.get(model.toLowerCase());
  if (!fields) {
    throw new Error(`registerCrud: unknown Prisma model "${model}"`);
  }
  return fields;
}
