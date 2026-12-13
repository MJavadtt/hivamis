import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { savedFilterSchema } from '@hiva/contracts';
import { prisma } from '../db.js';
import { actorFrom, parse } from '../lib/http.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { LIST_FILTERS } from '../lib/crud.js';
import { filterWhere } from '../lib/filters.js';
import { hasPermission } from '../auth/plugin.js';
import { isSystemAdmin } from '../auth/grants.js';

/**
 * ADR-146 — a list's filters kept under a name. Each is its maker's; one marked shared shows in that list for
 * everyone in the organisation. A saved filter is only a query: it narrows a list and never widens what the
 * reader may see, so applying someone else's shared filter shows each person only their own rows.
 */
const KEYS = /^(f\.[A-Za-z0-9_.]+|q|sort|order)$/;

export default async function savedFilterRoutes(app: FastifyInstance): Promise<void> {
  app.get('/saved-filters', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const { list } = req.query as { list?: string };
    const known = list ? LIST_FILTERS.get(list) : undefined;
    if (!known) throw badRequest('SAVED_FILTER_LIST', 'این فهرست فیلتر ذخیره‌شده ندارد.', { list });
    if (!hasPermission(req, known.read)) return [];
    return prisma.savedFilter.findMany({
      where: { organizationId: actor.organizationId, list, OR: [{ userId: actor.id }, { shared: true }] },
      orderBy: { name: 'asc' }, take: 200,
      select: { id: true, list: true, name: true, query: true, shared: true, userId: true, createdAt: true, user: { select: { fullName: true } } },
    });
  });

  app.post('/saved-filters', { preHandler: [app.authenticate] }, async (req, reply) => {
    const actor = actorFrom(req);
    const input = parse(savedFilterSchema, req.body);
    const known = LIST_FILTERS.get(input.list);
    if (!known) throw badRequest('SAVED_FILTER_LIST', 'این فهرست فیلتر ذخیره‌شده ندارد.', { list: input.list });
    if (!hasPermission(req, known.read)) throw new AppError(403, 'FORBIDDEN', 'به این فهرست دسترسی ندارید.');
    // Kept only if the list would take it: known filters with well-formed values, and nothing else.
    const params = new URLSearchParams(input.query);
    const query: Record<string, string> = {};
    for (const [k, v] of params) {
      if (!KEYS.test(k)) throw badRequest('FILTER_UNKNOWN', 'این فهرست با این فیلتر جستجو نمی‌شود.', { field: k });
      query[k] = v;
    }
    filterWhere(known.fields, query);
    if (!Object.keys(query).length) throw badRequest('SAVED_FILTER_EMPTY', 'هنوز فیلتری انتخاب نشده که ذخیره شود.');
    try {
      const row = await prisma.savedFilter.create({
        data: { organizationId: actor.organizationId, userId: actor.id, list: input.list, name: input.name, query: params.toString(), shared: input.shared },
      });
      return reply.code(201).send(row);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError(409, 'SAVED_FILTER_EXISTS', 'فیلتری با همین نام در این فهرست دارید؛ نام دیگری بنویسید.');
      }
      throw e;
    }
  });

  /** Removed by its maker; a shared one also by the system administrator. */
  app.delete('/saved-filters/:id', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const r = await prisma.savedFilter.deleteMany({
      where: { id, organizationId: actor.organizationId, ...(isSystemAdmin(actor) ? { OR: [{ userId: actor.id }, { shared: true }] } : { userId: actor.id }) },
    });
    if (!r.count) throw notFound('فیلتر ذخیره‌شده');
    return { deleted: true };
  });
}
