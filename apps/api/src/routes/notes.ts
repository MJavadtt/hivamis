import type { FastifyPluginAsync } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db.js';
import { actorFrom, parse } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { isSystemAdmin } from '../auth/grants.js';
import { rolesOf } from '../auth/roles.js';
import { assertMayNote, targetOf } from '../notes/target.js';
import { isOverdue, mayReadNoteSync } from '../notes/access.js';
import { mayReadConfidential } from '../documents/records.js';
import { nameIds } from '../audit/names.js';
import { notify } from '../mail/notify.js';
import { followUpsWorkbook } from '../notes/workbook.js';

/**
 * Notes on every record, for every colleague (the owner, 2026-11-17; ADR-134): «در هر بخش برای همه
 * همکاران امکان ثبت یادداشت می‌خواهم … می‌تواند به جای فایل پیوست یا همراه با آن قرار بگیرد». A note
 * is a few words, files, or both; it sits beside the record's files, readable by whoever reads them.
 *
 * ADR-162 (the owner, 2026-12-22): a note may be confidential, chosen readers and roles only; it may
 * mention colleagues, who are told and whose first sight of it is kept; and it may carry a deadline, past
 * which, not done, the writer and the mentioned are warned. «پیگیری‌ها» lists the notes one is on.
 */
const ids = (max: number) => z.array(z.string().uuid()).max(max).default([]);
const noteSchema = z.object({
  body: z.string().trim().max(5000).default(''),
  documentIds: ids(20),
  confidential: z.boolean().default(false),
  readerIds: ids(100),
  readerRoles: z.array(z.string().min(1).max(60)).max(30).default([]),
  mentionIds: ids(50),
  deadlineAt: z.string().datetime({ offset: true }).nullish(),
}).refine((n) => n.body.length > 0 || n.documentIds.length > 0, { message: 'یادداشت را بنویسید یا فایلی همراهش کنید.' });
const followSchema = z.object({ deadlineAt: z.string().datetime({ offset: true }).nullish(), done: z.boolean().optional() });
const listSchema = z.object({
  scope: z.enum(['mine', 'written', 'mentioned', 'all']).default('mine'),
  status: z.enum(['open', 'overdue', 'done', 'unseen', 'any']).default('open'),
  q: z.string().trim().max(200).optional(),
  personId: z.string().uuid().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateOf: z.enum(['created', 'deadline']).default('created'),
  format: z.enum(['json', 'xlsx']).default('json'),
});

const PERSON = { select: { id: true, fullName: true } } as const;
const NOTE = {
  id: true, entityType: true, entityId: true, body: true, createdAt: true, documentIds: true, authorId: true, author: PERSON,
  confidential: true, readerRoleCodes: true, deadlineAt: true, doneAt: true, doneById: true,
  people: { select: { userId: true, mentioned: true, reader: true, seenAt: true, user: PERSON }, orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.CommentSelect;
type NoteRow = Prisma.CommentGetPayload<{ select: typeof NOTE }>;
type Actor = ReturnType<typeof actorFrom>;

/** A note's first words for a notice; a confidential note's stay in the app, so its notice says only that. */
const gist = (body: string, confidential = false) => (confidential ? 'یادداشت محرمانه — آن را در سامانه بخوانید' : body ? (body.length > 120 ? `${body.slice(0, 120)}…` : body) : 'یادداشت همراه فایل');

/** A note as a reader sees it: who it names, when each mentioned person saw it, and its follow-up. */
function shape(actor: Actor, n: NoteRow, names: Map<string, string>, now: Date) {
  const admin = isSystemAdmin(actor);
  const owns = admin || n.authorId === actor.id;
  const mentioned = n.people.filter((p) => p.mentioned);
  return {
    id: n.id, entityType: n.entityType, entityId: n.entityId, body: n.body, createdAt: n.createdAt, author: n.author,
    confidential: n.confidential,
    // Who else reads a confidential note is the writer's business, and the administrator's.
    readers: n.confidential && owns ? n.people.filter((p) => p.reader && !p.mentioned).map((p) => p.user) : [],
    readerRoles: n.confidential && owns ? n.readerRoleCodes : [],
    mentions: mentioned.map((p) => ({ ...p.user, seenAt: p.seenAt })),
    deadlineAt: n.deadlineAt, doneAt: n.doneAt, doneBy: n.doneById ? { id: n.doneById, fullName: names.get(n.doneById) ?? null } : null,
    overdue: isOverdue(n, now),
    mayDelete: owns,
    mayChangeDeadline: owns,
    mayMarkDone: owns || mentioned.some((p) => p.userId === actor.id),
  };
}

/** The names of who marked notes done, in one query. */
async function doneNames(rows: NoteRow[]): Promise<Map<string, string>> {
  const who = [...new Set(rows.map((r) => r.doneById).filter((x): x is string => !!x))];
  if (!who.length) return new Map();
  return new Map((await prisma.user.findMany({ where: { id: { in: who } }, select: { id: true, fullName: true }, take: who.length })).map((u) => [u.id, u.fullName]));
}

/** A mentioned reader has now seen these notes: the first time is kept, later ones change nothing. */
async function markSeen(actor: Actor, rows: NoteRow[], now: Date) {
  const unseen = rows.filter((n) => n.people.some((p) => p.userId === actor.id && p.mentioned && !p.seenAt)).map((n) => n.id);
  if (!unseen.length) return;
  await prisma.commentPerson.updateMany({ where: { commentId: { in: unseen }, userId: actor.id, mentioned: true, seenAt: null }, data: { seenAt: now } });
  for (const n of rows) for (const p of n.people) if (unseen.includes(n.id) && p.userId === actor.id && p.mentioned && !p.seenAt) p.seenAt = now;
}

/** These people are active colleagues in this organisation, or the request is refused naming what. */
async function assertPeople(actor: Actor, people: string[], message: string) {
  if (!people.length) return;
  const found = await prisma.user.count({ where: { id: { in: people }, organizationId: actor.organizationId, isActive: true } });
  if (found !== people.length) throw new AppError(422, 'UNKNOWN_REFERENCE', message);
}

const notesRoutes: FastifyPluginAsync = async (app) => {
  app.get('/notes', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const t = targetOf(req.query as Record<string, unknown>);
    await assertMayNote(actor, t);
    const now = new Date();
    const rows = (await prisma.comment.findMany({
      where: { entityType: t.entityType, entityId: t.entityId },
      orderBy: { createdAt: 'desc' }, take: 300, select: NOTE,
    })).filter((n) => mayReadNoteSync(actor, n));
    await markSeen(actor, rows, now);
    const docIds = [...new Set(rows.flatMap((n) => n.documentIds))];
    const docs = docIds.length
      ? await prisma.document.findMany({ where: { id: { in: docIds }, organizationId: actor.organizationId, deletedAt: null }, select: { id: true, fileName: true, mimeType: true, confidential: true, uploadedById: true } })
      : [];
    // ADR-139: a confidential file stays with its note for those who may read it, and is absent for the rest.
    const readable = await Promise.all(docs.map((d) => mayReadConfidential(actor, d)));
    const byId = new Map(docs.filter((_, i) => readable[i]).map((d) => [d.id, d]));
    const names = await doneNames(rows);
    return rows.map((n) => ({ ...shape(actor, n, names, now), documents: n.documentIds.map((id) => byId.get(id)).filter(Boolean) }));
  });

  app.post('/notes', { preHandler: [app.authenticate, app.idempotent] }, async (req, reply) => {
    const actor = actorFrom(req);
    const raw = (req.body ?? {}) as Record<string, unknown>;
    const t = targetOf(raw);
    await assertMayNote(actor, t);
    const input = parse(noteSchema, raw);
    const { body, documentIds, confidential } = input;
    const mentionIds = [...new Set(input.mentionIds)].filter((u) => u !== actor.id);
    const readerIds = confidential ? [...new Set(input.readerIds)].filter((u) => u !== actor.id && !mentionIds.includes(u)) : [];
    const readerRoles = confidential ? [...new Set(input.readerRoles)] : [];
    await assertPeople(actor, mentionIds, 'یکی از افرادی که نامشان برده شده پیدا نشد یا غیرفعال است.');
    await assertPeople(actor, readerIds, 'یکی از افرادی که برای دیدن یادداشت انتخاب شده‌اند پیدا نشد یا غیرفعال است.');
    if (readerRoles.length && (await prisma.role.count({ where: { ...rolesOf(actor.organizationId), code: { in: readerRoles } } })) !== readerRoles.length) {
      throw new AppError(422, 'UNKNOWN_REFERENCE', 'یکی از نقش‌هایی که برای دیدن یادداشت انتخاب شده پیدا نشد.');
    }
    const deadlineAt = input.deadlineAt ? new Date(input.deadlineAt) : null;
    // Only files of this organisation, uploaded by the writer, and not taken away since.
    if (documentIds.length) {
      const mine = await prisma.document.count({ where: { id: { in: documentIds }, organizationId: actor.organizationId, uploadedById: actor.id, deletedAt: null } });
      if (mine !== documentIds.length) throw badRequest('UNKNOWN_DOCUMENT', 'یکی از فایل‌های همراه یادداشت پیدا نشد.');
    }
    const note = await prisma.$transaction(async (tx) => {
      const c = await tx.comment.create({
        data: {
          entityType: t.entityType, entityId: t.entityId, body, documentIds, authorId: actor.id,
          confidential, readerRoleCodes: readerRoles, deadlineAt, mentions: mentionIds,
          ...(t.entityType === 'project' ? { projectId: t.entityId } : {}), ...(t.entityType === 'task' ? { taskId: t.entityId } : {}),
          people: { create: [...mentionIds.map((userId) => ({ userId, mentioned: true, reader: true })), ...readerIds.map((userId) => ({ userId, reader: true }))] },
        },
        select: { id: true, body: true, createdAt: true, author: PERSON },
      });
      // A confidential note's files are as confidential as it is, read by the same people.
      if (confidential && documentIds.length) {
        const readers = [...mentionIds, ...readerIds];
        await tx.document.updateMany({ where: { id: { in: documentIds } }, data: { confidential: true, clientVisible: false } });
        if (readers.length) await tx.documentAccess.createMany({ data: documentIds.flatMap((documentId) => readers.map((userId) => ({ documentId, userId, grantedById: actor.id }))), skipDuplicates: true });
        if (readerRoles.length) await tx.documentRoleAccess.createMany({ data: documentIds.flatMap((documentId) => readerRoles.map((roleCode) => ({ documentId, roleCode, grantedById: actor.id }))), skipDuplicates: true });
      }
      await audit({
        organizationId: actor.organizationId, actorId: actor.id, action: 'CREATE', entityType: 'comment', entityId: c.id,
        after: { on: t.entityType, id: t.entityId, files: documentIds.length, confidential, mentioned: mentionIds.length, readers: readerIds.length, roles: readerRoles, deadlineAt },
        ipAddress: actor.ipAddress, requestId: actor.requestId,
      }, tx);
      return c;
    });
    for (const userId of mentionIds) {
      await notify({
        userId, kind: 'NOTE_MENTION', entityType: t.entityType, entityId: t.entityId,
        title: deadlineAt ? `${note.author.fullName} در یادداشتی با مهلت از شما نام برد` : `${note.author.fullName} در یادداشتی از شما نام برد`, body: gist(body, confidential),
      });
    }
    return reply.code(201).send(note);
  });

  /**
   * A note's follow-up: its writer (or the administrator) sets or moves the deadline; the writer, anyone
   * mentioned, or the administrator marks it done or open again. The other side is told it was done.
   */
  app.patch('/notes/:id/follow-up', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const input = parse(followSchema, req.body ?? {});
    const n = await prisma.comment.findUnique({ where: { id }, select: { ...NOTE, author: { select: { id: true, fullName: true, organizationId: true } } } });
    if (!n || n.author.organizationId !== actor.organizationId || !mayReadNoteSync(actor, n)) throw notFound('یادداشت');
    const admin = isSystemAdmin(actor);
    const owns = admin || n.authorId === actor.id;
    const mentioned = n.people.filter((p) => p.mentioned);
    const data: Prisma.CommentUpdateInput = {};
    if (input.deadlineAt !== undefined) {
      if (!owns) throw forbidden('مهلت یادداشت را نویسنده‌اش تعیین می‌کند.');
      data.deadlineAt = input.deadlineAt ? new Date(input.deadlineAt) : null;
      data.overdueNoticeAt = null; // a new deadline is warned of afresh
    }
    if (input.done !== undefined) {
      if (!owns && !mentioned.some((p) => p.userId === actor.id)) throw forbidden('انجام‌شدن یادداشت را نویسنده یا کسی که نامش برده شده ثبت می‌کند.');
      data.doneAt = input.done ? new Date() : null;
      data.doneById = input.done ? actor.id : null;
    }
    if (!Object.keys(data).length) throw badRequest('NOTHING_TO_CHANGE', 'چیزی برای تغییر نیست.');
    await prisma.$transaction(async (tx) => {
      await tx.comment.update({ where: { id }, data });
      await audit({
        organizationId: actor.organizationId, actorId: actor.id, action: 'UPDATE', entityType: 'comment', entityId: id,
        before: { deadlineAt: n.deadlineAt, doneAt: n.doneAt }, after: { deadlineAt: data.deadlineAt ?? n.deadlineAt, done: input.done ?? !!n.doneAt },
        ipAddress: actor.ipAddress, requestId: actor.requestId,
      }, tx);
    });
    if (input.done) {
      const me = (await prisma.user.findUnique({ where: { id: actor.id }, select: { fullName: true } }))?.fullName ?? '';
      for (const userId of new Set([n.authorId, ...mentioned.map((p) => p.userId)])) {
        if (userId === actor.id) continue;
        await notify({ userId, kind: 'NOTE_DONE', entityType: n.entityType, entityId: n.entityId, title: `${me} یادداشت را انجام‌شده ثبت کرد`, body: gist(n.body, n.confidential) });
      }
    }
    return { id };
  });

  /**
   * «پیگیری‌ها»: the notes one wrote with a deadline or a mention, and those one is mentioned on — or, for
   * the system administrator, every such note in the organisation. Being on a note is reading it, even
   * without the record; seeing it here counts as seeing it.
   */
  app.get('/notes/follow-ups', { preHandler: [app.authenticate] }, async (req, reply) => {
    const actor = actorFrom(req);
    const q = parse(listSchema, req.query ?? {});
    const admin = isSystemAdmin(actor);
    const now = new Date();
    const inOrg: Prisma.CommentWhereInput = { author: { organizationId: actor.organizationId } };
    const followed: Prisma.CommentWhereInput = { OR: [{ deadlineAt: { not: null } }, { people: { some: { mentioned: true } } }] };
    const written: Prisma.CommentWhereInput = { authorId: actor.id };
    const mentionedOn: Prisma.CommentWhereInput = { people: { some: { userId: actor.id, mentioned: true } } };
    const scope = q.scope === 'all' && admin ? {} : q.scope === 'written' ? written : q.scope === 'mentioned' ? mentionedOn : { OR: [written, mentionedOn] };
    const status: Prisma.CommentWhereInput =
      q.status === 'open' ? { doneAt: null } : q.status === 'done' ? { doneAt: { not: null } }
        : q.status === 'overdue' ? { doneAt: null, deadlineAt: { lte: now } }
          : q.status === 'unseen' ? { people: { some: { mentioned: true, seenAt: null } } } : {};
    const person: Prisma.CommentWhereInput = q.personId ? { OR: [{ authorId: q.personId }, { people: { some: { userId: q.personId } } }] } : {};
    const field = q.dateOf === 'deadline' ? 'deadlineAt' : 'createdAt';
    const range: Prisma.CommentWhereInput = q.from || q.to
      ? { [field]: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00.000Z`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T23:59:59.999Z`) } : {}) } } : {};
    const text: Prisma.CommentWhereInput = q.q ? { body: { contains: q.q, mode: 'insensitive' } } : {};
    const rows = (await prisma.comment.findMany({
      where: { AND: [inOrg, followed, scope, status, person, range, text] },
      orderBy: [{ deadlineAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }], take: 500, select: NOTE,
    })).filter((n) => mayReadNoteSync(actor, n));
    await markSeen(actor, rows, now);
    const [names, records] = await Promise.all([doneNames(rows), nameIds(actor.organizationId, rows.map((r) => r.entityId))]);
    const out = rows.map((n) => ({ ...shape(actor, n, names, now), record: records[n.entityId] ?? null, files: n.documentIds.length }));
    if (q.format === 'json') return out;
    const xlsx = await followUpsWorkbook(out);
    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'EXPORT', entityType: 'note-follow-ups', entityId: null,
      after: { format: 'xlsx', notes: out.length, scope: q.scope, status: q.status }, ipAddress: actor.ipAddress, requestId: actor.requestId,
    });
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Length', xlsx.length)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', `attachment; filename="follow-ups.xlsx"; filename*=UTF-8''${encodeURIComponent('پیگیری‌ها.xlsx')}`)
      .send(xlsx);
  });

  /** A note is taken back by whoever wrote it, or the system administrator; its files stay on the record. */
  app.delete('/notes/:id', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const note = await prisma.comment.findUnique({ where: { id }, select: { id: true, authorId: true, entityType: true, entityId: true, author: { select: { organizationId: true } } } });
    if (!note || note.author.organizationId !== actor.organizationId) throw notFound('یادداشت');
    if (note.authorId !== actor.id && !isSystemAdmin(actor)) throw forbidden('یادداشت را فقط نویسنده‌اش برمی‌دارد.');
    await prisma.$transaction(async (tx) => {
      await tx.comment.delete({ where: { id } });
      await audit({ organizationId: actor.organizationId, actorId: actor.id, action: 'DELETE', entityType: 'comment', entityId: id, before: { on: note.entityType, id: note.entityId }, ipAddress: actor.ipAddress, requestId: actor.requestId }, tx);
    });
    return { id };
  });
};

export default notesRoutes;
