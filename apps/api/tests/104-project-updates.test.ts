import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { closeApp, expectOk, get, login } from './helpers.js';
import { prisma } from '../src/db.js';
import { nextCode } from '../src/lib/codes.js';

/**
 * ADR-147 (master brief Phase 15): the latest updates in the reader's projects, read off the audit trail.
 */
let pmo: string;
let designer: string;
let org: string;
let financeId: string;
let designerId: string;
let shown: string;   // a project the designer works on
let hidden: string;  // one they do not
let taskId: string;
let secretDoc: string;
const mark = `UPD${Date.now().toString(36)}`;

const event = (data: Record<string, unknown>) => prisma.auditEvent.create({ data: { organizationId: org, actorId: financeId, ...data } as never });

beforeAll(async () => {
  pmo = await login('pmo@hiva.local');
  designer = await login('designer@hiva.local');
  const fin = await prisma.user.findFirstOrThrow({ where: { email: 'finance@hiva.local' } });
  const des = await prisma.user.findFirstOrThrow({ where: { email: 'designer@hiva.local' } });
  org = fin.organizationId; financeId = fin.id; designerId = des.id;
  const projects = await prisma.project.findMany({ where: { organizationId: org, deletedAt: null }, select: { id: true }, take: 50, orderBy: { createdAt: 'asc' } });
  shown = projects[0]!.id;
  // The designer holds a task in the first project, so they see it; the last one they are kept out of.
  const task = await prisma.task.create({ data: {
    organizationId: org, code: await nextCode(prisma, 'task'), projectId: shown, title: `${mark} پوستر`, departmentCode: 'CR',
    sourceType: 'TASK', sourceRef: mark, createdById: financeId, assigneeId: designerId, state: 'ASSIGNED',
  } });
  taskId = task.id;
  const seen = new Set(expectOk(await get('/projects', designer, { pageSize: '200' }), 'designer projects').items.map((p: { id: string }) => p.id));
  expect(seen.has(shown)).toBe(true);
  hidden = projects.find((p) => !seen.has(p.id))!.id;

  const doc = await prisma.document.create({ data: {
    organizationId: org, fileName: `${mark}-salary.pdf`, storedName: `${mark}-secret`, mimeType: 'application/pdf', sizeBytes: 10,
    uploadedById: financeId, projectId: shown, confidential: true,
  } });
  secretDoc = doc.id;
  await event({ action: 'UPDATE', entityType: 'project', entityId: shown, before: { plannedEnd: '2026-12-20T00:00:00.000Z' }, after: { plannedEnd: '2026-12-30T00:00:00.000Z' } });
  await event({ action: 'STATE_TRANSITION', entityType: 'task', entityId: taskId, before: { state: 'CREATED' }, after: { state: 'ASSIGNED' } });
  await event({ action: 'UPDATE', entityType: 'project', entityId: hidden, before: { name: 'الف' }, after: { name: 'ب' } });
  await event({ action: 'FILE_UPLOAD', entityType: 'document', entityId: secretDoc, after: { fileName: doc.fileName } });
  await event({ action: 'FILE_DOWNLOAD', entityType: 'document', entityId: secretDoc });
});
afterAll(async () => {
  await closeApp();
});

describe('Latest project updates (ADR-147)', () => {
  it('tells of deadlines changed and tasks assigned, in the reader\'s own projects only', async () => {
    const out = expectOk(await get('/project-updates', designer, { days: '1' }), 'designer updates');
    const mine = out.items.filter((i: { projectId: string }) => i.projectId === shown);
    const deadline = mine.find((i: { kind: string }) => i.kind === 'DEADLINE');
    expect(deadline).toMatchObject({ entityType: 'project', fields: ['plannedEnd'], from: '2026-12-20T00:00:00.000Z', to: '2026-12-30T00:00:00.000Z', actor: 'لیلا موسوی' });
    const assigned = mine.find((i: { kind: string; entityId: string }) => i.kind === 'TASK_ASSIGNED' && i.entityId === taskId);
    expect(assigned.entity).toContain(`${mark} پوستر`);
    expect(assigned.assignee).toBe('بهراد مهرنیا');
    // A project they are kept out of, and a confidential file they may not read, are not told of.
    expect(out.items.some((i: { projectId: string }) => i.projectId === hidden)).toBe(false);
    expect(out.items.some((i: { entityId: string }) => i.entityId === secretDoc)).toBe(false);
    // Reads are not changes.
    expect(out.items.some((i: { action: string }) => i.action === 'FILE_DOWNLOAD')).toBe(false);
  });

  it('shows full access everything, a kind at a time when asked', async () => {
    const all = expectOk(await get('/project-updates', pmo, { days: '1' }), 'pmo');
    expect(all.items.some((i: { projectId: string }) => i.projectId === hidden)).toBe(true);
    const files = expectOk(await get('/project-updates', pmo, { days: '1', kind: 'DOCUMENT' }), 'files');
    expect(files.items.every((i: { kind: string }) => i.kind === 'DOCUMENT')).toBe(true);
    expect((await get('/project-updates', pmo, { kind: 'NOPE' })).status).toBe(400);
  });
});
