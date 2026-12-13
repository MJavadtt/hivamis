import { prisma } from '../db.js';
import { narrowed, reachOf, type ReachActor } from '../auth/visibility.js';
import { notify } from '../mail/notify.js';
import { progressOf, TASK_DONE_STATES, TASK_DROPPED_STATES, type Progress } from './progress.js';

/**
 * ADR-149 (master brief Phase 9) — the account team's watch over the work in its projects: each project's
 * progress, every open task with whom it is with, how late it is, when anyone last did anything on it and
 * whether a request for news is still unanswered; the same per person; and the issues that hold work up.
 * Everything is kept to what the reader may see (ADR-127).
 */
type Reader = ReachActor & { id: string; organizationId: string; permissions: readonly string[] };

const CLOSED = new Set<string>([...TASK_DONE_STATES, ...TASK_DROPPED_STATES]);
/** Work held up: the person doing it cannot go on, needs an answer, or must redo it. */
export const ISSUE_STATES = new Set(['BLOCKED', 'CLARIFICATION_REQUESTED', 'REVISION_REQUIRED']);
/** Handed in, waiting for someone else's check. */
const REVIEW_STATES = new Set(['SUBMITTED', 'IN_QC']);
/** No sign of work for this long, and the task is still open: worth a word. */
export const QUIET_DAYS = 3;
const DAY = 86_400_000;

export interface MonitorTask {
  id: string; code: string; title: string; state: string; priority: string; dueDate: Date | null;
  project: { id: string; code: string; name: string };
  assignee: { id: string; fullName: string } | null;
  overdue: boolean; issue: boolean; waitingReview: boolean; quiet: boolean;
  lastActivityAt: Date; request: { id: string; at: Date; by: string; message: string | null } | null;
}

/** What the page lists; the counts above it cover everything. */
const SHOWN = 300;
/** A ceiling, far above any real agency's open work, so one request cannot read without end. */
const PROJECT_CAP = 500;
const OPEN_TASK_CAP = 20_000;

export async function accountMonitor(reader: Reader, opts: { userId?: string; projectId?: string; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const reach = await reachOf(reader);
  const org = reader.organizationId;
  const projects = await prisma.project.findMany({
    where: narrowed('project', reach, {
      organizationId: org, deletedAt: null, state: { notIn: ['CLOSED', 'CANCELLED'] }, ...(opts.projectId ? { id: opts.projectId } : {}),
    }),
    select: { id: true, code: true, name: true, state: true, plannedEnd: true, accountOwner: { select: { id: true, fullName: true } } },
    orderBy: { updatedAt: 'desc' }, take: PROJECT_CAP,
  });
  const projectIds = projects.map((p) => p.id);
  const byUser = opts.userId ? { OR: [{ assigneeId: opts.userId }, { members: { some: { userId: opts.userId } } }] } : {};
  const taskWhere = narrowed('task', reach, { organizationId: org, projectId: { in: projectIds }, ...byUser });
  const openWhere = { AND: [taskWhere, { state: { notIn: [...CLOSED] } }] };

  // A project's progress is the project's, by the rule of its own page and the projects list (ADR-144), whoever
  // the page is narrowed to. The open work is read slim — no titles — so every open task is counted.
  const [progress, slim, requests] = projectIds.length ? await Promise.all([
    progressOf(org, projectIds),
    prisma.task.findMany({
      where: openWhere, select: { id: true, projectId: true, assigneeId: true, state: true, dueDate: true, updatedAt: true }, take: OPEN_TASK_CAP,
    }),
    prisma.taskUpdateRequest.findMany({
      where: { organizationId: org, answeredAt: null, task: { is: openWhere } },
      select: { id: true, taskId: true, createdAt: true, message: true, requestedBy: { select: { fullName: true } } },
      orderBy: { createdAt: 'desc' }, take: 2000,
    }),
  ]) : [new Map<string, Progress>(), [], []];
  const openIds = slim.map((t) => t.id);

  // When anyone last did anything on each open task: a move or an edit (the audit trail), or a note.
  const [events, notes] = openIds.length ? await Promise.all([
    prisma.auditEvent.groupBy({ by: ['entityId'], where: { organizationId: org, entityType: 'task', entityId: { in: openIds } }, _max: { createdAt: true } }),
    prisma.comment.groupBy({ by: ['taskId'], where: { taskId: { in: openIds } }, _max: { createdAt: true } }),
  ]) : [[], []];
  const last = new Map<string, Date>();
  const seen = (id: string | null, at: Date | null) => { if (id && at && (!last.has(id) || last.get(id)! < at)) last.set(id, at); };
  for (const e of events) seen(e.entityId, e._max.createdAt);
  for (const n of notes) seen(n.taskId, n._max.createdAt);
  const pending = new Map<string, (typeof requests)[number]>();
  for (const r of requests) if (!pending.has(r.taskId)) pending.set(r.taskId, r);

  const flags = slim.map((t) => {
    const lastActivityAt = last.get(t.id) ?? t.updatedAt;
    return {
      ...t, lastActivityAt,
      overdue: !!t.dueDate && t.dueDate < now, issue: ISSUE_STATES.has(t.state), waitingReview: REVIEW_STATES.has(t.state),
      quiet: now.getTime() - lastActivityAt.getTime() > QUIET_DAYS * DAY, request: pending.get(t.id) ?? null,
    };
  });
  // What needs a word first: late, then held up, then quiet, then by deadline.
  const rank = (t: (typeof flags)[number]) => (t.overdue ? 0 : t.issue ? 1 : t.quiet ? 2 : 3);
  flags.sort((a, b) => rank(a) - rank(b) || (a.dueDate?.getTime() ?? Infinity) - (b.dueDate?.getTime() ?? Infinity));

  // Titles and names only for the rows shown.
  const shown = flags.slice(0, SHOWN);
  const details = shown.length ? await prisma.task.findMany({
    where: { organizationId: org, id: { in: shown.map((t) => t.id) } },
    select: { id: true, code: true, title: true, priority: true, assignee: { select: { id: true, fullName: true } } },
    take: SHOWN,
  }) : [];
  const detailOf = new Map(details.map((d) => [d.id, d]));
  const projectOf = new Map(projects.map((p) => [p.id, p]));
  const rows: MonitorTask[] = shown.flatMap((t) => {
    const d = detailOf.get(t.id);
    const p = projectOf.get(t.projectId);
    if (!d || !p) return [];
    const r = t.request;
    return [{
      id: t.id, code: d.code, title: d.title, state: t.state, priority: d.priority, dueDate: t.dueDate,
      project: { id: p.id, code: p.code, name: p.name }, assignee: d.assignee,
      overdue: t.overdue, issue: t.issue, waitingReview: t.waitingReview, quiet: t.quiet, lastActivityAt: t.lastActivityAt,
      request: r ? { id: r.id, at: r.createdAt, by: r.requestedBy.fullName, message: r.message } : null,
    }];
  });

  const openOf = new Map<string, typeof flags>();
  for (const t of flags) {
    const list = openOf.get(t.projectId);
    if (list) list.push(t); else openOf.set(t.projectId, [t]);
  }
  const projectRows = projects.map((p) => {
    const mine = openOf.get(p.id) ?? [];
    const lastAt = mine.reduce<Date | null>((m, t) => (!m || t.lastActivityAt > m ? t.lastActivityAt : m), null);
    return {
      id: p.id, code: p.code, name: p.name, state: p.state, plannedEnd: p.plannedEnd, owner: p.accountOwner,
      progress: progress.get(p.id) ?? { done: 0, total: 0, percent: null },
      open: mine.length, overdue: mine.filter((t) => t.overdue).length, issues: mine.filter((t) => t.issue).length,
      late: !!p.plannedEnd && p.plannedEnd < now, lastActivityAt: lastAt,
    };
  }).filter((p) => !opts.userId || p.open > 0);

  const tally = new Map<string, { id: string; open: number; overdue: number; issues: number; quiet: number; waiting: number }>();
  for (const t of flags) {
    if (!t.assigneeId) continue;
    const e = tally.get(t.assigneeId) ?? { id: t.assigneeId, open: 0, overdue: 0, issues: 0, quiet: 0, waiting: 0 };
    e.open += 1; if (t.overdue) e.overdue += 1; if (t.issue) e.issues += 1; if (t.quiet) e.quiet += 1; if (t.request) e.waiting += 1;
    tally.set(t.assigneeId, e);
  }
  const names = tally.size ? await prisma.user.findMany({ where: { organizationId: org, id: { in: [...tally.keys()] } }, select: { id: true, fullName: true }, take: tally.size }) : [];
  const nameOf = new Map(names.map((u) => [u.id, u.fullName]));

  return {
    at: now,
    totals: {
      projects: projectRows.length, open: flags.length, overdue: flags.filter((t) => t.overdue).length,
      issues: flags.filter((t) => t.issue).length, waitingReview: flags.filter((t) => t.waitingReview).length,
      quiet: flags.filter((t) => t.quiet).length, unanswered: flags.filter((t) => t.request).length,
      unassigned: flags.filter((t) => !t.assigneeId).length,
    },
    /** True only past the ceilings above: the counts then cover the most recently touched projects. */
    limited: projects.length === PROJECT_CAP || slim.length === OPEN_TASK_CAP,
    projects: projectRows,
    tasks: rows,
    people: [...tally.values()].map((e) => ({ ...e, fullName: nameOf.get(e.id) ?? '' }))
      .sort((a, b) => b.overdue - a.overdue || b.issues - a.issues || b.open - a.open),
  };
}

/**
 * A request for news is answered when the task's assignee writes on it or moves it. Each asker hears that it
 * was, once; a request someone else answers by a move (a reassignment, an approval) is answered too.
 */
export async function answerRequests(task: { id: string; code: string; organizationId: string; assigneeId: string | null }, actorId: string, how: 'COMMENT' | 'TRANSITION', detail?: string) {
  // A note answers when it is written by whoever does the work: the assignee, or one who shares the task (ADR-138).
  if (how === 'COMMENT' && actorId !== task.assigneeId
    && !(await prisma.taskMember.findFirst({ where: { taskId: task.id, userId: actorId }, select: { id: true } }))) return;
  const open = await prisma.taskUpdateRequest.findMany({
    where: { organizationId: task.organizationId, taskId: task.id, answeredAt: null }, select: { id: true, requestedById: true }, take: 100,
  });
  if (!open.length) return;
  await prisma.taskUpdateRequest.updateMany({ where: { id: { in: open.map((r) => r.id) } }, data: { answeredAt: new Date(), answer: how } });
  for (const askerId of new Set(open.map((r) => r.requestedById))) {
    if (askerId === actorId) continue;
    await notify({
      userId: askerId, kind: 'TASK_UPDATE_ANSWERED', entityType: 'task', entityId: task.id, severity: 'INFO',
      title: `پاسخ درخواست به‌روزرسانی: ${task.code}`,
      body: how === 'COMMENT' ? 'یادداشت تازه‌ای روی وظیفه نوشته شد.' : detail ? `وضعیت وظیفه تغییر کرد: ${detail}` : 'وضعیت وظیفه تغییر کرد.',
    });
  }
}
