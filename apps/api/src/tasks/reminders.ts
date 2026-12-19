import { prisma } from '../db.js';
import { notify } from '../mail/notify.js';
import { loadCalendar } from '../sla/engine.js';
import { businessHoursBetween, clampToWorking } from '../lib/business-calendar.js';
import { eventsOf, metricsOf, recordEvent, type TaskMetrics } from './accountability.js';
import { noticeRules, type TaskNoticeRuleInForce } from './rules.js';

/**
 * ADR-153 — speaking up about a task nobody has seen, taken on or started, whose deadline is near or past.
 * Each rule counts working hours on the organisation's calendar and speaks only inside them. A notice is
 * claimed in `task_notices_sent` before it is sent, once per person for each step of each round (this
 * assignment, this deadline), so a repeated run, a restart or a second server sends nothing twice; and a
 * run that comes late sends the latest step only, not every one it missed.
 */
const CLOSED = ['APPROVED', 'CLOSED', 'CANCELLED'];
const WAITING_STATES = ['ASSIGNED', 'REASSIGNED'];
const WORKING_STATES = ['ASSIGNED', 'REASSIGNED', 'ACCEPTED', 'CLARIFICATION_REQUESTED', 'IN_PROGRESS', 'BLOCKED', 'REVISION_REQUIRED'];

type Task = Awaited<ReturnType<typeof openTasks>>[number];
const openTasks = (organizationId: string) => prisma.task.findMany({
  where: { organizationId, state: { notIn: [...CLOSED, 'CREATED'] }, assigneeId: { not: null }, project: { deletedAt: null, state: { notIn: ['CLOSED', 'CANCELLED'] } } },
  select: {
    id: true, code: true, title: true, state: true, assigneeId: true, createdById: true, dueDate: true, departmentCode: true,
    assignee: { select: { fullName: true } }, project: { select: { name: true, accountOwnerId: true } },
  },
  orderBy: { id: 'asc' }, take: 20_000,
});

/** When a rule's clock started for this task, and the round it belongs to; null when the rule has nothing to say. */
function clockOf(rule: string, t: Task, m: TaskMetrics, now: Date): { from: Date; cycle: string } | null {
  const round = m.assignmentId ?? t.id;
  if (rule === 'NOT_VIEWED') return WAITING_STATES.includes(t.state) && !m.firstViewedAt && m.viewKnown && m.assignedAt ? { from: m.assignedAt, cycle: round } : null;
  if (rule === 'NOT_ACCEPTED') return WAITING_STATES.includes(t.state) && m.firstViewedAt ? { from: m.firstViewedAt, cycle: round } : null;
  if (rule === 'NOT_STARTED') return t.state === 'ACCEPTED' && m.acceptedAt ? { from: m.acceptedAt, cycle: round } : null;
  if (!t.dueDate || !WORKING_STATES.includes(t.state)) return null;
  const cycle = t.dueDate.toISOString();
  if (rule === 'DEADLINE_NEAR') return t.dueDate > now ? { from: t.dueDate, cycle } : null;
  if (rule === 'OVERDUE') return t.dueDate <= now ? { from: t.dueDate, cycle } : null;
  return null;
}

const TITLES: Record<string, (code: string) => string> = {
  NOT_VIEWED: (c) => `وظیفهٔ ${c} هنوز دیده نشده است`,
  NOT_ACCEPTED: (c) => `وظیفهٔ ${c} دیده شده و هنوز پذیرفته نشده است`,
  NOT_STARTED: (c) => `وظیفهٔ ${c} پذیرفته شده و هنوز شروع نشده است`,
  DEADLINE_NEAR: (c) => `مهلت وظیفهٔ ${c} نزدیک است`,
  OVERDUE: (c) => `وظیفهٔ ${c} از مهلت گذشته است`,
};

async function supervisorOf(rule: TaskNoticeRuleInForce, t: Task, managers: ReadonlyMap<string, string | null>): Promise<string | null> {
  const order = rule.escalateTo === 'CREATOR' ? [t.createdById, t.project.accountOwnerId]
    : rule.escalateTo === 'UNIT_MANAGER' ? [managers.get(t.departmentCode), t.project.accountOwnerId, t.createdById]
      : [t.project.accountOwnerId, t.createdById];
  // Nobody is told to chase themselves.
  return order.find((id) => id && id !== t.assigneeId) ?? null;
}

export async function runTaskReminders(now = new Date()): Promise<{ reminded: number; escalated: number; overdue: number }> {
  const out = { reminded: 0, escalated: 0, overdue: 0 };
  for (const org of await prisma.organization.findMany({ where: { isActive: true }, select: { id: true } })) {
    const tasks = await openTasks(org.id);
    if (!tasks.length) continue;
    const events = await eventsOf(tasks.map((t) => t.id));
    const measured = tasks.map((t) => ({ t, m: metricsOf(t, events.get(t.id) ?? [], now) }));
    // Falling past the deadline is a fact of the record whatever the rules or the hour: once per deadline.
    for (const { t, m } of measured) {
      if (m.overdue && t.dueDate && await recordEvent({
        organizationId: org.id, taskId: t.id, kind: 'OVERDUE', source: 'SYSTEM', assigneeId: t.assigneeId,
        details: { due: t.dueDate.toISOString() }, refKey: `overdue:${t.id}:${t.dueDate.toISOString()}`, at: now,
      })) out.overdue += 1;
    }
    const cal = await loadCalendar(org.id);
    if (clampToWorking(now, cal).getTime() !== now.getTime()) continue;
    const rules = (await noticeRules(org.id)).filter((r) => r.kind === 'TIMED' && r.enabled);
    const managers = new Map((await prisma.department.findMany({ where: { organizationId: org.id }, select: { code: true, managerId: true }, take: 500 })).map((d) => [d.code, d.managerId]));

    for (const { t, m } of measured) for (const rule of rules) {
      const clock = clockOf(rule.code, t, m, now);
      if (!clock) continue;
      const before = rule.code === 'DEADLINE_NEAR';
      const hours = before ? businessHoursBetween(now, clock.from, cal) : businessHoursBetween(clock.from, now, cal);
      const body = `${t.title} — ${t.project.name}`;
      const step = before ? (hours <= rule.afterHours ? 1 : 0)
        : hours < rule.afterHours ? 0 : Math.min(rule.maxTimes, rule.repeatHours > 0 ? Math.floor((hours - rule.afterHours) / rule.repeatHours) + 1 : 1);
      const send = async (userId: string, name: string, kind: 'REMINDED' | 'ESCALATED', title: string, text: string) => {
        const claimed = await prisma.taskNoticeSent.createMany({ data: [{ organizationId: org.id, taskId: t.id, code: rule.code, cycle: clock.cycle, step: name, userId, sentAt: now }], skipDuplicates: true });
        if (!claimed.count) return false;
        await notify({ userId, kind: kind === 'REMINDED' ? 'TASK_REMINDER' : 'TASK_ESCALATION', entityType: 'task', entityId: t.id, severity: 'WARNING', title, body: text });
        await recordEvent({
          organizationId: org.id, taskId: t.id, kind, source: 'SYSTEM', assigneeId: t.assigneeId, details: { rule: rule.code, toUserId: userId },
          refKey: `notice:${t.id}:${rule.code}:${clock.cycle}:${name}:${userId}`, at: now,
        });
        return true;
      };
      const title = TITLES[rule.code]!(t.code);
      if (step > 0 && rule.maxTimes > 0 && await send(t.assigneeId!, `REMIND-${step}`, 'REMINDED', title, body)) out.reminded += 1;
      if (!before && rule.escalateAfterHours !== null && hours >= rule.escalateAfterHours) {
        const boss = await supervisorOf(rule, t, managers);
        if (boss && await send(boss, 'ESCALATE', 'ESCALATED', title, `${body} — مسئول: ${t.assignee?.fullName ?? '—'}`)) out.escalated += 1;
      }
    }
  }
  return out;
}

/** A task reaching the person it was given to: the notice, and that it was delivered. */
export async function announceAssignment(task: { id: string; code: string; title: string; organizationId: string; assigneeId: string | null }, actorId: string, how: 'ASSIGNED' | 'REASSIGNED' | 'CLARIFIED' = 'ASSIGNED') {
  if (!task.assigneeId) return;
  const round = await prisma.taskEvent.findFirst({ where: { taskId: task.id, kind: { in: ['ASSIGNED', 'REASSIGNED'] } }, orderBy: { seq: 'desc' }, select: { id: true } });
  if (task.assigneeId !== actorId) {
    await notify({
      userId: task.assigneeId, kind: 'TASK_ASSIGNED', entityType: 'task', entityId: task.id, severity: 'INFO',
      title: how === 'CLARIFIED' ? `به پرسش شما پاسخ داده شد: ${task.code}` : `وظیفهٔ تازه: ${task.code}`,
      body: how === 'CLARIFIED' ? task.title : `${task.title} — ببینید و بپذیرید، یا با دلیل رد کنید.`,
    });
  }
  if (how !== 'CLARIFIED') await recordDelivered(task, round?.id);
}

/** That the work is now in front of the person it was given to: in their queue and their notices. */
export async function recordDelivered(task: { id: string; organizationId: string; assigneeId: string | null }, roundId?: string) {
  const round = roundId ?? (await prisma.taskEvent.findFirst({ where: { taskId: task.id, kind: { in: ['ASSIGNED', 'REASSIGNED'] } }, orderBy: { seq: 'desc' }, select: { id: true } }))?.id ?? task.id;
  await recordEvent({ organizationId: task.organizationId, taskId: task.id, kind: 'DELIVERED', source: 'SYSTEM', assigneeId: task.assigneeId, details: { toUserId: task.assigneeId }, refKey: `delivered:${round}` });
}
