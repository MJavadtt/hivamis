import { Prisma } from '@prisma/client';
import type { AcceptanceState, TaskStage } from '@hiva/contracts';
import { prisma, type Tx } from '../db.js';
import { narrowed, reachOf, type ReachActor } from '../auth/visibility.js';

/**
 * ADR-153 — reading a task's accountability record. Everything a page, a report or a reminder says about who
 * saw, took on, did and checked a task, and how long each took, is worked out here from `task_events`, so the
 * monitor, the case report and the performance report can never disagree.
 */
export type TaskEventRow = Prisma.TaskEventGetPayload<object>;
type EventLike = Pick<TaskEventRow, 'id' | 'kind' | 'at' | 'actorId' | 'assigneeId' | 'toState'> & { details?: unknown };
export interface TaskLike { state: string; assigneeId: string | null; dueDate: Date | null }

export interface TaskMetrics {
  stage: TaskStage;
  acceptance: AcceptanceState | null;
  /** The round that is on now: the last time it was handed to someone. */
  assignmentId: string | null;
  assignedAt: Date | null; assignedById: string | null;
  deliveredAt: Date | null;
  firstViewedAt: Date | null; firstViewedById: string | null;
  /** False for work handed out before views were recorded: that it was not seen cannot be said. */
  viewKnown: boolean;
  acceptedAt: Date | null; startedAt: Date | null; submittedAt: Date | null;
  reviewStartedAt: Date | null; approvedAt: Date | null; completedAt: Date | null;
  returns: number; reassignments: number;
  /** Minutes, over the task's whole life; what is still going on counts up to now. */
  waitingMinutes: number; progressMinutes: number; reviewMinutes: number;
  /** From being handed out to being handed in (or approved, or closed): null while it is not. */
  completionMinutes: number | null;
  /** Past the deadline: up to when it was handed in, or to now. 0 when on time, null with no deadline. */
  delayMinutes: number | null;
  overdue: boolean;
}

const ASSIGNING = new Set(['ASSIGNED', 'REASSIGNED']);
const WAITING = new Set(['ASSIGNED', 'REASSIGNED']);
const REVIEW = new Set(['SUBMITTED', 'IN_QC']);
/** Handed in or finished: the deadline has been met or missed, and no longer runs. */
const HANDED_IN = new Set(['SUBMITTED', 'IN_QC', 'APPROVED', 'CLOSED']);
const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));

/** `events` in the order they were recorded. */
export function metricsOf(task: TaskLike, events: readonly EventLike[], now = new Date()): TaskMetrics {
  let assignment: EventLike | null = null;
  const at: Record<string, Date | null> = {};
  let viewer: string | null = null;
  let returns = 0; let reassignments = 0;
  let waiting = 0; let progress = 0; let review = 0;
  let state: string | null = null; let since = 0;
  const firstAssigned = events.find((e) => ASSIGNING.has(e.kind))?.at ?? null;
  const close = (until: number) => {
    if (!state) return;
    const span = until - since;
    if (WAITING.has(state)) waiting += span;
    else if (state === 'IN_PROGRESS') progress += span;
    else if (REVIEW.has(state)) review += span;
  };
  for (const e of events) {
    if (ASSIGNING.has(e.kind)) {
      // A new round: the person it goes to has not seen, taken on or started anything yet.
      assignment = e;
      at.DELIVERED = at.VIEWED = at.ACCEPTED = at.STARTED = at.DECLINED = null; viewer = null;
      if (e.kind === 'REASSIGNED') reassignments += 1;
    }
    if (e.kind === 'VIEWED' && e.actorId === task.assigneeId && !at.VIEWED) { at.VIEWED = e.at; viewer = e.actorId; }
    if (e.kind === 'DELIVERED' && !at.DELIVERED) at.DELIVERED = e.at;
    if (e.kind === 'STARTED' && !at.STARTED) at.STARTED = e.at;
    if (['ACCEPTED', 'SUBMITTED', 'APPROVED', 'COMPLETED', 'REVIEW_STARTED', 'DECLINED', 'CLARIFICATION_REQUESTED'].includes(e.kind)) at[e.kind] = e.at;
    if (e.kind === 'RETURNED') returns += 1;
    if (e.toState) { close(e.at.getTime()); state = e.toState; since = e.at.getTime(); }
  }
  if (state && state === task.state && !['APPROVED', 'CLOSED', 'CANCELLED'].includes(state)) close(now.getTime());

  const accepted = !['CREATED', 'ASSIGNED', 'REASSIGNED', 'CLARIFICATION_REQUESTED'].includes(task.state);
  const acceptance: AcceptanceState | null = !task.assigneeId || task.state === 'CREATED' ? null
    : accepted ? 'ACCEPTED' : task.state === 'CLARIFICATION_REQUESTED' ? 'DECLINED' : at.VIEWED ? 'VIEWED' : 'NOT_VIEWED';
  const stage: TaskStage = ({
    CREATED: 'UNASSIGNED', CLARIFICATION_REQUESTED: 'CLARIFICATION', ACCEPTED: 'ACCEPTED', IN_PROGRESS: 'IN_PROGRESS', BLOCKED: 'BLOCKED',
    SUBMITTED: 'SUBMITTED', IN_QC: 'UNDER_REVIEW', REVISION_REQUIRED: 'REVISION_REQUIRED', APPROVED: 'APPROVED', CLOSED: 'COMPLETED', CANCELLED: 'CANCELLED',
  } as Record<string, TaskStage>)[task.state] ?? (at.VIEWED ? 'VIEWED' : at.DELIVERED ? 'DELIVERED' : 'ASSIGNED');

  const handedIn = HANDED_IN.has(task.state) ? at.SUBMITTED ?? at.APPROVED ?? at.COMPLETED ?? null : null;
  const delayMinutes = !task.dueDate || task.state === 'CANCELLED' ? null : minutes((handedIn ?? now).getTime() - task.dueDate.getTime());
  return {
    stage, acceptance,
    assignmentId: assignment?.id ?? null, assignedAt: assignment?.at ?? null, assignedById: assignment?.actorId ?? null,
    deliveredAt: at.DELIVERED ?? null, firstViewedAt: at.VIEWED ?? null, firstViewedById: viewer,
    viewKnown: !!at.VIEWED || !(assignment?.details as { backfilled?: boolean } | undefined)?.backfilled,
    acceptedAt: at.ACCEPTED ?? null, startedAt: at.STARTED ?? null, submittedAt: at.SUBMITTED ?? null,
    reviewStartedAt: at.REVIEW_STARTED ?? null, approvedAt: at.APPROVED ?? null, completedAt: at.COMPLETED ?? null,
    returns, reassignments,
    waitingMinutes: minutes(waiting), progressMinutes: minutes(progress), reviewMinutes: minutes(review),
    completionMinutes: handedIn && firstAssigned ? minutes(handedIn.getTime() - firstAssigned.getTime()) : null,
    delayMinutes, overdue: !!task.dueDate && !HANDED_IN.has(task.state) && task.state !== 'CANCELLED' && task.dueDate < now,
  };
}

/** The records of many tasks, each in the order it was written. */
export async function eventsOf(taskIds: readonly string[], db: Tx = prisma): Promise<Map<string, TaskEventRow[]>> {
  const out = new Map<string, TaskEventRow[]>();
  for (let i = 0; i < taskIds.length; i += 1000) {
    const rows = await db.taskEvent.findMany({ where: { taskId: { in: taskIds.slice(i, i + 1000) } }, orderBy: { seq: 'asc' } });
    for (const r of rows) { const list = out.get(r.taskId); if (list) list.push(r); else out.set(r.taskId, [r]); }
  }
  return out;
}

/** Written by the system or the reader's own page, never twice for the same fact. */
export async function recordEvent(e: Omit<Prisma.TaskEventCreateManyInput, 'id' | 'seq'>, db: Tx = prisma): Promise<boolean> {
  return (await db.taskEvent.createMany({ data: [e], skipDuplicates: true })).count === 1;
}

/**
 * The first time the person a task is with — its assignee, or a colleague sharing it — has it open in front of
 * them. Called by the task's page once it is shown, never by a list, a search or a background read; and it
 * is only a sighting: taking the work on is the person's own, separate act.
 */
export async function recordView(task: { id: string; organizationId: string; assigneeId: string | null; state: string }, userId: string): Promise<boolean> {
  if (['CREATED', 'CLOSED', 'CANCELLED'].includes(task.state)) return false;
  if (task.assigneeId !== userId && !(await prisma.taskMember.findFirst({ where: { taskId: task.id, userId }, select: { id: true } }))) return false;
  const round = await prisma.taskEvent.findFirst({ where: { taskId: task.id, kind: { in: [...ASSIGNING] } }, orderBy: { seq: 'desc' }, select: { id: true } });
  return recordEvent({
    organizationId: task.organizationId, taskId: task.id, kind: 'VIEWED', actorId: userId, assigneeId: task.assigneeId,
    refKey: `view:${round?.id ?? task.id}:${userId}`,
  });
}

/* ── Watching and reporting ──────────────────────────────────────────── */

export interface AccountabilityFilters {
  q?: string; userId?: string; departmentCode?: string; companyId?: string; projectId?: string; taskId?: string; source?: string;
  state?: string[]; stage?: string[]; acceptance?: string[];
  from?: Date; to?: Date; dueFrom?: Date; dueTo?: Date; overdue?: boolean;
}
/** Far above any agency's work in a period; past it the page says so, and asks for a narrower view. */
export const TASK_CAP = 5000;

export interface AccountabilityRow extends Omit<TaskMetrics, 'assignmentId' | 'assignedById' | 'firstViewedById'> {
  id: string; code: string; title: string; state: string; priority: string; source: string; departmentCode: string;
  dueDate: Date | null; createdAt: Date;
  project: { id: string; code: string; name: string }; company: { id: string; name: string };
  assignee: { id: string; fullName: string } | null; assignedBy: string | null;
}

type Reader = ReachActor & { id: string; organizationId: string };

/** Every task the reader may see that fits, with its times worked out. */
export async function accountabilityRows(reader: Reader, f: AccountabilityFilters, now = new Date()) {
  const reach = await reachOf(reader);
  const range = (from?: Date, to?: Date) => ({ ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) });
  const and: Prisma.TaskWhereInput[] = [];
  if (f.q) and.push({ OR: [{ title: { contains: f.q, mode: 'insensitive' } }, { code: { contains: f.q, mode: 'insensitive' } }, { project: { name: { contains: f.q, mode: 'insensitive' } } }, { project: { company: { legalName: { contains: f.q, mode: 'insensitive' } } } }, { assignee: { fullName: { contains: f.q, mode: 'insensitive' } } }] });
  if (f.userId) and.push({ OR: [{ assigneeId: f.userId }, { members: { some: { userId: f.userId } } }] });
  if (f.overdue) and.push({ dueDate: { lt: now } });
  const tasks = await prisma.task.findMany({
    where: narrowed('task', reach, {
      organizationId: reader.organizationId, project: { deletedAt: null, ...(f.companyId ? { companyId: f.companyId } : {}) },
      ...(f.taskId ? { id: f.taskId } : {}), ...(f.projectId ? { projectId: f.projectId } : {}), ...(f.departmentCode ? { departmentCode: f.departmentCode } : {}),
      ...(f.source ? { sourceType: f.source } : {}), ...(f.state?.length ? { state: { in: f.state } } : {}),
      ...(f.from || f.to ? { createdAt: range(f.from, f.to) } : {}), ...(f.dueFrom || f.dueTo ? { dueDate: range(f.dueFrom, f.dueTo) } : {}),
      ...(and.length ? { AND: and } : {}),
    }) as Prisma.TaskWhereInput,
    select: {
      id: true, code: true, title: true, state: true, priority: true, sourceType: true, departmentCode: true, dueDate: true, createdAt: true, assigneeId: true,
      assignee: { select: { id: true, fullName: true } },
      project: { select: { id: true, code: true, name: true, company: { select: { id: true, legalName: true, brandName: true } } } },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: TASK_CAP,
  });
  const events = await eventsOf(tasks.map((t) => t.id));
  const worked = tasks.map((t) => ({ t, m: metricsOf(t, events.get(t.id) ?? [], now) }))
    .filter(({ m }) => (!f.stage?.length || f.stage.includes(m.stage)) && (!f.acceptance?.length || (!!m.acceptance && f.acceptance.includes(m.acceptance))) && (!f.overdue || m.overdue));
  const givers = [...new Set(worked.map(({ m }) => m.assignedById).filter((x): x is string => !!x))];
  const names = new Map((givers.length ? await prisma.user.findMany({ where: { organizationId: reader.organizationId, id: { in: givers } }, select: { id: true, fullName: true }, take: givers.length }) : []).map((u) => [u.id, u.fullName]));
  const rows: AccountabilityRow[] = worked.map(({ t, m }) => {
    const { assignmentId: _a, assignedById, firstViewedById: _v, ...times } = m;
    return {
      id: t.id, code: t.code, title: t.title, state: t.state, priority: t.priority, source: t.sourceType, departmentCode: t.departmentCode, dueDate: t.dueDate, createdAt: t.createdAt,
      project: { id: t.project.id, code: t.project.code, name: t.project.name },
      company: { id: t.project.company.id, name: t.project.company.brandName || t.project.company.legalName },
      assignee: t.assignee, assignedBy: assignedById ? names.get(assignedById) ?? null : null, ...times,
    };
  });
  return { rows, events, limited: tasks.length === TASK_CAP };
}

const SORTS: Record<string, (r: AccountabilityRow) => string | number | null> = {
  assignedAt: (r) => r.assignedAt?.getTime() ?? null, firstViewedAt: (r) => r.firstViewedAt?.getTime() ?? null, acceptedAt: (r) => r.acceptedAt?.getTime() ?? null,
  startedAt: (r) => r.startedAt?.getTime() ?? null, submittedAt: (r) => r.submittedAt?.getTime() ?? null, completedAt: (r) => (r.completedAt ?? r.approvedAt)?.getTime() ?? null,
  dueDate: (r) => r.dueDate?.getTime() ?? null, delay: (r) => r.delayMinutes, waiting: (r) => r.waitingMinutes, progress: (r) => r.progressMinutes, review: (r) => r.reviewMinutes,
  title: (r) => r.title, assignee: (r) => r.assignee?.fullName ?? null, project: (r) => r.project.name, stage: (r) => r.stage,
};
export const ACCOUNTABILITY_SORTS = Object.keys(SORTS);

/** A row with nothing to sort on goes last, whichever way the list runs. */
export function sortRows(rows: AccountabilityRow[], by = 'assignedAt', order: 'asc' | 'desc' = 'desc'): AccountabilityRow[] {
  const key = SORTS[by] ?? SORTS.assignedAt!;
  const dir = order === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = key(a); const y = key(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return (typeof x === 'string' ? x.localeCompare(String(y), 'fa') : x - Number(y)) * dir || a.code.localeCompare(b.code);
  });
}

const mean = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

export function totalsOf(rows: readonly AccountabilityRow[]) {
  return {
    tasks: rows.length,
    notViewed: rows.filter((r) => r.acceptance === 'NOT_VIEWED').length,
    notAccepted: rows.filter((r) => r.acceptance === 'VIEWED').length,
    inProgress: rows.filter((r) => r.stage === 'IN_PROGRESS').length,
    review: rows.filter((r) => ['SUBMITTED', 'UNDER_REVIEW'].includes(r.stage)).length,
    done: rows.filter((r) => ['APPROVED', 'COMPLETED'].includes(r.stage)).length,
    overdue: rows.filter((r) => r.overdue).length,
  };
}

export interface EmployeeRow {
  id: string; fullName: string; tasks: number; done: number; open: number; overdue: number; returned: number; handedAway: number;
  /** Of the work handed in that had a deadline, how much was in time. */
  onTimePercent: number | null;
  avgWaiting: number | null; avgProgress: number | null; avgReview: number | null; totalDelay: number;
  /** What they themselves did on these tasks, by kind. */
  actions: Record<string, number>; actionsTotal: number; lastActionAt: Date | null;
}

/**
 * Each person's work in the view: the tasks that are theirs now, and what they did — counted from the recorded
 * events, only those a person performed (a reminder or a delivery the system made is nobody's doing).
 */
export async function employeeRows(organizationId: string, rows: readonly AccountabilityRow[], events: ReadonlyMap<string, TaskEventRow[]>, only?: string): Promise<EmployeeRow[]> {
  const mine = new Map<string, AccountabilityRow[]>();
  const acted = new Map<string, { actions: Record<string, number>; total: number; last: Date | null; away: number }>();
  const slot = (id: string) => { const s = acted.get(id) ?? { actions: {}, total: 0, last: null, away: 0 }; acted.set(id, s); return s; };
  for (const r of rows) {
    if (r.assignee) mine.set(r.assignee.id, [...(mine.get(r.assignee.id) ?? []), r]);
    for (const e of events.get(r.id) ?? []) {
      if (e.kind === 'REASSIGNED' && e.previousAssigneeId) slot(e.previousAssigneeId).away += 1;
      if (e.source !== 'USER' || !e.actorId) continue;
      const s = slot(e.actorId);
      s.actions[e.kind] = (s.actions[e.kind] ?? 0) + 1; s.total += 1;
      if (!s.last || e.at > s.last) s.last = e.at;
    }
  }
  const ids = [...new Set([...mine.keys(), ...acted.keys()])].filter((id) => !only || id === only);
  const people = ids.length ? await prisma.user.findMany({ where: { organizationId, id: { in: ids } }, select: { id: true, fullName: true }, take: ids.length }) : [];
  return people.map((p) => {
    const own = mine.get(p.id) ?? [];
    const did = acted.get(p.id);
    const judged = own.filter((r) => r.delayMinutes !== null && r.completionMinutes !== null);
    return {
      id: p.id, fullName: p.fullName, tasks: own.length,
      done: own.filter((r) => ['APPROVED', 'COMPLETED'].includes(r.stage)).length,
      open: own.filter((r) => !['APPROVED', 'COMPLETED', 'CANCELLED'].includes(r.stage)).length,
      overdue: own.filter((r) => r.overdue).length, returned: own.reduce((n, r) => n + r.returns, 0), handedAway: did?.away ?? 0,
      onTimePercent: judged.length ? Math.round((judged.filter((r) => r.delayMinutes === 0).length / judged.length) * 100) : null,
      avgWaiting: mean(own.filter((r) => r.acceptedAt).map((r) => r.waitingMinutes)),
      avgProgress: mean(own.filter((r) => r.progressMinutes > 0).map((r) => r.progressMinutes)),
      avgReview: mean(own.filter((r) => r.reviewMinutes > 0).map((r) => r.reviewMinutes)),
      totalDelay: own.reduce((n, r) => n + (r.delayMinutes ?? 0), 0),
      actions: did?.actions ?? {}, actionsTotal: did?.total ?? 0, lastActionAt: did?.last ?? null,
    };
  }).sort((a, b) => b.tasks - a.tasks || b.actionsTotal - a.actionsTotal || a.fullName.localeCompare(b.fullName, 'fa'));
}
