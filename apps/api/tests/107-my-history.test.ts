import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { closeApp, expectOk, get, login, move, post } from './helpers.js';
import { prisma } from '../src/db.js';
import { nextCode } from '../src/lib/codes.js';

/**
 * ADR-150 (master brief Phase 8): each person's own record of work — tasks they have, finished and handed on,
 * projects, notes, files, changes and steps — as they may see it today, and a colleague's for those who see
 * that colleague's records.
 */
let am: string;
let designer: string;
let ceo: string;
let designerId: string;
let creativeId: string;
let taskId: string;
const mark = `HIS${Date.now().toString(36)}`;

beforeAll(async () => {
  [am, designer, ceo] = await Promise.all([login('account.manager@hiva.local'), login('designer@hiva.local'), login('ceo@hiva.local')]);
  const a = await prisma.user.findFirstOrThrow({ where: { email: 'account.manager@hiva.local' } });
  designerId = (await prisma.user.findFirstOrThrow({ where: { email: 'designer@hiva.local' } })).id;
  creativeId = (await prisma.user.findFirstOrThrow({ where: { email: 'creative@hiva.local' } })).id;
  const project = await prisma.project.findFirstOrThrow({ where: { accountOwnerId: a.id, deletedAt: null, state: { notIn: ['CLOSED', 'CANCELLED'] } } });
  taskId = (await prisma.task.create({ data: {
    organizationId: a.organizationId, code: await nextCode(prisma, 'task'), projectId: project.id, title: `${mark} پوستر`, departmentCode: 'CR',
    sourceType: 'TASK', sourceRef: mark, createdById: a.id, assigneeId: designerId, state: 'ASSIGNED',
  } })).id;
});
afterAll(async () => { await closeApp(); });

describe('My history (ADR-150)', () => {
  it('lists the tasks one has, with counts, and one’s own notes by the name of their record', async () => {
    const sum = expectOk(await get('/me/history', designer), 'summary');
    expect(sum.self).toBe(true);
    expect(sum.counts.tasksOpen).toBeGreaterThanOrEqual(1);
    // The tab's count is the «همه» list's total.
    const all = expectOk(await get('/me/history/tasks', designer), 'all tasks');
    expect(sum.counts.tasks).toBe(all.total);
    const open = expectOk(await get('/me/history/tasks', designer, { which: 'open' }), 'open tasks');
    expect(open.items.find((t: { id: string }) => t.id === taskId)).toMatchObject({ role: 'ASSIGNEE', hidden: false, title: `${mark} پوستر` });

    expectOk(await post(`/tasks/${taskId}/comments`, designer, { body: `${mark} طرح اول آماده است` }), 'note');
    const notes = expectOk(await get('/me/history/notes', designer), 'notes');
    const note = notes.items.find((n: { body: string | null }) => n.body === `${mark} طرح اول آماده است`);
    expect(note).toMatchObject({ entityType: 'task', entityId: taskId, hidden: false });
    expect(note.name).toContain(`${mark} پوستر`);
  });

  it('keeps a task handed to someone else in the history of the one who had it, by when, as their access allows', async () => {
    expectOk(await move('task', taskId, 'reassign', am, 'بار کاری طراح زیاد است', { assigneeId: creativeId }), 'reassign');
    // The move's audit row says from whom, to whom.
    const row = await prisma.auditEvent.findFirstOrThrow({ where: { entityType: 'task', entityId: taskId, action: 'STATE_TRANSITION' }, orderBy: { createdAt: 'desc' } });
    expect(row.before).toMatchObject({ assigneeId: designerId });
    expect(row.after).toMatchObject({ assigneeId: creativeId });

    const past = expectOk(await get('/me/history/tasks', designer, { which: 'past' }), 'past tasks');
    expect(past.total).toBeGreaterThanOrEqual(1);
    const gone = past.items.find((t: { role: string; handedAt: string | null }) => t.role === 'PAST' && t.handedAt && new Date(t.handedAt) >= new Date(row.createdAt.getTime() - 1000));
    expect(gone).toBeTruthy();
    // The designer may no longer open it: listed, by when, without its title.
    expect(gone).toMatchObject({ hidden: true, title: null, id: null });
    // Their note on it is still counted, without its words.
    const notes = expectOk(await get('/me/history/notes', designer), 'notes');
    expect(notes.items.some((n: { hidden: boolean; body: string | null }) => n.hidden && n.body === null)).toBe(true);
    expect(notes.items.some((n: { body: string | null }) => n.body === `${mark} طرح اول آماده است`)).toBe(false);

    // One who sees every record reads the designer's history in full.
    const seen = expectOk(await get('/me/history/tasks', ceo, { which: 'past', for: designerId }), 'as the chief executive');
    expect(seen.items.find((t: { id: string | null }) => t.id === taskId)).toMatchObject({ role: 'PAST', hidden: false, title: `${mark} پوستر` });
    expect(seen.person.id).toBe(designerId);
  });

  it('shows the steps one took, and refuses someone else’s history to one who does not see their records', async () => {
    const steps = expectOk(await get('/me/history/changes', am, { which: 'steps' }), 'steps');
    expect(steps.items.find((s: { entityId: string | null }) => s.entityId === taskId)).toMatchObject({ action: 'STATE_TRANSITION', from: 'ASSIGNED', to: 'REASSIGNED' });
    expect((await get('/me/history', designer, { for: creativeId })).status).toBe(403);
    expect((await get('/me/history/elsewhere', designer)).status).toBe(400);
  });
});
