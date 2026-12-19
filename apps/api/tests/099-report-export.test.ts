import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import { withSplitPermissions, ROLE_PERMISSIONS } from '@hiva/contracts';
import { app, closeApp, call, login, move, post, upload, tinyPdf, expectOk } from './helpers.js';
import { prisma } from '../src/db.js';
import { forgetGrants, grantsOf } from '../src/auth/grants.js';
import { loadCase } from '../src/reports/case.js';

/**
 * ADR-140: taking a report away is its own permission, granted per role and per person apart from
 * reading, and the complete case report holds the whole history of one project as one snapshot.
 */
let T: Record<string, string>;
let ids: Record<string, string>;
let projectId: string;
let orgId: string;

beforeAll(async () => {
  await app();
  T = { admin: await login('admin@hiva.local'), ceo: await login('ceo@hiva.local'), accountManager: await login('account.manager@hiva.local'), designer: await login('designer@hiva.local') };
  const users = await prisma.user.findMany({ where: { email: { in: ['admin@hiva.local', 'ceo@hiva.local', 'account.manager@hiva.local', 'designer@hiva.local'] } }, select: { id: true, email: true, organizationId: true } });
  const by = (e: string) => users.find((u) => u.email === e)!;
  ids = { admin: by('admin@hiva.local').id, ceo: by('ceo@hiva.local').id, accountManager: by('account.manager@hiva.local').id, designer: by('designer@hiva.local').id };
  orgId = by('ceo@hiva.local').organizationId;
  // The project with the most work on it, owned by the account manager.
  const busiest = await prisma.task.groupBy({ by: ['projectId'], where: { organizationId: orgId }, _count: { _all: true }, orderBy: { _count: { projectId: 'desc' } }, take: 1 });
  projectId = busiest[0]!.projectId;
  await prisma.project.update({ where: { id: projectId }, data: { accountOwnerId: ids.accountManager } });
});
afterAll(closeApp);

describe('Taking reports away is a permission of its own', () => {
  it('every role that reads reports exports them by default, the viewer apart', () => {
    for (const [role, ps] of Object.entries(ROLE_PERMISSIONS)) {
      if (ps.includes('report.read')) expect(ps.includes('report.export'), role).toBe(role !== 'VIEWER');
    }
  });

  it('a role grant saved before the split holds it wherever it held reading; one saved after says what was chosen', () => {
    const arrived = { 'report.export': new Date('2026-12-12T12:00:00Z') };
    expect(withSplitPermissions(['report.read'], new Date('2026-11-01'), arrived)).toContain('report.export');
    expect(withSplitPermissions(['report.read'], new Date('2026-12-13'), arrived)).not.toContain('report.export');
    expect(withSplitPermissions(['task.read'], new Date('2026-11-01'), arrived)).not.toContain('report.export');
    // Not yet arrived on this server: every grant predates it.
    expect(withSplitPermissions(['report.read'], new Date('2027-01-01'), {})).toContain('report.export');
  });

  it('reads the moment of the split from what its migration recorded on this server', async () => {
    const before = await prisma.roleGrant.create({ data: { organizationId: orgId, roleCode: 'UNIT_MEMBER', permissions: ['report.read', 'task.read'], grantedById: ids.admin, createdAt: new Date('2026-01-01') } });
    forgetGrants(orgId);
    expect((await grantsOf(orgId)).map.UNIT_MEMBER).toContain('report.export');
    // The administrator saves the role again without it: withdrawn, and it stays withdrawn.
    await prisma.roleGrant.update({ where: { id: before.id }, data: { supersededAt: new Date() } });
    const after = await prisma.roleGrant.create({ data: { organizationId: orgId, roleCode: 'UNIT_MEMBER', permissions: ['report.read', 'task.read'], grantedById: ids.admin } });
    forgetGrants(orgId);
    expect((await grantsOf(orgId)).map.UNIT_MEMBER).not.toContain('report.export');
    await prisma.roleGrant.deleteMany({ where: { id: { in: [before.id, after.id] } } });
    forgetGrants(orgId);
  });

  it('one person can be refused exports while still reading the same project', async () => {
    expectOk(await call('PUT', `/users/${ids.ceo}/permissions`, { token: T.admin, payload: { grant: [], deny: ['report.export'] } }), 'deny');
    const ceo = await login('ceo@hiva.local');
    expect((await call('GET', `/projects/${projectId}`, { token: ceo })).status).toBe(200);
    expect((await call('GET', `/pdf/case-report/${projectId}`, { token: ceo })).status).toBe(403);
    expect((await call('GET', `/projects/${projectId}/case-report.xlsx`, { token: ceo })).status).toBe(403);
    expect((await call('POST', `/pdf/project/${projectId}/bundle`, { token: ceo, payload: { items: [], fileIds: [] } })).status).toBe(403);
    const kinds = (await call('GET', '/pdf/_kinds', { token: ceo })).body as { kind: string; allowed: boolean }[];
    expect(kinds.find((k) => k.kind === 'case-report')!.allowed).toBe(false);
    expect(kinds.find((k) => k.kind === 'proposal')!.allowed).toBe(true);
    expectOk(await call('PUT', `/users/${ids.ceo}/permissions`, { token: T.admin, payload: { grant: [], deny: [] } }), 'restore');
  });
});

describe('The complete case report', () => {
  it('holds every part of the case, and leaves out what the reader may not see', async () => {
    // A note and two files on the project: one ordinary, one confidential to its uploader.
    const plain = await upload(T.accountManager, { name: 'brief-v1.pdf', type: 'application/pdf', content: tinyPdf('p') }, { projectId });
    const secret = await upload(T.accountManager, { name: 'fees.pdf', type: 'application/pdf', content: tinyPdf('s') }, { projectId, confidential: 'true' });
    expectOk(await post('/notes', T.accountManager, { projectId, body: 'مشتری رنگ دوم را پسندید', documentIds: [plain.body.id] }), 'note');
    // Work moved through the workflow, with a question asked along the way.
    const strategy = await prisma.user.findFirstOrThrow({ where: { email: 'strategy@hiva.local' }, select: { id: true, department: { select: { code: true } } } });
    const task = expectOk(await post('/tasks', T.accountManager, { projectId, title: 'تحلیل رقبا — گزارش پرونده', departmentCode: strategy.department!.code, assigneeId: strategy.id, sourceType: 'TASK', sourceRef: 'ADR-140', estimateHours: 2 }), 'task');
    expectOk(await move('task', task.id, 'request_clarification', await login('strategy@hiva.local'), 'بازهٔ زمانی تحلیل چیست؟'), 'ask');

    const claims = (u: string, perms: string[], roles: string[]) => ({ sub: u, organizationId: orgId, departmentCode: null, roles, permissions: perms } as never);
    const owner = await loadCase(projectId, claims(ids.accountManager, [...ROLE_PERMISSIONS.ACCOUNT_MANAGER], ['ACCOUNT_MANAGER']));
    const keys = owner.sections.map((s) => s.key);
    expect(keys).toEqual(['origin', 'forms', 'transitions', 'tasks', 'assignments', 'schedule', 'notes', 'communications', 'files', 'finance', 'updates', 'log', 'accountability', 'timeline']);
    const part = (r: typeof owner, k: string) => r.sections.find((s) => s.key === k)!;
    const tasks = await prisma.task.findMany({ where: { projectId }, select: { code: true } });
    expect(part(owner, 'tasks').rows.map((r) => r.code).sort()).toEqual(tasks.map((t) => t.code).sort());
    const asked = part(owner, 'transitions').rows.find((r) => r.reason === 'بازهٔ زمانی تحلیل چیست؟');
    expect(asked?.record).toBe(`وظیفه ${task.code}`);
    expect(part(owner, 'assignments').rows.some((r) => r.reason === 'بازهٔ زمانی تحلیل چیست؟')).toBe(true);
    expect(part(owner, 'notes').rows.some((r) => r.body === 'مشتری رنگ دوم را پسندید')).toBe(true);
    expect(part(owner, 'files').rows.map((r) => r.name)).toEqual(expect.arrayContaining(['brief-v1.pdf', 'fees.pdf']));
    // The log speaks people's language: no raw action codes or ids.
    const log = part(owner, 'log').rows;
    expect(log.length).toBeGreaterThan(0);
    expect(log.every((r) => !/^[A-Z_]+$/.test(String(r.what)) && !/[0-9a-f]{8}-[0-9a-f]{4}/.test(String(r.record)))).toBe(true);
    expect(owner.withheld).toEqual([]);

    // Someone who sees the project but holds nothing financial and was not named on the confidential file.
    const designer = await loadCase(projectId, claims(ids.designer, [...ROLE_PERMISSIONS.UNIT_MEMBER, 'project.read'], ['UNIT_MEMBER']));
    expect(designer.sections.map((s) => s.key)).not.toContain('finance');
    expect(part(designer, 'files').rows.map((r) => r.name)).not.toContain('fees.pdf');
    expect(designer.withheld).toEqual(expect.arrayContaining(['finance', 'confidential-files']));
    expect(secret.status).toBe(201);
  });

  it('comes as a PDF and as a workbook with a sheet for each part, and each copy taken is logged', async () => {
    const pdf = await call('GET', `/pdf/case-report/${projectId}`, { token: T.accountManager });
    expect(pdf.status).toBe(200);
    expect(String(pdf.headers['content-type'])).toContain('application/pdf');

    const a = await app();
    const res = await a.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/case-report.xlsx`, headers: { authorization: `Bearer ${T.accountManager}` } });
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
    expect(wb.worksheets.length).toBe(15);
    expect(wb.worksheets[0]!.name).toBe('پرونده');
    expect(wb.getWorksheet(4)!.getRow(1).getCell(1).value).toBeTruthy();

    const logged = await prisma.auditEvent.findMany({ where: { entityType: 'case-report', entityId: projectId, action: 'EXPORT', actorId: ids.accountManager } });
    expect(logged.map((e) => (e.after as { format: string }).format).sort()).toEqual(['pdf', 'xlsx']);
  });

  it('is not given for a project the reader does not see', async () => {
    const other = await prisma.project.findFirstOrThrow({ where: { organizationId: orgId, id: { not: projectId }, accountOwnerId: { not: ids.designer } } });
    const seen = (await call('GET', `/projects/${other.id}`, { token: T.designer })).status;
    const pdf = (await call('GET', `/pdf/case-report/${other.id}`, { token: T.designer })).status;
    const xlsx = (await call('GET', `/projects/${other.id}/case-report.xlsx`, { token: T.designer })).status;
    // Whatever the designer may see of it, the report answers the same way the project does.
    if (seen === 404) expect([pdf, xlsx]).toEqual([404, 404]);
    else expect([pdf, xlsx].every((s) => s === 200 || s === 403)).toBe(true);
  });
});
