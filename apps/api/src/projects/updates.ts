import { prisma } from '../db.js';
import { narrowed, reachOf, type ReachActor } from '../auth/visibility.js';
import { nameIds } from '../audit/names.js';
import { mayReadConfidential } from '../documents/records.js';

/**
 * ADR-147 (master brief Phase 15) — what has happened in the reader's projects, read off the audit trail:
 *   new projects; changes to a project; workflow moves of the project and of its work orders, tasks, deliverables,
 *   revisions and change requests; tasks newly assigned; files added and new versions; comments; changed
 *   deadlines; and other changes to the project's records.
 * Only projects the reader may see (ADR-127) are included. A confidential file is included only for those who may
 * read it (ADR-139/141). Reads (downloads, views, exports) are not changes, so they are left out, and so is what
 * the reader did themselves, unless they ask for it.
 */
export const UPDATE_KINDS = ['NEW_PROJECT', 'PROJECT_UPDATED', 'WORKFLOW', 'TASK_ASSIGNED', 'DOCUMENT', 'VERSION', 'COMMENT', 'DEADLINE', 'OTHER'] as const;
export type UpdateKind = (typeof UPDATE_KINDS)[number];

export interface ProjectUpdate {
  id: string;
  at: Date;
  kind: UpdateKind;
  projectId: string;
  project: string;
  entityType: string;
  entityId: string;
  /** The record as people name it: «TSK-000012 — طراحی پوستر». */
  entity?: string;
  action: string;
  actor?: string;
  /** Workflow moves: the states; deadlines: the dates. */
  from?: unknown;
  to?: unknown;
  /** For an edit: the fields it changed. */
  fields?: string[];
  fileName?: string;
  version?: number;
  /** For a task assigned: whom it is with now. */
  assignee?: string;
}

type Reader = ReachActor & { id: string; organizationId: string; permissions: readonly string[] };

const TYPES = ['project', 'task', 'workOrder', 'deliverable', 'revision', 'changeRequest', 'document', 'comment', 'meeting', 'qcReview'];
const READS = ['EXPORT', 'FILE_DOWNLOAD', 'FILE_VIEW', 'TRANSITION_BLOCKED', 'PERMISSION_DENIED', 'CHAT_OVERSIGHT_VIEW'];
const DEADLINES = ['dueDate', 'plannedEnd', 'plannedStart', 'deadline', 'dueAt', 'neededBy'];
const NOT_CHANGES = new Set(['updatedAt', 'createdAt', 'id', 'organizationId', 'rules', 'authVersion']);

const changedFields = (before: unknown, after: unknown): string[] => {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  return Object.keys(a).filter((k) => !NOT_CHANGES.has(k) && k in b && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
};

export async function projectUpdates(reader: Reader, opts: {
  since: Date; until?: Date; kinds?: readonly UpdateKind[]; projectId?: string; includeOwn?: boolean; limit?: number;
}): Promise<{ items: ProjectUpdate[]; counts: Record<UpdateKind, number>; total: number }> {
  const org = reader.organizationId;
  const reach = await reachOf(reader);
  const projects = new Map((await prisma.project.findMany({
    where: narrowed('project', reach, { organizationId: org, deletedAt: null, ...(opts.projectId ? { id: opts.projectId } : {}) }),
    select: { id: true, code: true, name: true }, take: 5000,
  })).map((p) => [p.id, `${p.code} — ${p.name}`]));
  const counts = Object.fromEntries(UPDATE_KINDS.map((k) => [k, 0])) as Record<UpdateKind, number>;
  if (!projects.size) return { items: [], counts, total: 0 };

  const events = await prisma.auditEvent.findMany({
    where: {
      organizationId: org, entityType: { in: TYPES }, action: { notIn: READS }, entityId: { not: null },
      createdAt: { gte: opts.since, ...(opts.until ? { lte: opts.until } : {}) },
      ...(opts.includeOwn ? {} : { OR: [{ actorId: null }, { actorId: { not: reader.id } }] }),
    },
    orderBy: { createdAt: 'desc' }, take: 3000,
    select: { id: true, action: true, entityType: true, entityId: true, actorId: true, before: true, after: true, createdAt: true },
  });

  // Which project each record is in.
  const idsOf = (t: string) => [...new Set(events.filter((e) => e.entityType === t).map((e) => e.entityId!))];
  const projectOf = new Map<string, string>();
  const put = (rows: { id: string; projectId: string | null }[]) => { for (const r of rows) if (r.projectId) projectOf.set(r.id, r.projectId); };
  for (const id of idsOf('project')) projectOf.set(id, id);
  const inOrg = { organizationId: org };
  const [tasks, workOrders, deliverables, changeRequests, meetings, revisions, reviews, documents, comments] = await Promise.all([
    prisma.task.findMany({ where: { id: { in: idsOf('task') }, ...inOrg }, select: { id: true, projectId: true, assigneeId: true }, take: 3000 }),
    prisma.workOrder.findMany({ where: { id: { in: idsOf('workOrder') }, ...inOrg }, select: { id: true, projectId: true }, take: 3000 }),
    prisma.deliverable.findMany({ where: { id: { in: idsOf('deliverable') }, ...inOrg }, select: { id: true, projectId: true }, take: 3000 }),
    prisma.changeRequest.findMany({ where: { id: { in: idsOf('changeRequest') }, ...inOrg }, select: { id: true, projectId: true }, take: 3000 }),
    prisma.meeting.findMany({ where: { id: { in: idsOf('meeting') }, ...inOrg }, select: { id: true, projectId: true }, take: 3000 }),
    prisma.revision.findMany({ where: { id: { in: idsOf('revision') }, ...inOrg }, select: { id: true, deliverable: { select: { projectId: true } } }, take: 3000 }),
    prisma.qcReview.findMany({ where: { id: { in: idsOf('qcReview') }, ...inOrg }, select: { id: true, deliverable: { select: { projectId: true } } }, take: 3000 }),
    prisma.document.findMany({
      where: { id: { in: idsOf('document') }, ...inOrg },
      select: { id: true, projectId: true, deliverable: { select: { projectId: true } }, confidential: true, uploadedById: true, fileName: true, version: true }, take: 3000,
    }),
    prisma.comment.findMany({ where: { id: { in: idsOf('comment') }, project: { is: inOrg } }, select: { id: true, projectId: true }, take: 3000 }),
  ]);
  put(tasks); put(workOrders); put(deliverables); put(changeRequests); put(meetings); put(comments);
  for (const r of [...revisions, ...reviews]) if (r.deliverable?.projectId) projectOf.set(r.id, r.deliverable.projectId);
  const docs = new Map<string, (typeof documents)[number]>();
  for (const d of documents) {
    const pid = d.projectId ?? d.deliverable?.projectId;
    if (!pid || (d.confidential && !(await mayReadConfidential(reader as never, d)))) continue;
    projectOf.set(d.id, pid); docs.set(d.id, d);
  }
  const assigneeOf = new Map(tasks.map((t) => [t.id, t.assigneeId]));

  const all: ProjectUpdate[] = [];
  for (const e of events) {
    const projectId = projectOf.get(e.entityId!);
    if (!projectId || !projects.has(projectId)) continue;
    const before = (e.before ?? {}) as Record<string, unknown>;
    const after = (e.after ?? {}) as Record<string, unknown>;
    const base = { id: e.id, at: e.createdAt, projectId, project: projects.get(projectId)!, entityType: e.entityType, entityId: e.entityId!, action: e.action, actorId: e.actorId };
    let item: (Omit<ProjectUpdate, 'kind'> & { kind: UpdateKind; actorId: string | null }) | null = null;
    if (e.action === 'STATE_TRANSITION') {
      if (after.opening) continue; // the record's creation, told by its own CREATE
      item = { ...base, kind: e.entityType === 'task' && after.state === 'ASSIGNED' ? 'TASK_ASSIGNED' : 'WORKFLOW', from: before.state, to: after.state };
    } else if (e.entityType === 'project' && e.action === 'CREATE') {
      item = { ...base, kind: 'NEW_PROJECT' };
    } else if (e.entityType === 'document') {
      const d = docs.get(e.entityId!);
      if (!d) continue;
      item = { ...base, kind: d.version > 1 ? 'VERSION' : 'DOCUMENT', fileName: d.fileName, version: d.version };
    } else if (e.entityType === 'revision' && e.action === 'CREATE') {
      item = { ...base, kind: 'VERSION' };
    } else if (e.entityType === 'comment') {
      if (e.action !== 'CREATE') continue;
      item = { ...base, kind: 'COMMENT' };
    } else if (e.action === 'UPDATE') {
      const fields = changedFields(before, after);
      if (!fields.length) continue;
      const deadline = fields.find((f) => DEADLINES.includes(f));
      if (deadline) item = { ...base, kind: 'DEADLINE', fields, from: before[deadline], to: after[deadline] };
      else if (e.entityType === 'deliverable' && fields.includes('version')) item = { ...base, kind: 'VERSION', fields, from: before.version, to: after.version };
      else item = { ...base, kind: e.entityType === 'project' ? 'PROJECT_UPDATED' : 'OTHER', fields };
    } else {
      item = { ...base, kind: 'OTHER' };
    }
    all.push(item);
  }

  for (const i of all) counts[i.kind] += 1;
  const wanted = opts.kinds?.length ? all.filter((i) => opts.kinds!.includes(i.kind)) : all;
  const items = wanted.slice(0, opts.limit ?? 200);
  const names = await nameIds(org, [
    ...items.map((i) => i.entityId), ...items.map((i) => (i as { actorId?: string | null }).actorId).filter((x): x is string => !!x),
    ...items.filter((i) => i.kind === 'TASK_ASSIGNED').map((i) => assigneeOf.get(i.entityId)).filter((x): x is string => !!x),
  ]);
  return {
    items: items.map(({ actorId, ...i }: ProjectUpdate & { actorId?: string | null }) => ({
      ...i,
      ...(names[i.entityId] && i.entityType !== 'project' ? { entity: names[i.entityId] } : {}),
      ...(actorId && names[actorId] ? { actor: names[actorId] } : {}),
      ...(i.kind === 'TASK_ASSIGNED' && assigneeOf.get(i.entityId) ? { assignee: names[assigneeOf.get(i.entityId)!] } : {}),
    })),
    counts,
    total: wanted.length,
  };
}
