import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app, closeApp, get, login, patch, post, expectOk, upload, tinyPdf, directLead } from './helpers.js';
import { prisma } from '../src/db.js';
import { runNoteReminders } from '../src/notes/reminders.js';

/**
 * The owner (2026-12-22; ADR-162): a note may be confidential and mention colleagues; it shows when it was
 * registered and when each mentioned person saw it; it may carry a deadline, past which, not done, both sides
 * are warned; and «پیگیری‌ها» lists them.
 */
let T: Record<string, string>;
let U: Record<string, string>;
let target: { recordType: string; recordId: string };

beforeAll(async () => {
  await app();
  T = { sales: await login('sales@hiva.local'), manager: await login('sales.manager@hiva.local'), admin: await login('admin@hiva.local'), account: await login('account@hiva.local') };
  const users = await prisma.user.findMany({ where: { email: { in: ['sales@hiva.local', 'sales.manager@hiva.local', 'admin@hiva.local', 'account@hiva.local'] } }, select: { id: true, email: true } });
  U = Object.fromEntries(users.map((u) => [u.email.split('@')[0]!.replace('.', '_'), u.id]));
  const lead = expectOk(await post('/leads', T.sales, { name: 'سرنخ پیگیری', companyName: 'شرکت پیگیری', ...directLead() }), 'lead');
  target = { recordType: 'lead', recordId: lead.id };
});
afterAll(closeApp);

const notesOf = async (token: string) => expectOk(await get('/notes', token, target), 'notes') as any[];

describe('Mentions and when each was seen (ADR-162)', () => {
  it('names colleagues, tells them, and keeps the moment each first saw the note', async () => {
    const n = expectOk(await post('/notes', T.sales, { ...target, body: 'لطفاً پیش‌فاکتور را ببینید', mentionIds: [U.sales_manager] }), 'note');
    const told = await prisma.notification.findFirst({ where: { userId: U.sales_manager, kind: 'NOTE_MENTION', entityId: target.recordId } });
    expect(told?.title).toContain('نام برد');
    let mine = (await notesOf(T.sales)).find((x) => x.id === n.id);
    expect(mine.mentions).toEqual([expect.objectContaining({ id: U.sales_manager, seenAt: null })]);
    expect(mine.createdAt).toBeTruthy();
    // The writer looking does not count as the mentioned person seeing it.
    await notesOf(T.manager);
    mine = (await notesOf(T.sales)).find((x) => x.id === n.id);
    const seen = mine.mentions[0].seenAt;
    expect(seen).toBeTruthy();
    await notesOf(T.manager);
    expect((await notesOf(T.sales)).find((x) => x.id === n.id).mentions[0].seenAt).toBe(seen); // the first sight stays
  });

  it('refuses a person outside the organisation', async () => {
    expect((await post('/notes', T.sales, { ...target, body: 'x', mentionIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(422);
  });
});

describe('Confidential notes (ADR-162)', () => {
  it('is read by its writer, the chosen readers, the mentioned and the administrator — no one else, nor in the report', async () => {
    const file = expectOk(await upload(T.sales, { name: 'secret.pdf', type: 'application/pdf', content: tinyPdf('s') }, target), 'file');
    const n = expectOk(await post('/notes', T.sales, { ...target, body: 'قیمت محرمانه', confidential: true, readerIds: [U.account], documentIds: [file.id] }), 'secret');
    expect((await notesOf(T.sales)).find((x) => x.id === n.id)).toMatchObject({ confidential: true, readers: [expect.objectContaining({ id: U.account })] });
    expect((await notesOf(T.account)).some((x) => x.id === n.id)).toBe(true);
    expect((await notesOf(T.admin)).some((x) => x.id === n.id)).toBe(true);
    expect((await notesOf(T.manager)).some((x) => x.id === n.id)).toBe(false);
    // Its file became as confidential as it is, read by the same person.
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: file.id }, select: { confidential: true, access: { select: { userId: true } } } });
    expect(doc.confidential).toBe(true);
    expect(doc.access.map((a) => a.userId)).toContain(U.account);
    // The notice of a confidential note does not carry its words.
    const m = expectOk(await post('/notes', T.sales, { ...target, body: 'مبلغ ۵۰۰', confidential: true, mentionIds: [U.sales_manager] }), 'secret mention');
    const told = await prisma.notification.findFirst({ where: { userId: U.sales_manager, kind: 'NOTE_MENTION' }, orderBy: { createdAt: 'desc' } });
    expect(told?.body).not.toContain('۵۰۰');
    expect((await notesOf(T.manager)).some((x) => x.id === m.id)).toBe(true); // mentioned, so a reader
  });
});

describe('Deadline and follow-up (ADR-162)', () => {
  it('past its deadline and not done, the writer and the mentioned are warned once; done, it leaves the open list', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const n = expectOk(await post('/notes', T.sales, { ...target, body: 'تا امروز پاسخ مشتری', mentionIds: [U.account], deadlineAt: past }), 'deadline note');
    expect((await notesOf(T.sales)).find((x) => x.id === n.id)).toMatchObject({ overdue: true, mayChangeDeadline: true });
    const first = await runNoteReminders();
    expect(first.overdue).toBeGreaterThanOrEqual(1);
    const warned = await prisma.notification.findMany({ where: { kind: 'NOTE_OVERDUE', entityId: target.recordId }, select: { userId: true } });
    expect(warned.map((w) => w.userId).sort()).toEqual([U.sales, U.account].sort());
    await runNoteReminders();
    expect(await prisma.notification.count({ where: { kind: 'NOTE_OVERDUE', entityId: target.recordId } })).toBe(2);
    // Only the writer moves the deadline; the mentioned may mark it done.
    expect((await patch(`/notes/${n.id}/follow-up`, T.account, { deadlineAt: new Date(Date.now() + 3600_000).toISOString() })).status).toBe(403);
    expect((await patch(`/notes/${n.id}/follow-up`, T.manager, { done: true })).status).toBe(403);
    expectOk(await patch(`/notes/${n.id}/follow-up`, T.account, { done: true }), 'done');
    expect(await prisma.notification.count({ where: { userId: U.sales, kind: 'NOTE_DONE' } })).toBeGreaterThanOrEqual(1);
    const open = expectOk(await get('/notes/follow-ups', T.sales, { status: 'open' }), 'open') as any[];
    expect(open.some((x) => x.id === n.id)).toBe(false);
    const done = expectOk(await get('/notes/follow-ups', T.account, { status: 'done', scope: 'mentioned' }), 'done list') as any[];
    expect(done.find((x) => x.id === n.id)).toMatchObject({ doneBy: expect.objectContaining({ id: U.account }), record: expect.any(String) });
  });

  it('a moved deadline is warned of afresh; «پیگیری‌ها» filters and exports', async () => {
    const n = expectOk(await post('/notes', T.sales, { ...target, body: 'جلسه با مشتری', deadlineAt: new Date(Date.now() - 1000).toISOString(), mentionIds: [U.account] }), 'n');
    await runNoteReminders();
    expectOk(await patch(`/notes/${n.id}/follow-up`, T.sales, { deadlineAt: new Date(Date.now() - 500).toISOString() }), 'move');
    expect((await prisma.comment.findUniqueOrThrow({ where: { id: n.id } })).overdueNoticeAt).toBeNull();
    const overdue = expectOk(await get('/notes/follow-ups', T.sales, { status: 'overdue', q: 'جلسه با' }), 'overdue') as any[];
    expect(overdue.map((x) => x.id)).toEqual([n.id]);
    const res = await (await app()).inject({ method: 'GET', url: '/api/v1/notes/follow-ups?status=any&format=xlsx', headers: { authorization: `Bearer ${T.sales}` } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    // Another colleague sees nothing of notes they are not on; the administrator may read the organisation's.
    expect((expectOk(await get('/notes/follow-ups', T.manager, { status: 'any', scope: 'mine' }), 'm') as any[]).some((x) => x.id === n.id)).toBe(false);
    expect((expectOk(await get('/notes/follow-ups', T.admin, { status: 'any', scope: 'all' }), 'a') as any[]).some((x) => x.id === n.id)).toBe(true);
  });
});
