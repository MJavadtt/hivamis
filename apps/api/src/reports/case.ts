import { TASK_EVENT_LABELS, TASK_STAGE_LABELS } from '@hiva/contracts';
import { eventsOf, metricsOf } from '../tasks/accountability.js';
import { duration } from './accountability.js';
import { Prisma } from '@prisma/client';
import { stateLabelFa } from '@hiva/contracts';
import { prisma } from '../db.js';
import { notFound } from '../lib/errors.js';
import { mayReadFile } from '../documents/records.js';
import { isOverdue, mayReadNoteSync } from '../notes/access.js';
import { redactionFor } from '../pdf/access.js';
import type { AccessTokenClaims } from '../auth/tokens.js';

/**
 * ADR-140 — the complete case report (master brief §6.2): one project's whole history, from the lead it
 * began as to the last line of its log. Everything is read inside one repeatable-read transaction, so
 * the report is the case as it stood at one moment, however busy the system is. What a reader may not
 * see stays out: money without `finance.read`, a file their own gate refuses (a confidential one), the
 * whole case if the project is not theirs (the visibility hook stops the route before this runs).
 */

export interface CaseRow { [column: string]: string | number | null }
export interface CaseSection { key: string; titleFa: string; columns: { key: string; titleFa: string }[]; rows: CaseRow[] }
export interface CaseReport {
  code: string; name: string; company: string; state: string; generatedAt: Date;
  withheld: string[];
  sections: CaseSection[];
}

const ACTION_FA: Record<string, string> = {
  CREATE: 'ایجاد کرد', UPDATE: 'ویرایش کرد', DELETE: 'حذف کرد', STATE_TRANSITION: 'وضعیت را تغییر داد',
  APPROVE: 'تأیید کرد', REJECT: 'رد کرد', REVOKE: 'لغو کرد', FILE_UPLOAD: 'فایل بارگذاری کرد',
  FILE_DOWNLOAD: 'فایل را دریافت کرد', FILE_VIEW: 'فایل را دید', EXPORT: 'خروجی گرفت',
  STATE_STEPPED_BACK: 'به مرحلهٔ قبل برگرداند', STEP_BACK_REQUESTED: 'درخواست برگشت به مرحلهٔ قبل داد',
  CLIENT_APPROVAL_REQUESTED: 'از مشتری تأیید خواست', CLIENT_APPROVAL_DECIDED: 'تصمیم مشتری را ثبت کرد',
  WAIVER_GRANTED: 'استثنا صادر کرد', SLA_PAUSE: 'ساعت مهلت را متوقف کرد', SLA_RESUME: 'ساعت مهلت را ادامه داد',
  LEGAL_HOLD: 'نگهداری حقوقی گذاشت', ESIGN_SENT: 'برای امضای الکترونیک فرستاد',
};
const ENTITY_FA: Record<string, string> = {
  project: 'پروژه', task: 'وظیفه', workOrder: 'سفارش کار', deliverable: 'خروجی', changeRequest: 'درخواست تغییر',
  brief: 'بریف', opportunity: 'فرصت فروش', lead: 'سرنخ', company: 'مشتری', invoice: 'سند مالی', contract: 'قرارداد',
  proposal: 'پروپوزال', document: 'فایل', comment: 'یادداشت', formSubmission: 'فرم', milestone: 'نقطهٔ عطف',
  meeting: 'جلسه', statusReport: 'گزارش وضعیت', revision: 'اصلاحیه', payment: 'پرداخت',
  'work-order': 'سفارش کار', 'form-submission': 'فرم', 'case-report': 'گزارش کامل پرونده', 'closure-report': 'گزارش پایان پروژه',
};
const ACTIVITY_FA: Record<string, string> = { CALL: 'تماس', MEETING: 'جلسه', EMAIL: 'ایمیل', NOTE: 'یادداشت', VISIT: 'بازدید', MESSAGE: 'پیام' };

const cols = (...pairs: [string, string][]) => pairs.map(([key, titleFa]) => ({ key, titleFa }));
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const n = (v: Prisma.Decimal | number | null | undefined) => (v == null ? null : Number(v));
const open = (s: string) => !['CLOSED', 'CANCELLED', 'APPROVED', 'DELIVERED', 'ACCEPTED', 'COMPLETED'].includes(s);
/** Late by how many whole days, or null when on time or with no deadline. */
const lateDays = (due: Date | null | undefined, done: Date | null | undefined, now: Date) => {
  if (!due) return null;
  const end = done ?? now;
  const days = Math.floor((end.getTime() - due.getTime()) / 86_400_000);
  return days > 0 ? days : null;
};

const CAP = 2000;

export async function loadCase(projectId: string, user: AccessTokenClaims): Promise<CaseReport> {
  const red = redactionFor(user);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const p = await tx.project.findFirst({
      where: { id: projectId, organizationId: user.organizationId, deletedAt: null },
      include: {
        company: { select: { id: true, legalName: true, brandName: true, clientCode: true, accountOwner: { select: { fullName: true } }, salesOwner: { select: { fullName: true } } } },
        accountOwner: { select: { fullName: true } },
        opportunity: { include: { owner: { select: { fullName: true } }, lead: { include: { owner: { select: { fullName: true } }, sourceUser: { select: { fullName: true } }, sourceReferrer: { select: { name: true } } } }, briefs: { select: { id: true, code: true, title: true, state: true, approvedAt: true, createdAt: true, businessObjective: true } } } },
        brief: { select: { id: true, code: true, title: true, state: true, approvedAt: true, createdAt: true, businessObjective: true } },
        tasks: { orderBy: { createdAt: 'asc' }, take: CAP, include: { assignee: { select: { fullName: true } }, members: { select: { user: { select: { fullName: true } } } } } },
        workOrders: { orderBy: { createdAt: 'asc' }, take: CAP, include: { owner: { select: { fullName: true } } } },
        deliverables: { orderBy: { createdAt: 'asc' }, take: CAP, include: { revisions: { select: { id: true, code: true, state: true, createdAt: true } } } },
        milestones: { orderBy: { sortOrder: 'asc' }, take: CAP },
        changeRequests: { orderBy: { createdAt: 'asc' }, take: CAP },
        statusReports: { orderBy: { createdAt: 'asc' }, take: CAP },
        formSubmissions: { orderBy: { createdAt: 'asc' }, take: CAP, include: { definition: { select: { code: true, nameFa: true } }, submittedBy: { select: { fullName: true } } } },
        invoices: red.finance ? { orderBy: { issueDate: 'asc' }, take: CAP } : false,
        payments: red.finance ? { orderBy: { occurredAt: 'asc' }, take: CAP } : false,
        portalMessages: { orderBy: { createdAt: 'asc' }, take: CAP },
      },
    });
    if (!p) throw notFound('پروژه');

    const opp = p.opportunity;
    const lead = opp?.lead ?? null;
    const briefs = [...new Map([...(p.brief ? [p.brief] : []), ...(opp?.briefs ?? [])].map((b) => [b.id, b])).values()];
    const revisions = p.deliverables.flatMap((d) => d.revisions.map((r) => ({ ...r, deliverable: d.code })));

    // Every record of the case, by id, with what it is and how it is named.
    const named = new Map<string, { type: string; code: string }>();
    const name = (type: string, id: string | null | undefined, code: string) => { if (id) named.set(id, { type, code }); };
    name('project', p.id, p.code);
    name('company', p.company.id, p.company.legalName);
    if (opp) name('opportunity', opp.id, opp.code);
    if (lead) name('lead', lead.id, lead.code);
    briefs.forEach((b) => name('brief', b.id, b.code));
    p.tasks.forEach((t) => name('task', t.id, t.code));
    p.workOrders.forEach((w) => name('workOrder', w.id, w.code));
    p.deliverables.forEach((d) => name('deliverable', d.id, d.code));
    revisions.forEach((r) => name('revision', r.id, r.code));
    p.changeRequests.forEach((c) => name('changeRequest', c.id, c.code));
    p.formSubmissions.forEach((f) => name('formSubmission', f.id, f.code));
    (p.invoices || []).forEach((i) => name('invoice', i.id, i.number));
    const ids = [...named.keys()];
    const label = (id: string) => { const r = named.get(id); return r ? `${ENTITY_FA[r.type] ?? r.type} ${r.code}` : '—'; };

    const [transitions, comments, activities, docs, events] = await Promise.all([
      tx.stateTransition.findMany({ where: { organizationId: user.organizationId, entityId: { in: ids } }, orderBy: { createdAt: 'asc' }, take: CAP * 2, include: { actor: { select: { fullName: true } } } }),
      tx.comment.findMany({ where: { OR: [{ projectId: p.id }, { entityId: { in: ids } }] }, orderBy: { createdAt: 'asc' }, take: CAP, include: { author: { select: { fullName: true } }, people: { select: { userId: true, mentioned: true, seenAt: true, user: { select: { fullName: true } } } } } }),
      tx.activity.findMany({ where: { organizationId: user.organizationId, OR: [{ projectId: p.id }, ...(opp ? [{ opportunityId: opp.id }] : []), { companyId: p.company.id, projectId: null, opportunityId: null }] }, orderBy: { occurredAt: 'asc' }, take: CAP }),
      tx.document.findMany({
        where: { organizationId: user.organizationId, deletedAt: null, chatConversationId: null, OR: [{ projectId: p.id }, { deliverableId: { in: p.deliverables.map((d) => d.id) } }, { recordId: { in: ids } }, ...(opp ? [] : [])] },
        orderBy: { createdAt: 'asc' }, take: CAP, include: { uploadedBy: { select: { fullName: true } } },
      }),
      tx.auditEvent.findMany({ where: { organizationId: user.organizationId, entityId: { in: ids } }, orderBy: { createdAt: 'asc' }, take: CAP * 2, select: { action: true, entityType: true, entityId: true, reason: true, createdAt: true, actorId: true } }),
    ]);
    const actorIds = [...new Set([...events.map((e) => e.actorId), ...activities.map((a) => a.createdById)].filter((x): x is string => !!x))];
    const people = new Map((await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, fullName: true }, take: CAP })).map((u) => [u.id, u.fullName]));
    // The file gate reads a person, as the PDF bundle gives it one.
    const reader = { id: user.sub, organizationId: user.organizationId, departmentCode: user.departmentCode, permissions: user.permissions, roles: user.roles, delegatedRoles: user.delegatedRoles, delegated: user.delegated ?? {} };
    const readable = await Promise.all(docs.map((d) => mayReadFile(reader, d)));
    const files = docs.filter((_, i) => readable[i]);
    // A note's file the reader may not open is not named in the note either.
    const hiddenFiles = new Set(docs.filter((_, i) => !readable[i]).map((d) => d.id));

    const sections: CaseSection[] = [];

    sections.push({
      key: 'origin', titleFa: '۱. سرنخ و مشتری',
      columns: cols(['item', 'مورد'], ['value', 'مقدار']),
      rows: [
        { item: 'مشتری', value: p.company.legalName + (p.company.brandName ? ` (${p.company.brandName})` : '') },
        { item: 'کد مشتری', value: p.company.clientCode ?? null },
        { item: 'مسئول اکانت مشتری', value: p.company.accountOwner?.fullName ?? null },
        { item: 'مسئول فروش مشتری', value: p.company.salesOwner?.fullName ?? null },
        ...(lead ? [
          { item: 'سرنخ', value: `${lead.code} — ${lead.name}` },
          { item: 'منبع سرنخ', value: [lead.source, lead.sourceChannel, lead.sourceUser?.fullName, lead.sourceReferrer?.name].filter(Boolean).join(' · ') || null },
          { item: 'نیاز اعلام‌شده', value: lead.need ?? null },
          { item: 'مسئول سرنخ', value: lead.owner?.fullName ?? null },
          { item: 'ثبت سرنخ', value: iso(lead.createdAt) },
        ] : [{ item: 'سرنخ', value: 'این پرونده از سرنخ ثبت‌شده‌ای شروع نشده است' }]),
        ...(opp ? [
          { item: 'فرصت فروش', value: `${opp.code} — ${opp.title}` },
          { item: 'وضعیت فرصت', value: stateLabelFa(opp.state) },
          { item: 'مسئول فرصت', value: opp.owner?.fullName ?? null },
          ...(red.price ? [{ item: 'ارزش تخمینی فرصت', value: n(opp.estimatedValue) }] : []),
        ] : []),
        { item: 'پروژه', value: `${p.code} — ${p.name}` },
        { item: 'وضعیت پروژه', value: stateLabelFa(p.state) },
        { item: 'مالک اکانت پروژه', value: p.accountOwner.fullName },
        { item: 'شروع / پایان برنامه‌ریزی‌شده', value: [iso(p.plannedStart), iso(p.plannedEnd)].map((x) => x?.slice(0, 10) ?? '—').join(' تا ') },
        { item: 'شروع / پایان واقعی', value: [iso(p.actualStart), iso(p.actualEnd)].map((x) => x?.slice(0, 10) ?? '—').join(' تا ') },
        ...(red.finance ? [{ item: 'مبلغ قرارداد', value: n(p.contractValue) }] : []),
      ],
    });

    sections.push({
      key: 'forms', titleFa: '۲. بریف‌ها و فرم‌ها',
      columns: cols(['kind', 'نوع'], ['code', 'کد'], ['title', 'عنوان'], ['state', 'وضعیت'], ['by', 'ثبت‌کننده'], ['at', 'تاریخ']),
      rows: [
        ...briefs.map((b) => ({ kind: 'بریف', code: b.code, title: b.title, state: stateLabelFa(b.state), by: null, at: iso(b.createdAt) })),
        ...p.formSubmissions.map((f) => ({ kind: `فرم ${f.definition.code}`, code: f.code, title: f.definition.nameFa, state: stateLabelFa(f.state), by: f.submittedBy.fullName, at: iso(f.submittedAt ?? f.createdAt) })),
      ],
    });

    sections.push({
      key: 'transitions', titleFa: '۳. همهٔ تغییر وضعیت‌ها',
      columns: cols(['at', 'زمان'], ['record', 'رکورد'], ['from', 'از'], ['to', 'به'], ['by', 'توسط'], ['reason', 'دلیل']),
      rows: transitions.map((t) => ({ at: iso(t.createdAt), record: label(t.entityId), from: t.opening ? '—' : stateLabelFa(t.fromState), to: stateLabelFa(t.toState), by: t.actor.fullName, reason: t.reason })),
    });

    sections.push({
      key: 'tasks', titleFa: '۴. وظایف، مسئولان و مهلت‌ها',
      columns: cols(['code', 'کد'], ['title', 'عنوان'], ['assignee', 'مسئول'], ['members', 'همکاران'], ['state', 'وضعیت'], ['due', 'مهلت'], ['done', 'انجام'], ['late', 'تأخیر (روز)']),
      rows: p.tasks.map((t) => {
        const done = t.closedAt ?? t.submittedAt;
        return { code: t.code, title: t.title, assignee: t.assignee?.fullName ?? null, members: t.members.map((m) => m.user.fullName).join('، ') || null, state: stateLabelFa(t.state), due: iso(t.dueDate), done: iso(done), late: lateDays(t.dueDate, open(t.state) ? null : done ?? now, now) };
      }),
    });

    sections.push({
      key: 'assignments', titleFa: '۵. سابقهٔ واگذاری و مسئولیت',
      columns: cols(['at', 'زمان'], ['record', 'رکورد'], ['what', 'رویداد'], ['by', 'توسط'], ['reason', 'دلیل']),
      rows: [
        ...p.workOrders.map((w) => ({ at: iso(w.createdAt), record: `سفارش کار ${w.code}`, what: `مسئول: ${w.owner.fullName}`, by: null, reason: null })),
        ...transitions.filter((t) => ['assign', 'reassign', 'accept', 'clarify', 'request_clarification'].includes(t.action)).map((t) => ({ at: iso(t.createdAt), record: label(t.entityId), what: stateLabelFa(t.toState), by: t.actor.fullName, reason: t.reason })),
      ].sort((a, b) => String(a.at).localeCompare(String(b.at))),
    });

    sections.push({
      key: 'schedule', titleFa: '۶. مهلت‌ها، تأخیرها و تاریخ‌های انجام',
      columns: cols(['kind', 'نوع'], ['title', 'عنوان'], ['due', 'مهلت'], ['done', 'انجام'], ['state', 'وضعیت'], ['late', 'تأخیر (روز)']),
      rows: [
        ...p.milestones.map((m) => ({ kind: 'نقطهٔ عطف', title: m.name, due: iso(m.dueDate), done: iso(m.completedAt), state: m.completedAt ? 'انجام شد' : 'باز', late: lateDays(m.dueDate, m.completedAt, now) })),
        ...p.deliverables.map((d) => ({ kind: 'خروجی', title: `${d.code} — ${d.name}`, due: iso(d.dueDate), done: iso(d.deliveredAt ?? d.acceptedAt), state: stateLabelFa(d.state), late: lateDays(d.dueDate, d.deliveredAt ?? d.acceptedAt, now) })),
        ...p.workOrders.map((w) => ({ kind: 'سفارش کار', title: `${w.code} — ${w.title}`, due: iso(w.deadline), done: iso(w.submittedAt), state: stateLabelFa(w.state), late: lateDays(w.deadline, w.submittedAt, now) })),
      ],
    });

    sections.push({
      key: 'notes', titleFa: '۷. یادداشت‌ها و نظرها',
      // ADR-162: registered when, whom it names and when each saw it, its deadline and follow-up; a
      // confidential note the reader may not read is left out.
      columns: cols(['at', 'تاریخ ثبت'], ['on', 'روی'], ['author', 'نویسنده'], ['body', 'متن'], ['mentions', 'نام‌برده‌ها و زمان دیدن'], ['deadline', 'مهلت'], ['follow', 'پیگیری'], ['files', 'فایل‌ها']),
      rows: comments.filter((c) => mayReadNoteSync(reader as never, c)).map((c) => ({
        at: iso(c.createdAt), on: label(c.entityId), author: c.author.fullName, body: c.confidential ? `🔒 ${c.body}` : c.body,
        mentions: c.people.filter((m) => m.mentioned).map((m) => `${m.user.fullName} (${m.seenAt ? `دیده: ${iso(m.seenAt)}` : 'هنوز ندیده'})`).join('، ') || null,
        deadline: iso(c.deadlineAt),
        follow: c.doneAt ? `انجام شد ${iso(c.doneAt)}` : isOverdue(c, now) ? 'از مهلت گذشته' : c.deadlineAt ? 'باز' : null,
        files: c.documentIds.filter((d) => !hiddenFiles.has(d)).length || null,
      })),
    });

    sections.push({
      key: 'communications', titleFa: '۸. ارتباطات',
      columns: cols(['at', 'زمان'], ['kind', 'نوع'], ['summary', 'خلاصه'], ['by', 'ثبت‌کننده'], ['next', 'قدم بعد']),
      rows: [
        ...activities.map((a) => ({ at: iso(a.occurredAt), kind: ACTIVITY_FA[a.kind] ?? a.kind, summary: a.summary, by: people.get(a.createdById) ?? null, next: a.nextStep })),
        ...p.portalMessages.map((m) => ({ at: iso(m.createdAt), kind: m.portalUserId ? 'پیام مشتری در پورتال' : 'پاسخ در پورتال', summary: m.body, by: null, next: null })),
      ].sort((a, b) => String(a.at).localeCompare(String(b.at))),
    });

    sections.push({
      key: 'files', titleFa: '۹. فایل‌های پیوست',
      columns: cols(['name', 'نام فایل'], ['version', 'نسخه'], ['by', 'بارگذاری'], ['at', 'تاریخ'], ['size', 'حجم (KB)'], ['confidential', 'محرمانه']),
      rows: files.map((f) => ({ name: f.fileName, version: f.version, by: f.uploadedBy.fullName, at: iso(f.createdAt), size: Math.round(f.sizeBytes / 1024), confidential: f.confidential ? 'بله' : null })),
    });

    if (red.finance) {
      sections.push({
        key: 'finance', titleFa: '۱۰. اطلاعات مالی',
        columns: cols(['kind', 'نوع'], ['number', 'شماره'], ['at', 'تاریخ'], ['amount', 'مبلغ'], ['state', 'وضعیت']),
        rows: [
          ...(p.invoices || []).map((i) => ({ kind: i.kind === 'PROFORMA' ? 'پیش‌فاکتور' : 'فاکتور', number: i.number, at: iso(i.issueDate), amount: n(i.total), state: stateLabelFa(i.state) })),
          ...(p.payments || []).map((x) => ({ kind: x.direction === 'IN' ? 'دریافت' : 'پرداخت', number: x.reference ?? null, at: iso(x.occurredAt), amount: n(x.amount), state: null })),
        ],
      });
    }

    sections.push({
      key: 'updates', titleFa: '۱۱. به‌روزرسانی‌ها، درخواست‌های تغییر و اصلاحیه‌ها',
      columns: cols(['at', 'زمان'], ['kind', 'نوع'], ['title', 'عنوان'], ['state', 'وضعیت'], ['detail', 'شرح']),
      rows: [
        ...p.statusReports.map((s) => ({ at: iso(s.createdAt), kind: 'گزارش وضعیت', title: s.code, state: s.timelineStatus, detail: s.inProgress })),
        ...p.changeRequests.map((c) => ({ at: iso(c.createdAt), kind: 'درخواست تغییر', title: `${c.code} — ${c.title}`, state: stateLabelFa(c.state), detail: c.requestedChange })),
        ...revisions.map((r) => ({ at: iso(r.createdAt), kind: 'اصلاحیه', title: `${r.code} (خروجی ${r.deliverable})`, state: stateLabelFa(r.state), detail: null })),
      ].sort((a, b) => String(a.at).localeCompare(String(b.at))),
    });

    sections.push({
      key: 'log', titleFa: '۱۲. گزارش رویدادها',
      columns: cols(['at', 'زمان'], ['who', 'چه کسی'], ['what', 'چه کرد'], ['record', 'روی'], ['reason', 'توضیح']),
      rows: events.map((e) => ({
        at: iso(e.createdAt), who: (e.actorId && people.get(e.actorId)) || 'سامانه',
        what: ACTION_FA[e.action] ?? 'اقدامی ثبت کرد', record: e.entityId ? label(e.entityId) : (ENTITY_FA[e.entityType] ?? '—'),
        // A reason is people's words; an internal marker (redacted: …, full disclosure) is not.
        reason: e.reason && !/^(redacted:|full disclosure|co-assignee|confidential access|portal visibility)/.test(e.reason) ? e.reason : null,
      })),
    });

    // ADR-153: what became of each task, and the one record of all of them, as the task's own page shows it.
    const trail = await eventsOf(p.tasks.map((t) => t.id), tx);
    const actors = new Map(people);
    const unknown = [...new Set([...trail.values()].flat().flatMap((e) => [e.actorId, e.assigneeId, e.previousAssigneeId]).filter((x): x is string => !!x && !actors.has(x)))];
    for (const u of unknown.length ? await tx.user.findMany({ where: { organizationId: user.organizationId, id: { in: unknown } }, select: { id: true, fullName: true }, take: CAP }) : []) actors.set(u.id, u.fullName);
    const who = (id: string | null) => (id ? actors.get(id) ?? null : null);
    sections.push({
      key: 'accountability', titleFa: '۱۳. پاسخگویی وظایف',
      columns: cols(['code', 'کد'], ['title', 'عنوان'], ['assignee', 'مسئول'], ['stage', 'وضعیت'], ['assignedAt', 'زمان سپردن'], ['viewedAt', 'نخستین دیدن'], ['acceptedAt', 'پذیرش در'], ['startedAt', 'شروع کار'], ['submittedAt', 'تحویل'], ['finishedAt', 'تأیید یا پایان'], ['waited', 'انتظار پذیرش'], ['worked', 'زمان انجام'], ['reviewed', 'انتظار بررسی'], ['delay', 'تأخیر']),
      rows: p.tasks.map((t) => {
        const m = metricsOf(t, trail.get(t.id) ?? [], now);
        return {
          code: t.code, title: t.title, assignee: t.assignee?.fullName ?? null, stage: TASK_STAGE_LABELS[m.stage], assignedAt: iso(m.assignedAt), viewedAt: iso(m.firstViewedAt),
          acceptedAt: iso(m.acceptedAt), startedAt: iso(m.startedAt), submittedAt: iso(m.submittedAt), finishedAt: iso(m.completedAt ?? m.approvedAt),
          waited: duration(m.waitingMinutes), worked: duration(m.progressMinutes), reviewed: duration(m.reviewMinutes), delay: duration(m.delayMinutes),
        };
      }),
    });
    const codes = new Map(p.tasks.map((t) => [t.id, t.code]));
    sections.push({
      key: 'timeline', titleFa: '۱۴. مسیر زمانی وظایف',
      columns: cols(['at', 'زمان'], ['code', 'کد'], ['event', 'رویداد'], ['by', 'توسط'], ['assignee', 'مسئول آن زمان'], ['previous', 'مسئول پیشین'], ['reason', 'دلیل یا توضیح']),
      rows: [...trail.values()].flat().sort((a, b) => Number(a.seq - b.seq)).map((e) => ({
        at: iso(e.at), code: codes.get(e.taskId) ?? null, event: TASK_EVENT_LABELS[e.kind] ?? TASK_EVENT_LABELS.MOVED!, by: e.source === 'SYSTEM' ? 'سامانه' : who(e.actorId),
        assignee: who(e.assigneeId), previous: who(e.previousAssigneeId), reason: e.note,
      })),
    });

    const withheld = [...red.withheld];
    if (hiddenFiles.size) withheld.push('confidential-files');
    return { code: p.code, name: p.name, company: p.company.legalName, state: stateLabelFa(p.state), generatedAt: now, withheld, sections };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 });
}
