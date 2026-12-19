import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { closeApp, expectOk, get, login, move, post } from './helpers.js';
import { prisma } from '../src/db.js';
import { nextCode } from '../src/lib/codes.js';

/**
 * ADR-149 (master brief Phase 9): the account team watches its projects' work, asks the person on a task for
 * news, and hears when it is answered or the task moves.
 */
let am: string;
let designer: string;
let amId: string;
let designerId: string;
let projectId: string;
let d0: { organizationId: string };
let taskId: string;
const started = new Date();
const mark = `MON${Date.now().toString(36)}`;
const told = (userId: string, kind: string) =>
  prisma.notification.findMany({ where: { userId, kind, createdAt: { gte: started }, entityId: taskId }, select: { title: true, body: true } });

beforeAll(async () => {
  am = await login('account.manager@hiva.local');
  designer = await login('designer@hiva.local');
  const a = await prisma.user.findFirstOrThrow({ where: { email: 'account.manager@hiva.local' } });
  const d = await prisma.user.findFirstOrThrow({ where: { email: 'designer@hiva.local' } });
  amId = a.id; designerId = d.id; d0 = a;
  const project = await prisma.project.findFirstOrThrow({ where: { accountOwnerId: amId, deletedAt: null, state: { notIn: ['CLOSED', 'CANCELLED'] } } });
  projectId = project.id;
  const task = await prisma.task.create({ data: {
    organizationId: a.organizationId, code: await nextCode(prisma, 'task'), projectId, title: `${mark} طرح بیلبورد`, departmentCode: 'CR',
    sourceType: 'TASK', sourceRef: mark, createdById: amId, assigneeId: designerId, state: 'ASSIGNED', dueDate: new Date(Date.now() - 2 * 86_400_000),
  } });
  taskId = task.id;
});
afterAll(async () => { await closeApp(); });

describe('Account monitoring (ADR-149)', () => {
  it('shows the account manager each project, its open tasks, who has them and what is late', async () => {
    const m = expectOk(await get('/account-monitor', am), 'monitor');
    const row = m.tasks.find((t: { id: string }) => t.id === taskId);
    expect(row).toMatchObject({ overdue: true, assignee: { id: designerId }, project: { id: projectId }, request: null });
    expect(m.projects.find((p: { id: string }) => p.id === projectId).overdue).toBeGreaterThanOrEqual(1);
    expect(m.people.find((p: { id: string }) => p.id === designerId).overdue).toBeGreaterThanOrEqual(1);
    expect(m.totals.overdue).toBeGreaterThanOrEqual(1);
    // One person's work alone.
    const theirs = expectOk(await get('/account-monitor', am, { userId: designerId }), 'one person');
    expect(theirs.tasks.every((t: { assignee: { id: string } | null }) => t.assignee?.id === designerId)).toBe(true);
    // A project's progress is the project's, whoever the page is narrowed to (ADR-144).
    const whole = await prisma.task.count({ where: { projectId, state: { not: 'CANCELLED' } } });
    expect(theirs.projects.find((p: { id: string }) => p.id === projectId).progress.total).toBe(whole);
    // Every open task is counted, not a first batch of them.
    const openCount = await prisma.task.count({ where: {
      organizationId: d0.organizationId, state: { notIn: ['APPROVED', 'CLOSED', 'CANCELLED'] },
      project: { deletedAt: null, state: { notIn: ['CLOSED', 'CANCELLED'] }, accountOwnerId: amId },
    } });
    expect(m.totals.open).toBeGreaterThanOrEqual(openCount);
    expect(m.limited).toBe(false);
    // Whoever does not hand out work does not get the page.
    expect((await get('/account-monitor', designer)).status).toBe(403);
  });

  it('asks the person on the task for news, once, and they are told at once', async () => {
    const r = expectOk(await post(`/tasks/${taskId}/request-update`, am, { message: 'طرح اول تا فردا آماده می‌شود؟' }), 'request');
    expect(r.assigneeId).toBe(designerId);
    expect((await told(designerId, 'TASK_UPDATE_REQUESTED')).length).toBe(1);
    // The asker's words are a note on the task.
    expect(await prisma.comment.count({ where: { taskId, body: 'طرح اول تا فردا آماده می‌شود؟' } })).toBe(1);
    const again = await post(`/tasks/${taskId}/request-update`, am, {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('UPDATE_ALREADY_REQUESTED');
    const m = expectOk(await get('/account-monitor', am), 'monitor');
    expect(m.tasks.find((t: { id: string }) => t.id === taskId).request).toMatchObject({ message: 'طرح اول تا فردا آماده می‌شود؟' });
    // Only those who hand out work may ask.
    expect((await post(`/tasks/${taskId}/request-update`, designer, {})).status).toBe(403);
  });

  it('is answered when the person writes on the task, and the asker hears of it', async () => {
    expectOk(await post(`/tasks/${taskId}/comments`, designer, { body: 'بله، فردا ظهر.' }), 'note');
    await expect.poll(async () => (await told(amId, 'TASK_UPDATE_ANSWERED')).length).toBe(1);
    const m = expectOk(await get('/account-monitor', am), 'monitor');
    expect(m.tasks.find((t: { id: string }) => t.id === taskId).request).toBeNull();
  });

  it('is answered by a move too; the account manager hears of a stop, not of every step', async () => {
    expectOk(await post(`/tasks/${taskId}/request-update`, am, {}), 'ask again');
    expectOk(await move('task', taskId, 'accept', designer), 'accept');
    await expect.poll(async () => (await told(amId, 'TASK_UPDATE_ANSWERED')).length).toBe(2);
    // That it was taken on is told (ADR-153); the moves after it are not, until the work stops.
    expect((await told(amId, 'TASK_STATE_CHANGED')).length).toBe(1);
    expectOk(await move('task', taskId, 'block', designer, 'منتظر فایل لوگو از مشتری'), 'block');
    await expect.poll(async () => (await told(amId, 'TASK_STATE_CHANGED')).length).toBe(2);
    expect((await told(amId, 'TASK_STATE_CHANGED')).some((n) => n.title.includes('مسدود'))).toBe(true);
  });
});
