import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import { app as getApp, closeApp, expectOk, get, login, move, post, put } from './helpers.js';
import { prisma } from '../src/db.js';
import { nextCode } from '../src/lib/codes.js';
import { eventsOf, metricsOf } from '../src/tasks/accountability.js';
import { runTaskReminders } from '../src/tasks/reminders.js';

/** ADR-153: what is recorded about a task, who may read it, what is worked out from it, and when the system speaks up. */
let am: string; let designer: string; let admin: string;
let amId: string; let designerId: string; let otherId: string; let org: string; let projectId: string;
const mark = `ACC${Date.now().toString(36)}`;
const made: string[] = [];

async function newTask(data: Record<string, unknown> = {}) {
  const t = await prisma.task.create({ data: {
    organizationId: org, code: await nextCode(prisma, 'task'), projectId, title: `${mark} پوستر`, departmentCode: 'CR',
    sourceType: 'TASK', sourceRef: mark, createdById: amId, state: 'CREATED', ...data,
  } as never });
  made.push(t.id);
  return t;
}
const kinds = async (id: string) => ((await eventsOf([id])).get(id) ?? []).map((e) => e.kind);
const metrics = async (id: string) => metricsOf(await prisma.task.findUniqueOrThrow({ where: { id } }), (await eventsOf([id])).get(id) ?? []);

beforeAll(async () => {
  [am, designer, admin] = await Promise.all(['account.manager@hiva.local', 'designer@hiva.local', 'admin@hiva.local'].map((u) => login(u)));
  const a = await prisma.user.findFirstOrThrow({ where: { email: 'account.manager@hiva.local' } });
  amId = a.id; org = a.organizationId;
  designerId = (await prisma.user.findFirstOrThrow({ where: { email: 'designer@hiva.local' } })).id;
  otherId = (await prisma.user.findFirstOrThrow({ where: { email: 'creative@hiva.local' } })).id;
  projectId = (await prisma.project.findFirstOrThrow({ where: { accountOwnerId: amId, deletedAt: null, state: { notIn: ['CLOSED', 'CANCELLED'] } } })).id;
});
afterAll(async () => {
  await prisma.taskNoticeRule.deleteMany({ where: { organizationId: org } });
  await closeApp();
});

describe('What is recorded (ADR-153)', () => {
  it('writes each step once, with who and when, and tells a sighting from an acceptance', async () => {
    const t = await newTask();
    expectOk(await move('task', t.id, 'assign', am, undefined, { assigneeId: designerId }), 'assign');
    expect(await kinds(t.id)).toEqual(['CREATED', 'ASSIGNED', 'DELIVERED']);
    expect(await prisma.notification.count({ where: { userId: designerId, kind: 'TASK_ASSIGNED', entityId: t.id } })).toBe(1);

    // Reading it, listing it, or someone else opening it is not the assignee seeing it.
    await get(`/tasks/${t.id}`, designer);
    await get('/tasks', designer);
    expect(expectOk(await post(`/tasks/${t.id}/viewed`, am, {}), 'am views').recorded).toBe(false);
    expect((await metrics(t.id)).acceptance).toBe('NOT_VIEWED');

    expect(expectOk(await post(`/tasks/${t.id}/viewed`, designer, {}), 'views').recorded).toBe(true);
    expect(expectOk(await post(`/tasks/${t.id}/viewed`, designer, {}), 'views again').recorded).toBe(false);
    const seen = await metrics(t.id);
    expect(seen).toMatchObject({ acceptance: 'VIEWED', stage: 'VIEWED', acceptedAt: null, firstViewedById: designerId });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: t.id } })).state).toBe('ASSIGNED');

    expectOk(await move('task', t.id, 'accept', designer), 'accept');
    expectOk(await move('task', t.id, 'start', designer), 'start');
    expect((await kinds(t.id)).slice(-2)).toEqual(['ACCEPTED', 'STARTED']);
    const after = await metrics(t.id);
    expect(after).toMatchObject({ acceptance: 'ACCEPTED', stage: 'IN_PROGRESS' });
    expect(after.firstViewedAt!.getTime()).toBeLessThanOrEqual(after.acceptedAt!.getTime());
  });

  it('lets a task be declined only with a reason, and starts a new round when it goes to someone else', async () => {
    const t = await newTask();
    expectOk(await move('task', t.id, 'assign', am, undefined, { assigneeId: designerId }), 'assign');
    await post(`/tasks/${t.id}/viewed`, designer, {});
    expect((await move('task', t.id, 'decline', designer)).status).toBeGreaterThanOrEqual(400);
    expectOk(await move('task', t.id, 'decline', designer, 'ظرفیت این هفته پر است'), 'decline');
    expect(await metrics(t.id)).toMatchObject({ acceptance: 'DECLINED', stage: 'CLARIFICATION' });
    const declined = (await prisma.taskEvent.findMany({ where: { taskId: t.id, kind: 'DECLINED' } }))[0]!;
    expect(declined).toMatchObject({ actorId: designerId, note: 'ظرفیت این هفته پر است', source: 'USER' });
    expect(await prisma.notification.count({ where: { userId: amId, entityId: t.id, title: { contains: 'رد شد' } } })).toBe(1);

    // Given to someone else by any road, the record keeps both names.
    await prisma.task.update({ where: { id: t.id }, data: { state: 'ASSIGNED' } });
    expectOk(await move('task', t.id, 'reassign', am, 'جابه‌جایی کار', { assigneeId: otherId }), 'reassign');
    const moved = (await prisma.taskEvent.findMany({ where: { taskId: t.id, kind: 'REASSIGNED' } })).at(-1)!;
    expect(moved).toMatchObject({ previousAssigneeId: designerId, assigneeId: otherId });
    const m = await metrics(t.id);
    expect(m).toMatchObject({ firstViewedAt: null, acceptedAt: null, reassignments: 1 });
    expect(await prisma.taskEvent.count({ where: { taskId: t.id, kind: 'VIEWED' } })).toBe(1);
  });

  it('cannot be changed or removed, by anyone', async () => {
    const e = await prisma.taskEvent.findFirstOrThrow({ where: { taskId: made[0]! } });
    await expect(prisma.taskEvent.update({ where: { id: e.id }, data: { kind: 'ACCEPTED' } })).rejects.toThrow(/append-only/);
    await expect(prisma.taskEvent.delete({ where: { id: e.id } })).rejects.toThrow(/append-only/);
    expect(await prisma.taskEvent.count({ where: { id: e.id } })).toBe(1);
  });
});

describe('The figures', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 10, 1, h));
  const ev = (kind: string, h: number, toState: string | null = null, actorId = 'u') => ({ id: `${kind}${h}`, kind, at: at(h), actorId, assigneeId: 'u', toState });

  it('adds up waiting, doing and reviewing, and the delay to the hand-in, not to now', () => {
    const m = metricsOf({ state: 'CLOSED', assigneeId: 'u', dueDate: at(30) }, [
      ev('CREATED', 0, 'CREATED', 'm'), ev('ASSIGNED', 1, 'ASSIGNED', 'm'), ev('VIEWED', 2), ev('ACCEPTED', 4, 'ACCEPTED'), ev('STARTED', 5, 'IN_PROGRESS'),
      ev('SUBMITTED', 10, 'SUBMITTED'), ev('RETURNED', 12, 'REVISION_REQUIRED', 'm'), ev('RESUMED', 13, 'IN_PROGRESS'), ev('SUBMITTED', 33, 'SUBMITTED'), ev('APPROVED', 35, 'APPROVED', 'm'), ev('COMPLETED', 40, 'CLOSED', 'm'),
    ], at(500));
    expect(m).toMatchObject({
      stage: 'COMPLETED', acceptance: 'ACCEPTED', waitingMinutes: 180, progressMinutes: 25 * 60, reviewMinutes: 4 * 60, completionMinutes: 32 * 60, delayMinutes: 180, returns: 1, overdue: false,
    });
  });

  it('counts what is still going on up to now', () => {
    const m = metricsOf({ state: 'ASSIGNED', assigneeId: 'u', dueDate: at(5) }, [ev('CREATED', 0, 'CREATED', 'm'), ev('ASSIGNED', 1, 'ASSIGNED', 'm')], at(7));
    expect(m).toMatchObject({ stage: 'ASSIGNED', acceptance: 'NOT_VIEWED', waitingMinutes: 360, delayMinutes: 120, overdue: true, completionMinutes: null });
  });
});

describe('Who may watch', () => {
  it('gives the page to whoever hands out work, within what they see, and filters it', async () => {
    expect((await get('/task-accountability', designer)).status).toBe(403);
    const all = expectOk(await get('/task-accountability', am, { q: mark }), 'am');
    expect(all.total).toBe(2);
    expect(all.items.find((i: { id: string }) => i.id === made[0])).toMatchObject({ stage: 'IN_PROGRESS', assignee: { id: designerId }, project: { id: projectId } });
    expect(expectOk(await get('/task-accountability', am, { q: mark, acceptance: 'NOT_VIEWED' }), 'not viewed').items.map((i: { id: string }) => i.id)).toEqual([made[1]]);
    expect(expectOk(await get('/task-accountability', am, { q: mark, userId: designerId }), 'person').total).toBe(1);
    expect((await get('/task-accountability', am, { stage: 'NOPE' })).status).toBe(400);
    expect((await get('/task-accountability', am, { sort: 'password' })).status).toBe(400);
    const person = all.people.find((p: { id: string }) => p.id === designerId);
    expect(person).toMatchObject({ tasks: 1, open: 1, handedAway: 1 });
    expect(person.actions).toMatchObject({ VIEWED: 2, ACCEPTED: 1, STARTED: 1, DECLINED: 1 });
    // What the system did is nobody's doing.
    expect(person.actions.DELIVERED).toBeUndefined();
  });

  it('shows the person on a task the whole record kept about it', async () => {
    const t = expectOk(await get(`/tasks/${made[0]}/timeline`, designer), 'timeline');
    expect(t.events.map((e: { kind: string }) => e.kind)).toEqual(['CREATED', 'ASSIGNED', 'DELIVERED', 'VIEWED', 'ACCEPTED', 'STARTED']);
    expect(t.metrics).toMatchObject({ stage: 'IN_PROGRESS', firstViewedBy: 'بهراد مهرنیا' });
  });

  it('writes the same figures to Excel, in the language asked for', async () => {
    const app = await getApp();
    const res = await app.inject({ method: 'GET', url: `/api/v1/task-accountability/report.xlsx?q=${mark}`, headers: { authorization: `Bearer ${am}`, 'accept-language': 'en' } });
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as never);
    expect(wb.worksheets).toHaveLength(4);
    expect(wb.worksheets[2]!.rowCount).toBe(1 + 2);
    const events = await prisma.taskEvent.count({ where: { taskId: { in: made.slice(0, 2) } } });
    expect(wb.worksheets[3]!.rowCount).toBe(1 + events);
    expect(wb.worksheets.map((w) => w.name).join()).not.toMatch(/[ء-ی]/);
    expect(await prisma.auditEvent.count({ where: { actorId: amId, action: 'EXPORT', entityType: 'task-accountability' } })).toBeGreaterThan(0);
    expect((await get('/task-accountability/report.xlsx', designer)).status).toBe(403);
  });
});

describe('When the system speaks up', () => {
  // A Wednesday morning in working hours, whatever the day the suite runs.
  const now = new Date('2026-12-16T07:30:00Z');
  const rule = (over: Record<string, unknown>) => ({ enabled: true, afterHours: 2, repeatHours: 4, maxTimes: 2, escalateAfterHours: 8, escalateTo: 'ACCOUNT_OWNER', ...over });
  const sent = (taskId: string) => prisma.taskNoticeSent.findMany({ where: { taskId }, orderBy: { sentAt: 'asc' } });

  it('reminds the assignee, then tells the supervisor, and never twice', async () => {
    const t = await newTask({ state: 'ASSIGNED', assigneeId: designerId, createdAt: new Date() });
    const later = (days: number) => new Date(now.getTime() + days * 86_400_000);
    const assigned = (await prisma.taskEvent.findFirstOrThrow({ where: { taskId: t.id, kind: 'ASSIGNED' } })).at;
    // Two working weeks on from the assignment, inside working hours.
    let when = later(0);
    while (when.getTime() < assigned.getTime() + 14 * 86_400_000) when = new Date(when.getTime() + 7 * 86_400_000);
    const first = await runTaskReminders(when);
    expect(first.reminded).toBeGreaterThan(0);
    const after = await sent(t.id);
    expect(after.filter((s) => s.userId === designerId && s.code === 'NOT_VIEWED')).toHaveLength(1);
    expect(after.filter((s) => s.userId === amId && s.step === 'ESCALATE')).toHaveLength(1);
    await runTaskReminders(when);
    await Promise.all([runTaskReminders(when), runTaskReminders(when)]);
    expect(await sent(t.id)).toHaveLength(after.length);
    expect(await prisma.notification.count({ where: { entityId: t.id, kind: 'TASK_REMINDER' } })).toBe(1);
    expect(await prisma.taskEvent.count({ where: { taskId: t.id, kind: 'REMINDED', source: 'SYSTEM' } })).toBe(1);

    // Nothing outside working hours: the same day at two in the morning.
    const night = new Date(when); night.setUTCHours(22, 30);
    const before = (await prisma.taskNoticeSent.count());
    await runTaskReminders(night);
    expect(await prisma.taskNoticeSent.count()).toBe(before);
  });

  it('records falling past the deadline once, and obeys a rule turned off', async () => {
    expectOk(await put('/task-notice-rules', admin, { rules: [{ code: 'NOT_VIEWED', ...rule({ enabled: false }) }, { code: 'OVERDUE', ...rule({ enabled: false }) }] }), 'rules');
    expect((await put('/task-notice-rules', designer, { rules: [{ code: 'OVERDUE', ...rule({}) }] })).status).toBe(403);
    const t = await newTask({ state: 'ASSIGNED', assigneeId: designerId, dueDate: new Date(Date.now() - 5 * 86_400_000) });
    await runTaskReminders();
    await runTaskReminders();
    expect(await prisma.taskEvent.count({ where: { taskId: t.id, kind: 'OVERDUE' } })).toBe(1);
    expect((await sent(t.id)).filter((s) => ['NOT_VIEWED', 'OVERDUE'].includes(s.code))).toHaveLength(0);
  });
});
