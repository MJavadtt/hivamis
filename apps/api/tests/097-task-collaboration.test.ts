import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app, closeApp, get, login, post, move, expectOk, call } from './helpers.js';
import { prisma } from '../src/db.js';
import { sendOverdueDigest, startOfDayIn } from '../src/tasks/overdue.js';

/**
 * ADR-138: a task's two-way statuses (asking for clarification, being handed to someone else), people who
 * share it beside its one assignee, and the overdue reminder sent once a day by the organisation's clock.
 * Every assertion is against the database the routes write to.
 */
let T: Record<string, string>;
let ids: Record<string, string>;
let taskId: string;

beforeAll(async () => {
  await app();
  T = {
    accountManager: await login('account.manager@hiva.local'),
    designer: await login('designer@hiva.local'),
    strategy: await login('strategy@hiva.local'),
  };
  const users = await prisma.user.findMany({
    where: { email: { in: ['account.manager@hiva.local', 'designer@hiva.local', 'strategy@hiva.local'] } },
    select: { id: true, email: true, departmentId: true, department: { select: { code: true } } },
  });
  const by = (e: string) => users.find((u) => u.email === e)!;
  ids = { accountManager: by('account.manager@hiva.local').id, designer: by('designer@hiva.local').id, strategy: by('strategy@hiva.local').id };
  const unit = by('strategy@hiva.local').department!.code;
  expect(unit).not.toBe(by('designer@hiva.local').department?.code);
  const project = await prisma.project.findFirstOrThrow({ where: { organizationId: (await prisma.user.findUniqueOrThrow({ where: { id: ids.accountManager } })).organizationId } });
  await prisma.project.update({ where: { id: project.id }, data: { accountOwnerId: ids.accountManager } });
  const task = expectOk(await post('/tasks', T.accountManager, {
    projectId: project.id, title: 'تحلیل رقبا — آزمون همکاری', departmentCode: unit, assigneeId: ids.strategy,
    sourceType: 'TASK', sourceRef: 'ADR-138', estimateHours: 4,
  }), 'task');
  taskId = task.id;
  expect(task.state).toBe('ASSIGNED');
});
afterAll(closeApp);

describe('Two-way statuses', () => {
  it('the assignee asks before going on, and whoever dispatched answers; both are kept with the reason', async () => {
    expectOk(await move('task', taskId, 'request_clarification', T.strategy, 'بازهٔ زمانی تحلیل رقبا چند ماه است؟'), 'ask');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).state).toBe('CLARIFICATION_REQUESTED');
    // The acceptance clock does not run while the question waits.
    const clock = await prisma.slaClock.findFirst({ where: { entityType: 'task', entityId: taskId, policy: { code: 'SLA_TASK_ACCEPTANCE' } }, orderBy: { startedAt: 'desc' } });
    expect(clock?.state).toBe('PAUSED');

    const noReason = await move('task', taskId, 'clarify', T.accountManager);
    expect(noReason.status).toBeGreaterThanOrEqual(400);
    expectOk(await move('task', taskId, 'clarify', T.accountManager, 'شش ماه اخیر، فقط سه رقیب اصلی'), 'answer');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).state).toBe('ASSIGNED');

    const history = await prisma.stateTransition.findMany({ where: { entityType: 'task', entityId: taskId }, orderBy: { createdAt: 'asc' } });
    expect(history.map((h) => [h.action, h.reason])).toEqual(expect.arrayContaining([
      ['request_clarification', 'بازهٔ زمانی تحلیل رقبا چند ماه است؟'],
      ['clarify', 'شش ماه اخیر، فقط سه رقیب اصلی'],
    ]));
  });

  it('is handed to someone else only with a new person and a reason, and the new person accepts afresh', async () => {
    const nobody = await move('task', taskId, 'reassign', T.accountManager, 'بار کاری زیاد');
    expect(nobody.status).toBe(400);
    const same = await move('task', taskId, 'reassign', T.accountManager, 'بار کاری زیاد', { assigneeId: ids.strategy });
    expect(same.status).toBe(400);
    // A unit member cannot hand work around: reassigning is for whoever may assign tasks.
    const self = await move('task', taskId, 'reassign', T.designer, 'نمی‌رسم', { assigneeId: ids.designer });
    expect(self.status).toBeGreaterThanOrEqual(400);

    expectOk(await move('task', taskId, 'reassign', T.accountManager, 'بار کاری واحد استراتژی زیاد است', { assigneeId: ids.designer }), 'reassign');
    const t = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
    expect(t.state).toBe('REASSIGNED');
    expect(t.assigneeId).toBe(ids.designer);
    expect(t.acceptedAt).toBeNull();
    const running = await prisma.slaClock.findFirst({ where: { entityType: 'task', entityId: taskId, policy: { code: 'SLA_TASK_ACCEPTANCE' }, state: 'RUNNING' } });
    expect(running?.ownerId).toBe(ids.designer);

    expectOk(await move('task', taskId, 'accept', T.designer), 'accept');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).state).toBe('ACCEPTED');
  });
});

describe('People who share a task', () => {
  it('a co-assignee sees the task in their own list, and adding or removing one is audited', async () => {
    const before = await get('/tasks', T.strategy, { mine: 'true', pageSize: '200' });
    expect(before.body.items.some((x: { id: string }) => x.id === taskId)).toBe(false);

    expectOk(await post(`/tasks/${taskId}/members`, T.accountManager, { userId: ids.strategy }), 'add member');
    expect((await post(`/tasks/${taskId}/members`, T.accountManager, { userId: ids.strategy })).status).toBe(400);
    expect((await post(`/tasks/${taskId}/members`, T.accountManager, { userId: ids.designer })).status).toBe(400);
    // Only whoever may assign tasks decides who shares one.
    expect((await post(`/tasks/${taskId}/members`, T.designer, { userId: ids.accountManager })).status).toBe(403);

    const mine = await get('/tasks', T.strategy, { mine: 'true', pageSize: '200' });
    const row = mine.body.items.find((x: { id: string }) => x.id === taskId);
    expect(row?.members.map((m: { user: { id: string } }) => m.user.id)).toEqual([ids.strategy]);
    expect((await get(`/tasks/${taskId}`, T.strategy)).status).toBe(200);
    expect(await prisma.notification.count({ where: { userId: ids.strategy, kind: 'TASK_MEMBER', entityId: taskId } })).toBe(1);

    expectOk(await call('DELETE', `/tasks/${taskId}/members/${ids.strategy}`, { token: T.accountManager }), 'remove member');
    expect(await prisma.taskMember.count({ where: { taskId } })).toBe(0);
    const trail = await prisma.auditEvent.findMany({ where: { entityType: 'task', entityId: taskId, reason: 'co-assignee' } });
    expect(trail).toHaveLength(2);
  });
});

describe('The overdue reminder', () => {
  it('reaches the assignee and every co-assignee once a day, however often the job runs', async () => {
    await prisma.task.update({ where: { id: taskId }, data: { dueDate: new Date(Date.now() - 86_400_000) } });
    await prisma.taskMember.create({ data: { taskId, userId: ids.strategy, addedById: ids.accountManager } });
    const since = startOfDayIn('Asia/Tehran');
    await prisma.notification.deleteMany({ where: { userId: { in: [ids.designer, ids.strategy] }, kind: 'OVERDUE_DIGEST', createdAt: { gte: since } } });

    await sendOverdueDigest();
    const again = await sendOverdueDigest();
    expect(again.skipped).toBeGreaterThanOrEqual(2);
    for (const u of [ids.designer, ids.strategy]) {
      expect(await prisma.notification.count({ where: { userId: u, kind: 'OVERDUE_DIGEST', createdAt: { gte: since } } })).toBe(1);
    }
  });

  it('knows where a day begins in the organisation\'s zone', () => {
    // 2026-12-12 20:45 UTC is already 13 December 00:15 in Tehran (UTC+3:30).
    expect(startOfDayIn('Asia/Tehran', new Date('2026-12-12T20:45:00Z')).toISOString()).toBe('2026-12-12T20:30:00.000Z');
    expect(startOfDayIn('Asia/Tehran', new Date('2026-12-12T20:15:00Z')).toISOString()).toBe('2026-12-11T20:30:00.000Z');
    expect(startOfDayIn('UTC', new Date('2026-12-12T20:15:00Z')).toISOString()).toBe('2026-12-12T00:00:00.000Z');
  });
});
