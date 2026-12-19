import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ACCEPTANCE_STATES, ESCALATION_TARGETS, TASK_NOTICE_RULES, TASK_STAGES, WORKFLOWS, paginationSchema } from '@hiva/contracts';
import { prisma } from '../db.js';
import { actorFrom, page, parse } from '../lib/http.js';
import { badRequest, notFound } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { requestLocale, translate } from '../lib/i18n.js';
import { requestContext } from '../lib/request-context.js';
import { withLocale } from '../lib/locale-context.js';
import { narrowed, reachOf } from '../auth/visibility.js';
import { renderPdf } from '../pdf/renderer.js';
import { dateTime } from '../pdf/fmt.js';
import {
  ACCOUNTABILITY_SORTS, accountabilityRows, employeeRows, eventsOf, metricsOf, recordView, sortRows, totalsOf, type AccountabilityFilters, type TaskEventRow,
} from '../tasks/accountability.js';
import { noticeRules } from '../tasks/rules.js';
import { accountabilityHtml, accountabilityWorkbook, type AccountabilityReport } from '../reports/accountability.js';

/**
 * ADR-153 — who saw, took on, did and checked each task, and how long it took. Watching is `task.monitor`
 * within the records the reader sees (ADR-127); a task's own timeline is open to everyone who sees the task,
 * the person it is with included: nothing is recorded about them that they cannot read.
 */
const list = (allowed: readonly string[]) => z.string().optional().transform((v, ctx) => {
  const items = (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (items.some((i) => !allowed.includes(i))) { ctx.addIssue({ code: 'custom', message: 'مقدار صافی شناخته نیست.' }); return z.NEVER; }
  return items;
});
const filterSchema = z.object({
  q: z.string().trim().max(200).optional(), userId: z.string().max(60).optional(), departmentCode: z.string().max(20).optional(),
  companyId: z.string().max(60).optional(), projectId: z.string().max(60).optional(), taskId: z.string().max(60).optional(), source: z.string().max(60).optional(),
  state: list(WORKFLOWS.task!.states), stage: list(TASK_STAGES), acceptance: list(ACCEPTANCE_STATES),
  from: z.coerce.date().optional(), to: z.coerce.date().optional(), dueFrom: z.coerce.date().optional(), dueTo: z.coerce.date().optional(),
  overdue: z.enum(['1', 'true', '0', 'false', '']).optional().transform((v) => v === '1' || v === 'true'),
});
/** An address with `?userId=` left empty asks for everyone. */
const given = (query: unknown) => Object.fromEntries(Object.entries((query ?? {}) as Record<string, unknown>).filter(([, v]) => v !== ''));
const ruleSchema = z.object({
  rules: z.array(z.object({
    code: z.enum(TASK_NOTICE_RULES.map((r) => r.code) as [string, ...string[]]),
    enabled: z.boolean(),
    afterHours: z.coerce.number().min(0).max(2000), repeatHours: z.coerce.number().min(0).max(2000),
    maxTimes: z.coerce.number().int().min(0).max(20),
    escalateAfterHours: z.coerce.number().min(0).max(5000).nullable(),
    escalateTo: z.enum(ESCALATION_TARGETS),
  })).min(1).max(TASK_NOTICE_RULES.length),
});

async function namesOf(organizationId: string, events: Iterable<TaskEventRow[]>): Promise<Map<string, string>> {
  const ids = new Set<string>();
  for (const evs of events) for (const e of evs) {
    const to = (e.details as { toUserId?: string } | null)?.toUserId;
    for (const id of [e.actorId, e.assigneeId, e.previousAssigneeId, to]) if (id) ids.add(id);
  }
  if (!ids.size) return new Map();
  return new Map((await prisma.user.findMany({ where: { organizationId, id: { in: [...ids] } }, select: { id: true, fullName: true }, take: ids.size })).map((u) => [u.id, u.fullName]));
}

export default async function accountabilityRoutes(app: FastifyInstance) {
  const watch = { preHandler: [app.authenticate, app.requirePermissions('task.read', 'task.monitor')] };

  app.get('/task-accountability', watch, async (req) => {
    const actor = actorFrom(req);
    const p = parse(paginationSchema, req.query);
    const filters = parse(filterSchema, given(req.query)) as AccountabilityFilters;
    if (p.sort && !ACCOUNTABILITY_SORTS.includes(p.sort)) throw badRequest('SORT', 'مرتب‌سازی بر این ستون ممکن نیست.', { sort: p.sort });
    const { rows, events, limited } = await accountabilityRows(actor, filters);
    const sorted = sortRows(rows, p.sort, p.order);
    return {
      ...page(sorted.slice((p.page - 1) * p.pageSize, p.page * p.pageSize), rows.length, p),
      totals: totalsOf(rows), people: await employeeRows(actor.organizationId, rows, events, filters.userId), limited,
    };
  });

  /** What the filters offer: only people, units, clients and projects of tasks the reader sees. */
  app.get('/task-accountability/options', watch, async (req) => {
    const actor = actorFrom(req);
    const where = narrowed('task', await reachOf(actor), { organizationId: actor.organizationId, project: { deletedAt: null } });
    const [people, projects, units, sources] = await Promise.all([
      prisma.user.findMany({ where: { organizationId: actor.organizationId, assignedTasks: { some: where } }, select: { id: true, fullName: true }, orderBy: { fullName: 'asc' }, take: 1000 }),
      prisma.project.findMany({ where: { organizationId: actor.organizationId, deletedAt: null, tasks: { some: where } }, select: { id: true, code: true, name: true, company: { select: { id: true, legalName: true, brandName: true } } }, orderBy: { createdAt: 'desc' }, take: 1000 }),
      prisma.task.groupBy({ by: ['departmentCode'], where }), prisma.task.groupBy({ by: ['sourceType'], where }),
    ]);
    const codes = units.map((u) => u.departmentCode);
    const departments = await prisma.department.findMany({ where: { organizationId: actor.organizationId, code: { in: codes } }, select: { code: true, nameFa: true, nameEn: true }, take: 500 });
    const companies = new Map(projects.map((p) => [p.company.id, { id: p.company.id, name: p.company.brandName || p.company.legalName }]));
    return { people, projects: projects.map(({ company, ...p }) => ({ ...p, companyId: company.id })), departments, companies: [...companies.values()], sources: sources.map((s) => s.sourceType) };
  });

  /** The same view on paper or in a workbook: the figures, the tasks, and the record they were counted from. */
  app.get('/task-accountability/report.:format', { preHandler: [app.authenticate, app.requirePermissions('task.read', 'task.monitor', 'report.export')] }, async (req, reply) => {
    const actor = actorFrom(req);
    const { format } = req.params as { format: string };
    if (format !== 'xlsx' && format !== 'pdf') throw notFound('گزارش');
    const filters = parse(filterSchema, given(req.query)) as AccountabilityFilters;
    const locale = requestLocale(req.headers['accept-language']);
    const { rows, events, limited } = await accountabilityRows(actor, filters);
    const [me, names, people, company, project] = await Promise.all([
      prisma.user.findUnique({ where: { id: actor.id }, select: { fullName: true } }), namesOf(actor.organizationId, events.values()),
      employeeRows(actor.organizationId, rows, events, filters.userId),
      filters.companyId ? prisma.company.findFirst({ where: { id: filters.companyId, organizationId: actor.organizationId }, select: { legalName: true } }) : null,
      filters.projectId ? prisma.project.findFirst({ where: { id: filters.projectId, organizationId: actor.organizationId }, select: { code: true, name: true } }) : null,
    ]);
    const { file, title } = await withLocale(locale, async () => {
      const said: [string, string][] = [
        ...(filters.userId ? [['همکار', people[0]?.fullName ?? '—'] as [string, string]] : []),
        ...(company && rows.length ? [['مشتری', company.legalName] as [string, string]] : []),
        ...(project && rows.length ? [['پروژه', `${project.code} — ${project.name}`] as [string, string]] : []),
        ...(filters.from ? [['از تاریخ', dateTime(filters.from)] as [string, string]] : []),
        ...(filters.to ? [['تا تاریخ', dateTime(filters.to)] as [string, string]] : []),
      ];
      const report: AccountabilityReport = { generatedAt: new Date(), by: me?.fullName ?? '—', filters: said, rows: sortRows(rows), people, events, names, limited };
      const title = translate('گزارش پاسخگویی وظایف', locale);
      return {
        title,
        file: format === 'xlsx' ? await accountabilityWorkbook(report, locale)
          : await renderPdf(accountabilityHtml(report), { landscape: true, footerNote: `${title} — ${dateTime(report.generatedAt)}`, locale }),
      };
    });
    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'EXPORT', entityType: 'task-accountability', entityId: null,
      after: { format, tasks: rows.length, people: people.length, filters: JSON.parse(JSON.stringify(filters)) }, ipAddress: actor.ipAddress, requestId: actor.requestId,
    });
    return reply
      .header('Content-Type', format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'no-store')
      .header('Content-Disposition', `attachment; filename="task-accountability.${format}"; filename*=UTF-8''${encodeURIComponent(`${title}.${format}`)}`)
      .send(file);
  });

  /** A task's own record, oldest first, with its times. The visibility hook on /tasks/:id has already run. */
  app.get('/tasks/:id/timeline', { preHandler: [app.authenticate, app.requirePermissions('task.read')] }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const task = await prisma.task.findFirst({ where: { id, organizationId: actor.organizationId }, select: { id: true, state: true, assigneeId: true, dueDate: true } });
    if (!task) throw notFound('وظیفه');
    const events = (await eventsOf([id])).get(id) ?? [];
    const names = await namesOf(actor.organizationId, [events]);
    const { assignmentId: _a, assignedById, firstViewedById, ...metrics } = metricsOf(task, events);
    const person = (u: string | null) => (u ? names.get(u) ?? null : null);
    return {
      metrics: { ...metrics, assignedBy: person(assignedById), firstViewedBy: person(firstViewedById) },
      events: events.map((e) => {
        const d = e.details as { from?: string | null; to?: string | null; rule?: string; toUserId?: string; backfilled?: boolean };
        return {
          id: e.id, kind: e.kind, source: e.source, at: e.at, actor: person(e.actorId), assignee: person(e.assigneeId), previousAssignee: person(e.previousAssigneeId),
          fromState: e.fromState, toState: e.toState, note: e.note, ...(e.kind === 'DEADLINE_CHANGED' ? { from: d.from ?? null, to: d.to ?? null } : {}),
          ...(d.rule ? { rule: d.rule } : {}), ...(d.toUserId ? { told: person(d.toUserId) } : {}), backfilled: !!d.backfilled,
        };
      }),
    };
  });

  /** The task's page is open in front of the person it is with. Not an acceptance, and never sent by anything but that page. */
  app.post('/tasks/:id/viewed', { preHandler: [app.authenticate, app.requirePermissions('task.read')] }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const task = await prisma.task.findFirst({ where: { id, organizationId: actor.organizationId }, select: { id: true, organizationId: true, assigneeId: true, state: true } });
    if (!task) throw notFound('وظیفه');
    // An administrator looking in as someone (ADR-109), or a program with a key, is not that person seeing it.
    const ctx = requestContext.getStore();
    return { recorded: ctx?.actingAdminId || ctx?.apiKeyId ? false : await recordView(task, actor.id) };
  });

  /* ── When the system speaks up ─────────────────────────────────────── */
  app.get('/task-notice-rules', { preHandler: [app.authenticate, app.requirePermissions('admin.settings')] }, async (req) => ({ items: await noticeRules(actorFrom(req).organizationId) }));

  app.put('/task-notice-rules', { preHandler: [app.authenticate, app.requirePermissions('admin.settings')] }, async (req) => {
    const actor = actorFrom(req);
    const { rules } = parse(ruleSchema, req.body);
    const before = await noticeRules(actor.organizationId);
    await prisma.$transaction(async (tx) => {
      for (const { code, ...data } of rules) {
        await tx.taskNoticeRule.upsert({
          where: { organizationId_code: { organizationId: actor.organizationId, code } },
          create: { organizationId: actor.organizationId, code, ...data, updatedById: actor.id }, update: { ...data, updatedById: actor.id },
        });
      }
      await audit({
        organizationId: actor.organizationId, actorId: actor.id, action: 'UPDATE', entityType: 'taskNoticeRules', entityId: actor.organizationId,
        before: { rules: before.filter((b) => rules.some((r) => r.code === b.code)).map(({ labelFa: _l, hintFa: _h, kind: _k, changed: _c, ...r }) => r) }, after: { rules },
        ipAddress: actor.ipAddress, requestId: actor.requestId,
      }, tx);
    });
    return { items: await noticeRules(actor.organizationId) };
  });
}
