import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { stateLabelFa } from '@hiva/contracts';
import { prisma } from '../db.js';
import { actorFrom, parse } from '../lib/http.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { narrowed, reachOf } from '../auth/visibility.js';
import { notify } from '../mail/notify.js';
import { accountMonitor } from '../projects/monitor.js';
import { allowedFor } from '../workflow/engine.js';

/**
 * ADR-149 (master brief Phase 9) — the account team's live watch over its projects' work, and asking the
 * person on a task for news. Both are for those who hand out work (`task.assign`); what each sees is what
 * their visibility allows (ADR-127). The page stays current through the live stream (roadmap #39): every
 * move is announced by the database, and the page reads again.
 */
const requestSchema = z.object({ message: z.string().trim().max(500).optional() });
/** One request per person per task in this long is enough; more is noise for the one doing the work. */
const REPEAT_MINUTES = 30;
const CLOSED = ['APPROVED', 'CLOSED', 'CANCELLED'];
/** Handing work out again, and answering a question asked on it (ADR-138). */
const FOLLOW_UP_MOVES = new Set(['assign', 'reassign', 'clarify']);

export default async function accountMonitorRoutes(app: FastifyInstance) {
  app.get('/account-monitor', { preHandler: [app.authenticate, app.requirePermissions('project.read', 'task.assign')] }, async (req) => {
    const actor = actorFrom(req);
    const q = req.query as { userId?: string; projectId?: string };
    const out = await accountMonitor(actor, { userId: q.userId || undefined, projectId: q.projectId || undefined });
    // The follow-up moves this reader may make from here, by the same rule as the task's own page.
    return { ...out, tasks: out.tasks.map((t) => ({ ...t, availableTransitions: allowedFor('task', t.state, actor.permissions).filter((m) => FOLLOW_UP_MOVES.has(m.action)) })) };
  });

  /** Ask the person on a task for news: they are told at once, and the asker when they answer. */
  app.post('/tasks/:id/request-update', { preHandler: [app.authenticate, app.requirePermissions('task.assign'), app.idempotent] }, async (req, reply) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const { message } = parse(requestSchema, req.body ?? {});
    const reach = await reachOf(actor);
    const task = await prisma.task.findFirst({
      where: narrowed('task', reach, { id, organizationId: actor.organizationId }),
      select: { id: true, code: true, title: true, state: true, assigneeId: true, projectId: true, members: { select: { userId: true } } },
    });
    if (!task) throw notFound('وظیفه');
    if (CLOSED.includes(task.state)) throw conflict('TASK_CLOSED', 'این وظیفه بسته شده است و پیگیری نمی‌خواهد.');
    if (!task.assigneeId) throw conflict('TASK_UNASSIGNED', 'این وظیفه هنوز به کسی سپرده نشده است؛ نخست آن را بسپارید.');
    if (task.assigneeId === actor.id) throw badRequest('TASK_OWN', 'این وظیفه با خود شماست.');
    const recent = await prisma.taskUpdateRequest.findFirst({
      where: { organizationId: actor.organizationId, taskId: id, requestedById: actor.id, answeredAt: null, createdAt: { gte: new Date(Date.now() - REPEAT_MINUTES * 60_000) } },
      select: { id: true },
    });
    if (recent) throw conflict('UPDATE_ALREADY_REQUESTED', 'همین تازگی از این فرد به‌روزرسانی خواسته‌اید؛ تا پاسخ او صبر کنید.');

    const request = await prisma.$transaction(async (tx) => {
      const r = await tx.taskUpdateRequest.create({
        data: { organizationId: actor.organizationId, taskId: id, requestedById: actor.id, assigneeId: task.assigneeId, message: message || null },
      });
      // The asker's own words, when there are any, go on the task as a note everyone on it reads.
      if (message) {
        const c = await tx.comment.create({ data: { entityType: 'task', entityId: id, taskId: id, projectId: task.projectId, body: message, authorId: actor.id } });
        await audit({ organizationId: actor.organizationId, actorId: actor.id, action: 'CREATE', entityType: 'comment', entityId: c.id, after: { taskId: id }, ipAddress: actor.ipAddress, requestId: actor.requestId }, tx);
      }
      await audit({
        organizationId: actor.organizationId, actorId: actor.id, action: 'UPDATE_REQUESTED', entityType: 'task', entityId: id,
        after: { assigneeId: task.assigneeId, requestId: r.id, ...(message ? { message } : {}) }, ipAddress: actor.ipAddress, requestId: actor.requestId,
      }, tx);
      return r;
    });
    const asker = await prisma.user.findUnique({ where: { id: actor.id }, select: { fullName: true } });
    for (const userId of new Set([task.assigneeId, ...task.members.map((m) => m.userId)])) {
      if (userId === actor.id) continue;
      await notify({
        userId, kind: 'TASK_UPDATE_REQUESTED', entityType: 'task', entityId: id, severity: 'WARNING',
        title: `درخواست به‌روزرسانی: ${task.code}`,
        body: `${asker?.fullName ?? ''}: ${message || `وضعیت «${task.title}» (${stateLabelFa(task.state)}) را به‌روز کنید یا یادداشتی بنویسید.`}`,
      });
    }
    return reply.code(201).send(request);
  });
}
