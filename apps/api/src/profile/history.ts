import { prisma } from '../db.js';
import { diff, HISTORY_READ_PERMISSION, RECORD_ACTIONS } from '../audit/history.js';
import { mayReadNoteSync } from '../notes/access.js';
import { nameIds } from '../audit/names.js';
import { mayReadFile } from '../documents/records.js';
import { forbidden, notFound } from '../lib/errors.js';
import { isVisibleModel, narrowed, reachOf, type Reach, type ReachActor, type VisibleModel } from '../auth/visibility.js';
import { TASK_DONE_STATES, TASK_DROPPED_STATES } from '../projects/progress.js';

/**
 * ADR-150 (master brief Phase 8) — a person's own record of their work: the tasks they have, finished and
 * handed on, the projects they took part in, their notes, the files they uploaded, and every change and step
 * they made. Nothing here is a copy: it is read off the records and the audit trail, which are never deleted
 * (ADR-100, ADR-132), so a reassignment or a closed project leaves the history where it was.
 *
 * "According to permissions": each item is shown as the reader may see it today (ADR-127). An item on a
 * record now out of the reader's reach is listed as such — when, and what kind — without its words or name.
 * A unit's manager reads their people's history, and those who see everything read anyone's (the same rule
 * as the records themselves); everyone else reads their own.
 */
export const HISTORY_SECTIONS = ['tasks', 'projects', 'notes', 'files', 'changes'] as const;
export type HistorySection = (typeof HISTORY_SECTIONS)[number];
export const PAGE_SIZE = 25;

type Reader = ReachActor & { id: string; organizationId: string; permissions: readonly string[]; roles: readonly string[] };
const CLOSED = [...TASK_DONE_STATES, ...TASK_DROPPED_STATES];

/** Whose history: one's own, or a colleague's for one who sees their records. */
export async function historyOf(reader: Reader, forId?: string) {
  const reach = await reachOf(reader);
  const id = forId || reader.id;
  if (id !== reader.id && !reach.all && !reach.users.includes(id)) {
    throw forbidden('سوابق یک همکار را مدیر واحد او و مدیرانی که همهٔ سوابق را می‌بینند می‌خوانند.');
  }
  const person = await prisma.user.findFirst({ where: { id, organizationId: reader.organizationId }, select: { id: true, fullName: true } });
  if (!person) throw notFound('کاربر');
  return { person, reach };
}

/** Tasks that were once this person's, each with when it left them — from the trail of who had each one. */
async function pastTasks(organizationId: string, personId: string): Promise<Map<string, Date>> {
  const rows = await prisma.auditEvent.groupBy({
    by: ['entityId'], where: { organizationId, entityType: 'task', entityId: { not: null }, before: { path: ['assigneeId'], equals: personId } },
    _max: { createdAt: true },
  });
  return new Map(rows.filter((r) => r.entityId && r._max.createdAt).map((r) => [r.entityId!, r._max.createdAt!]));
}

const theirs = (personId: string) => [{ assigneeId: personId }, { members: { some: { userId: personId } } }];

/** The ids of these records the reader may see today, by the record's own read permission and reach. */
async function visibleOf(reader: Reader, reach: Reach, kind: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const perm = HISTORY_READ_PERMISSION[kind];
  const auditor = reader.permissions.includes('admin.audit');
  if (!perm && !auditor) return new Set();
  if (perm && !reader.permissions.includes(perm) && !auditor) return new Set();
  if (!isVisibleModel(kind)) return new Set(ids);
  const db = prisma as unknown as Record<string, { findMany(a: unknown): Promise<{ id: string }[]> }>;
  const rows = await db[kind]!.findMany({
    where: narrowed(kind as VisibleModel, reach, { id: { in: ids }, organizationId: reader.organizationId }), select: { id: true }, take: ids.length,
  });
  return new Set(rows.map((r) => r.id));
}

/** Rows naming a record by kind and id, each marked whether the reader may see it. */
async function markVisible<T extends { entityType: string; entityId: string | null }>(reader: Reader, reach: Reach, rows: T[]) {
  const byKind = new Map<string, string[]>();
  for (const r of rows) if (r.entityId) byKind.set(r.entityType, [...(byKind.get(r.entityType) ?? []), r.entityId]);
  const seen = new Map<string, Set<string>>();
  for (const [kind, ids] of byKind) seen.set(kind, await visibleOf(reader, reach, kind, [...new Set(ids)]));
  return rows.map((r) => ({ row: r, visible: !!r.entityId && !!seen.get(r.entityType)?.has(r.entityId) }));
}

export async function historySummary(reader: Reader, forId?: string) {
  const { person, reach } = await historyOf(reader, forId);
  const org = reader.organizationId;
  const past = [...(await pastTasks(org, person.id)).keys()];
  const [tasks, tasksOpen, tasksDone, tasksPast, projects, notes, files, changes, steps] = await Promise.all([
    // Every task the list's «همه» holds: theirs now, cancelled ones too, and those that left them.
    prisma.task.count({ where: { organizationId: org, OR: [...theirs(person.id), ...(past.length ? [{ id: { in: past } }] : [])] } }),
    prisma.task.count({ where: narrowed('task', reach, { organizationId: org, OR: theirs(person.id), state: { notIn: CLOSED } }) }),
    prisma.task.count({ where: narrowed('task', reach, { organizationId: org, OR: theirs(person.id), state: { in: [...TASK_DONE_STATES] } }) }),
    // Every task that left them is counted; the list says which of them they may still open.
    prisma.task.count({ where: { organizationId: org, id: { in: past }, NOT: { assigneeId: person.id } } }),
    prisma.project.count({ where: narrowed('project', reach, projectsWhere(org, person.id, past)) }),
    prisma.comment.count({ where: { authorId: person.id, author: { organizationId: org } } }),
    prisma.document.count({ where: { organizationId: org, uploadedById: person.id, deletedAt: null } }),
    prisma.auditEvent.count({ where: { organizationId: org, actorId: person.id, action: { in: [...RECORD_ACTIONS] } } }),
    prisma.auditEvent.count({ where: { organizationId: org, actorId: person.id, action: 'STATE_TRANSITION' } }),
  ]);
  return { person, self: person.id === reader.id, counts: { tasks, tasksOpen, tasksDone, tasksPast, projects, notes, files, changes, steps } };
}

function projectsWhere(org: string, personId: string, past: string[]) {
  return {
    organizationId: org, deletedAt: null,
    OR: [
      { accountOwnerId: personId },
      { raciAssignments: { some: { userId: personId } } },
      { allocations: { some: { userId: personId } } },
      { tasks: { some: { OR: [...theirs(personId), ...(past.length ? [{ id: { in: past } }] : [])] } } },
      { workOrders: { some: { ownerId: personId } } },
    ],
  };
}

export async function historySection(reader: Reader, section: HistorySection, opts: { forId?: string; page?: number; which?: string }) {
  const { person, reach } = await historyOf(reader, opts.forId);
  const org = reader.organizationId;
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const skip = (page - 1) * PAGE_SIZE;
  const P = person.id;

  if (section === 'tasks') {
    const pastAt = await pastTasks(org, P);
    const past = [...pastAt.keys()];
    const which = opts.which ?? 'all';
    // What is theirs now is in their reach by definition (ADR-127); what left them is listed whether or not they
    // may still open it, and opened only if they may.
    const base = which === 'open' ? { OR: theirs(P), state: { notIn: CLOSED } }
      : which === 'done' ? { OR: theirs(P), state: { in: [...TASK_DONE_STATES] } }
        : which === 'past' ? { id: { in: past }, NOT: { assigneeId: P } }
          : { OR: [...theirs(P), ...(past.length ? [{ id: { in: past } }] : [])] };
    const where = { organizationId: org, ...base };
    const [total, rows] = await Promise.all([
      prisma.task.count({ where }),
      prisma.task.findMany({
        where, orderBy: { updatedAt: 'desc' }, skip, take: PAGE_SIZE,
        select: {
          id: true, code: true, title: true, state: true, dueDate: true, closedAt: true, updatedAt: true, assigneeId: true,
          project: { select: { id: true, code: true, name: true } }, assignee: { select: { id: true, fullName: true } },
          members: { where: { userId: P }, select: { userId: true } },
        },
      }),
    ]);
    const visible = await visibleOf(reader, reach, 'task', rows.map((t) => t.id));
    const items = rows.map(({ members, assigneeId, ...t }) => {
      const role = assigneeId === P ? 'ASSIGNEE' : members.length ? 'MEMBER' : 'PAST';
      const handedAt = role === 'PAST' ? pastAt.get(t.id) ?? null : null;
      return visible.has(t.id)
        ? { ...t, role, handedAt, hidden: false }
        : { id: null, code: null, title: null, state: null, dueDate: null, closedAt: null, updatedAt: t.updatedAt, project: null, assignee: null, role, handedAt, hidden: true };
    });
    return { section, person, page, pageSize: PAGE_SIZE, total, items };
  }

  if (section === 'projects') {
    const past = [...(await pastTasks(org, P)).keys()];
    const where = narrowed('project', reach, projectsWhere(org, P, past));
    const [total, rows] = await Promise.all([
      prisma.project.count({ where }),
      prisma.project.findMany({
        where, orderBy: { updatedAt: 'desc' }, skip, take: PAGE_SIZE,
        select: {
          id: true, code: true, name: true, state: true, plannedStart: true, plannedEnd: true, updatedAt: true, accountOwnerId: true,
          company: { select: { legalName: true } },
          _count: { select: { tasks: { where: { OR: theirs(P) } } } },
        },
      }),
    ]);
    const items = rows.map(({ accountOwnerId, _count, ...p }) => ({ ...p, account: accountOwnerId === P, tasks: _count.tasks }));
    return { section, person, page, pageSize: PAGE_SIZE, total, items };
  }

  if (section === 'notes') {
    const where = { authorId: P, author: { organizationId: org } };
    const [total, rows] = await Promise.all([
      prisma.comment.count({ where }),
      prisma.comment.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: PAGE_SIZE, select: { id: true, entityType: true, entityId: true, body: true, createdAt: true, authorId: true, confidential: true, readerRoleCodes: true, people: { select: { userId: true } } } }),
    ]);
    // ADR-162: a confidential note is listed for others as hidden, like one on a record out of reach.
    const marked = (await markVisible(reader, reach, rows)).map((m) => ({ ...m, visible: m.visible && mayReadNoteSync(reader as never, m.row) }));
    const names = await nameIds(org, marked.filter((m) => m.visible).map((m) => m.row.entityId));
    const items = marked.map(({ row, visible }) => visible
      ? { id: row.id, at: row.createdAt, entityType: row.entityType, entityId: row.entityId, name: names[row.entityId] ?? null, body: row.body.slice(0, 500), hidden: false }
      : { id: row.id, at: row.createdAt, entityType: row.entityType, entityId: null, name: null, body: null, hidden: true });
    return { section, person, page, pageSize: PAGE_SIZE, total, items };
  }

  if (section === 'files') {
    const where = { organizationId: org, uploadedById: P, deletedAt: null };
    const [total, rows] = await Promise.all([
      prisma.document.count({ where }),
      prisma.document.findMany({
        where, orderBy: { createdAt: 'desc' }, skip, take: PAGE_SIZE,
        select: {
          id: true, fileName: true, mimeType: true, sizeBytes: true, version: true, createdAt: true, confidential: true, uploadedById: true,
          venueId: true, siteProjectId: true, siteRecordType: true, recordType: true, recordId: true,
          projectId: true, companyId: true, contractId: true, deliverableId: true, proposalId: true,
        },
      }),
    ]);
    const items = [];
    for (const d of rows) {
      const visible = await mayReadFile(reader as never, d);
      const on = d.recordType && d.recordId ? { entityType: d.recordType, entityId: d.recordId }
        : d.projectId ? { entityType: 'project', entityId: d.projectId }
          : d.companyId ? { entityType: 'company', entityId: d.companyId }
            : d.contractId ? { entityType: 'contract', entityId: d.contractId }
              : d.proposalId ? { entityType: 'proposal', entityId: d.proposalId } : null;
      items.push(visible
        ? { id: d.id, at: d.createdAt, fileName: d.fileName, mimeType: d.mimeType, sizeBytes: d.sizeBytes, version: d.version, confidential: d.confidential, on, hidden: false }
        : { id: d.id, at: d.createdAt, fileName: null, mimeType: null, sizeBytes: null, version: null, confidential: d.confidential, on: null, hidden: true });
    }
    const names = await nameIds(org, items.flatMap((i) => (i.on ? [i.on.entityId] : [])));
    return { section, person, page, pageSize: PAGE_SIZE, total, items: items.map((i) => ({ ...i, onName: i.on ? names[i.on.entityId] ?? null : null })) };
  }

  // Changes and steps: what they did to records, from the audit trail, newest first.
  const steps = opts.which === 'steps';
  const where = { organizationId: org, actorId: P, action: steps ? 'STATE_TRANSITION' : { in: [...RECORD_ACTIONS] } };
  const [total, rows] = await Promise.all([
    prisma.auditEvent.count({ where }),
    prisma.auditEvent.findMany({
      where, orderBy: { createdAt: 'desc' }, skip, take: PAGE_SIZE,
      select: { id: true, action: true, entityType: true, entityId: true, before: true, after: true, reason: true, createdAt: true },
    }),
  ]);
  const marked = await markVisible(reader, reach, rows);
  const names = await nameIds(org, marked.filter((m) => m.visible).map((m) => m.row.entityId!));
  const state = (v: unknown) => (v && typeof v === 'object' && 'state' in v ? String((v as { state: unknown }).state) : null);
  const items = marked.map(({ row, visible }) => {
    if (!visible) return { id: row.id, at: row.createdAt, action: row.action, entityType: row.entityType, entityId: null, name: null, fields: [], from: null, to: null, reason: null, hidden: true };
    // Which fields it touched, by name only: the values are on the record's own history, under its own rules (ADR-142).
    const fields = row.action === 'UPDATE' ? diff(row.before, row.after).map((c) => c.field).filter((f) => f !== 'updatedAt').slice(0, 12) : [];
    return {
      id: row.id, at: row.createdAt, action: row.action, entityType: row.entityType, entityId: row.entityId,
      name: row.entityId ? names[row.entityId] ?? null : null, fields,
      from: row.action === 'STATE_TRANSITION' ? state(row.before) : null, to: row.action === 'STATE_TRANSITION' ? state(row.after) : null,
      reason: row.reason, hidden: false,
    };
  });
  return { section, person, page, pageSize: PAGE_SIZE, total, items };
}
