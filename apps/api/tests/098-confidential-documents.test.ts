import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app, closeApp, call, login, upload, tinyPdf } from './helpers.js';
import { prisma } from '../src/db.js';
import { mayReadConfidential } from '../src/documents/records.js';

/**
 * ADR-139: a confidential file is read only by its uploader, the people they name and the system
 * administrator — whatever the project it sits on lets others see. Every read of its bytes is audited.
 */
let T: Record<string, string>;
let ids: Record<string, string>;
let projectId: string;

beforeAll(async () => {
  await app();
  T = {
    ceo: await login('ceo@hiva.local'),
    admin: await login('admin@hiva.local'),
    accountManager: await login('account.manager@hiva.local'),
  };
  const users = await prisma.user.findMany({ where: { email: { in: ['ceo@hiva.local', 'admin@hiva.local', 'account.manager@hiva.local'] } }, select: { id: true, email: true, organizationId: true } });
  const by = (e: string) => users.find((u) => u.email === e)!;
  ids = { ceo: by('ceo@hiva.local').id, admin: by('admin@hiva.local').id, accountManager: by('account.manager@hiva.local').id };
  const project = await prisma.project.findFirstOrThrow({ where: { organizationId: by('ceo@hiva.local').organizationId } });
  await prisma.project.update({ where: { id: project.id }, data: { accountOwnerId: ids.accountManager } });
  projectId = project.id;
});
afterAll(closeApp);

const listed = async (token: string) => ((await call('GET', '/documents', { token, query: { projectId } })).body as { id: string }[]).map((d) => d.id);

describe('Confidential files', () => {
  it('are hidden from everyone who can see the project but was not named, and their reads are audited', async () => {
    // The CEO sees the project and its ordinary files.
    const open = await upload(T.accountManager, { name: 'open.pdf', type: 'application/pdf', content: tinyPdf('open') }, { projectId });
    expect(open.status).toBe(201);
    expect(await listed(T.ceo)).toContain(open.body.id);

    const secret = await upload(T.accountManager, { name: 'salaries.pdf', type: 'application/pdf', content: tinyPdf('secret') }, { projectId, confidential: 'true' });
    expect(secret.status).toBe(201);
    expect(secret.body.confidential).toBe(true);
    const id = secret.body.id as string;

    // Not listed, not downloadable, not previewable, and its access list is not theirs to see.
    expect(await listed(T.ceo)).not.toContain(id);
    expect((await call('GET', `/documents/${id}/download`, { token: T.ceo })).status).toBe(404);
    expect((await call('GET', `/documents/${id}/preview`, { token: T.ceo })).status).toBe(404);
    expect((await call('GET', `/documents/${id}/access`, { token: T.ceo })).status).toBe(404);
    // The uploader and the system administrator read it.
    expect(await listed(T.accountManager)).toContain(id);
    expect((await call('GET', `/documents/${id}/download`, { token: T.admin })).status).toBe(200);

    // The uploader names the CEO: now the CEO reads it, and that read is in the log.
    const granted = await call('PUT', `/documents/${id}/access`, { token: T.accountManager, payload: { confidential: true, userIds: [ids.ceo] } });
    expect(granted.status).toBe(200);
    expect(granted.body.readers.map((r: { id: string }) => r.id)).toEqual([ids.ceo]);
    expect(await listed(T.ceo)).toContain(id);
    expect((await call('GET', `/documents/${id}/download`, { token: T.ceo })).status).toBe(200);
    const reads = await prisma.auditEvent.count({ where: { entityType: 'document', entityId: id, action: 'FILE_DOWNLOAD', actorId: ids.ceo } });
    expect(reads).toBe(1);
    // A reader may not change who reads it.
    expect((await call('PUT', `/documents/${id}/access`, { token: T.ceo, payload: { confidential: false, userIds: [] } })).status).toBe(404);

    // Taken back: the CEO is out again, and both changes are audited with the list before and after.
    expect((await call('PUT', `/documents/${id}/access`, { token: T.accountManager, payload: { confidential: true, userIds: [] } })).status).toBe(200);
    expect((await call('GET', `/documents/${id}/download`, { token: T.ceo })).status).toBe(404);
    const changes = await prisma.auditEvent.findMany({ where: { entityType: 'document', entityId: id, action: 'UPDATE', reason: 'confidential access' }, orderBy: { createdAt: 'asc' } });
    expect(changes).toHaveLength(2);
    expect((changes[0]!.after as { readers: string[] }).readers).toEqual([ids.ceo]);
    expect((changes[1]!.before as { readers: string[] }).readers).toEqual([ids.ceo]);
  });

  it('a new version keeps its readers, and a confidential file never reaches the client portal', async () => {
    const first = await upload(T.accountManager, { name: 'deal.pdf', type: 'application/pdf', content: tinyPdf('v1') }, { projectId, confidential: 'true', accessUserIds: ids.ceo });
    expect(first.status).toBe(201);
    const second = await upload(T.accountManager, { name: 'deal.pdf', type: 'application/pdf', content: tinyPdf('v2') }, { replacesId: first.body.id });
    expect(second.status).toBe(201);
    expect(second.body.confidential).toBe(true);
    expect((await call('GET', `/documents/${second.body.id}/download`, { token: T.ceo })).status).toBe(200);

    const shown = await call('PATCH', `/documents/${second.body.id}/client-visibility`, { token: T.accountManager, payload: { clientVisible: true } });
    expect(shown.status).toBe(422);
    expect(shown.body.error.code).toBe('DOCUMENT_CONFIDENTIAL');
  });

  it('one note may carry an ordinary file and a confidential one; each reader sees what is theirs', async () => {
    const plain = await upload(T.accountManager, { name: 'brief.pdf', type: 'application/pdf', content: tinyPdf('b') }, { projectId });
    const secret = await upload(T.accountManager, { name: 'fee.pdf', type: 'application/pdf', content: tinyPdf('f') }, { projectId, confidential: 'true' });
    expect([plain.status, secret.status]).toEqual([201, 201]);
    const note = await call('POST', '/notes', { token: T.accountManager, payload: { projectId, body: 'دو فایل، یکی محرمانه', documentIds: [plain.body.id, secret.body.id] } });
    expect(note.status).toBe(201);
    const filesOn = async (token: string) => {
      const notes = (await call('GET', '/notes', { token, query: { projectId } })).body as { id: string; documents: { id: string }[] }[];
      return notes.find((n) => n.id === note.body.id)!.documents.map((d) => d.id);
    };
    expect(await filesOn(T.accountManager)).toEqual([plain.body.id, secret.body.id]);
    expect(await filesOn(T.ceo)).toEqual([plain.body.id]);
    expect(await filesOn(T.admin)).toEqual([plain.body.id, secret.body.id]);
  });

  it('refuses a reader list on an ordinary file, and an unknown reader', async () => {
    const plain = await upload(T.accountManager, { name: 'x.pdf', type: 'application/pdf', content: tinyPdf('x') }, { projectId, accessUserIds: ids.ceo });
    expect(plain.status).toBe(400);
    expect(plain.body.error.code).toBe('ACCESS_NEEDS_CONFIDENTIAL');
    const unknown = await upload(T.accountManager, { name: 'y.pdf', type: 'application/pdf', content: tinyPdf('y') }, { projectId, confidential: 'true', accessUserIds: '00000000-0000-4000-8000-0000000000ff' });
    expect(unknown.status).toBe(422);
  });

  it('ADR-141: may be read by the holders of a role the uploader names, in their own right only', async () => {
    const deputy = await login('deputy@hiva.local');
    // Named at upload: the managing director's role. The CEO reads it; the deputy, who sees the project, does not.
    const memo = await upload(T.accountManager, { name: 'board-memo.pdf', type: 'application/pdf', content: tinyPdf('memo') }, { projectId, confidential: 'true', accessRoleCodes: 'CEO' });
    expect(memo.status).toBe(201);
    const id = memo.body.id as string;
    expect(await listed(T.ceo)).toContain(id);
    expect((await call('GET', `/documents/${id}/download`, { token: T.ceo })).status).toBe(200);
    expect(await listed(deputy)).not.toContain(id);
    expect((await call('GET', `/documents/${id}/download`, { token: deputy })).status).toBe(404);

    const view = await call('GET', `/documents/${id}/access`, { token: T.accountManager });
    expect(view.body.roles.map((r: { code: string }) => r.code)).toEqual(['CEO']);
    expect(view.body.roles[0].nameFa).toBeTruthy();

    // The uploader adds the deputy's role: now the deputy reads it. The change is audited, roles before and after.
    const both = await call('PUT', `/documents/${id}/access`, { token: T.accountManager, payload: { confidential: true, userIds: [], roleCodes: ['CEO', 'DEPUTY'] } });
    expect(both.status).toBe(200);
    expect((await call('GET', `/documents/${id}/download`, { token: deputy })).status).toBe(200);
    const change = await prisma.auditEvent.findFirstOrThrow({ where: { entityType: 'document', entityId: id, reason: 'confidential access' }, orderBy: { createdAt: 'desc' } });
    expect((change.before as { roles: string[] }).roles).toEqual(['CEO']);
    expect((change.after as { roles: string[] }).roles).toEqual(['CEO', 'DEPUTY']);

    // A new version keeps its roles.
    const v2 = await upload(T.accountManager, { name: 'board-memo.pdf', type: 'application/pdf', content: tinyPdf('memo v2') }, { replacesId: id });
    expect(v2.status).toBe(201);
    expect((await call('GET', `/documents/${v2.body.id}/download`, { token: deputy })).status).toBe(200);

    // A role delegated to someone does not open it.
    const org = (await prisma.user.findFirstOrThrow({ where: { id: ids.accountManager }, select: { organizationId: true } })).organizationId;
    const doc = { id, confidential: true, uploadedById: ids.accountManager };
    const designer = await prisma.user.findFirstOrThrow({ where: { email: 'designer@hiva.local' }, select: { id: true } });
    const asDelegate = { id: designer.id, organizationId: org, roles: ['UNIT_MEMBER', 'DEPUTY'], delegatedRoles: { DEPUTY: ids.ceo }, permissions: [], delegated: {} };
    expect(await mayReadConfidential(asDelegate as never, doc)).toBe(false);
    expect(await mayReadConfidential({ ...asDelegate, delegatedRoles: {} } as never, doc)).toBe(true);

    // An unknown role, or roles on a file that is not confidential, are refused.
    expect((await call('PUT', `/documents/${id}/access`, { token: T.accountManager, payload: { confidential: true, roleCodes: ['NO_SUCH_ROLE'] } })).status).toBe(422);
    const plain = await upload(T.accountManager, { name: 'x.pdf', type: 'application/pdf', content: tinyPdf('x') }, { projectId, accessRoleCodes: 'CEO' });
    expect(plain.status).toBe(400);
    expect(plain.body.error.code).toBe('ACCESS_NEEDS_CONFIDENTIAL');
  });
});
