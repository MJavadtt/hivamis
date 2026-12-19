/**
 * Who hears about a move once it has happened (roadmap #49). Two moves hand someone work whose
 * deadline is hours: an issued work order goes to its owner to accept, and a submitted deliverable
 * waits for its own unit's check before Account sees it. Until now both waited in a queue for
 * whoever happened to open it.
 *
 * Sent after the commit, never inside it: a notice about a move that rolled back would be a lie.
 */
import { prisma } from '../db.js';
import { notify } from '../mail/notify.js';
import type { TransitionOutcome } from './engine.js';
import { stateLabelFa } from '@hiva/contracts';
import { answerRequests } from '../projects/monitor.js';
import { announceAssignment } from '../tasks/reminders.js';
import { ruleOn } from '../tasks/rules.js';

const at = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', weekday: 'long', hour: '2-digit', minute: '2-digit' });

export async function noticesAfter(out: TransitionOutcome, actor: { id: string; organizationId: string }): Promise<void> {
  const r = out.record;
  if (out.entity === 'booking') return bookingNotices(out, actor);
  if (out.entity === 'task') await taskNotices(out, actor);
  if (out.entity === 'siteProject') return siteProjectNotices(out, actor);

  if (out.entity === 'workOrder' && (out.action === 'issue' || out.action === 'clarify') && r.ownerId && r.ownerId !== actor.id) {
    // The deadline as the clock has it — the organisation may have changed the four hours (#48).
    const clock = await prisma.slaClock.findFirst({
      where: { entityType: 'workOrder', entityId: out.id, state: { in: ['RUNNING', 'AT_RISK'] }, policy: { code: 'SLA_TASK_ACCEPTANCE' } },
      select: { dueAt: true }, orderBy: { createdAt: 'desc' },
    });
    const due = clock ? ` مهلت پذیرش: ${at.format(clock.dueAt)}.` : '';
    await notify({
      userId: r.ownerId,
      kind: out.action === 'issue' ? 'WORK_ORDER_ISSUED' : 'WORK_ORDER_CLARIFIED',
      title: out.action === 'issue' ? `سفارش کار تازه: ${r.title}` : `ابهام سفارش رفع شد: ${r.title}`,
      body: out.action === 'issue'
        ? `${r.code} — بپذیرید یا ابهام را اعلام کنید.${due}`
        : `${r.code} — پاسخ ابهام آمد و مهلت پذیرش دوباره روان است.${due}`,
      entityType: 'workOrder', entityId: out.id, severity: 'INFO',
    });
  }

  if (out.entity === 'deliverable' && out.action === 'submit') {
    // Level-1 QC is the unit manager's (Doc_H §9) — every member holds qc.unit to see the queue,
    // but the phone that buzzes is the manager's, and their delegate's in the unit while they are
    // away (the queue is the unit's, so a notice elsewhere would lead nowhere). Without a manager
    // on record, whoever holds the unit-manager role there.
    const now = new Date();
    const dept = await prisma.department.findFirst({ where: { organizationId: actor.organizationId, code: r.departmentCode }, select: { managerId: true } });
    const standIns = dept?.managerId
      ? (await prisma.delegation.findMany({
          where: { fromUserId: dept.managerId, permissions: { has: 'qc.unit' }, revokedAt: null, startsAt: { lte: now }, endsAt: { gte: now } },
          select: { toUserId: true },
        })).map((d) => d.toUserId)
      : [];
    const reviewers = await prisma.user.findMany({
      where: {
        organizationId: actor.organizationId, isActive: true, deletedAt: null,
        AND: [
          { id: { not: actor.id } },
          dept?.managerId
            ? { OR: [{ id: dept.managerId, roles: { some: { role: { permissions: { some: { permission: { code: 'qc.unit' } } } } } } }, { id: { in: standIns }, department: { code: r.departmentCode } }] }
            : { department: { code: r.departmentCode }, roles: { some: { role: { code: 'UNIT_MANAGER' } } } },
        ],
      },
      select: { id: true }, take: 10,
    });
    for (const u of reviewers) {
      await notify({
        userId: u.id, kind: 'QC_UNIT_REQUIRED',
        title: `QC واحد: ${r.name}`,
        body: `${r.code} تحویل شد؛ پیش از اکانت، بررسی واحد را می‌خواهد.`,
        entityType: 'deliverable', entityId: out.id, severity: 'INFO',
      });
    }
  }
}

/**
 * Who hears about a booking's move (audit F-9). The approver, when one waits on them; the organiser,
 * when the approver has answered; the participants, once it is certain or once it is called off.
 * Each notice names the booking's code and time — the bot shows it with the buttons that act on it.
 */
export async function bookingNotices(out: TransitionOutcome, actor: { id: string; organizationId: string }): Promise<void> {
  if (out.entity !== 'booking') return;
  const r = out.record;
  const org = await prisma.organization.findUnique({ where: { id: actor.organizationId }, select: { timezone: true } });
  const when = new Intl.DateTimeFormat('fa-IR', { timeZone: org?.timezone ?? 'Asia/Tehran', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const room = r.roomId ? (await prisma.bookableResource.findUnique({ where: { id: r.roomId }, select: { name: true } }))?.name : r.placeNote;
  const at = `${when.format(new Date(r.startsAt))}${room ? `، ${room}` : ''}`;
  const base = { entityType: 'booking', entityId: out.id, severity: 'INFO' as const };
  const participants = async () => (await prisma.bookingParticipant.findMany({ where: { bookingId: out.id }, select: { userId: true } })).map((p) => p.userId);

  if ((out.action === 'submit' || out.action === 'reschedule') && r.approverId) {
    await notify({ ...base, userId: r.approverId, kind: 'BOOKING_APPROVAL_REQUIRED', title: `درخواست رزرو جلسه: ${r.title}`, body: `${r.code} — ${at}. تأیید یا رد کنید.` });
  }
  if (out.action === 'approve') {
    await notify({ ...base, userId: r.organizerId, kind: 'BOOKING_APPROVED', title: `رزرو تأیید شد: ${r.title}`, body: `${r.code} — ${at}. برای نگه داشتن اتاق و افراد، قطعی‌اش کنید.` });
  }
  if (out.action === 'request_changes' || out.action === 'reject') {
    await notify({
      ...base, userId: r.organizerId, kind: out.action === 'reject' ? 'BOOKING_REJECTED' : 'BOOKING_CHANGES_REQUESTED',
      title: `${out.action === 'reject' ? 'رزرو رد شد' : 'رزرو نیازمند اصلاح است'}: ${r.title}`, body: `${r.code} — ${r.decisionNote ?? ''}`.trim(),
    });
  }
  if (out.action === 'confirm') {
    for (const userId of await participants()) {
      await notify({ ...base, userId, kind: 'BOOKING_INVITED', title: `دعوت به جلسه: ${r.title}`, body: `${r.code} — ${at}.` });
    }
  }
  if (out.action === 'cancel') {
    const told = new Set([...(out.fromState === 'CONFIRMED' ? await participants() : []), ...(out.fromState === 'PENDING_APPROVAL' && r.approverId ? [r.approverId] : []), r.organizerId]);
    told.delete(actor.id);
    for (const userId of told) {
      await notify({ ...base, userId, kind: 'BOOKING_CANCELLED', title: `جلسه لغو شد: ${r.title}`, body: `${r.code} — ${at}. ${r.cancelReason ?? ''}`.trim() });
    }
  }
}

/**
 * Who hears about a deployment project's move (ADR-103): those who decide the next step — the contract's
 * approvers when one is sent, whoever may close it when closure is asked for — and the project's
 * responsible colleague when someone else decided something of theirs.
 */
export async function siteProjectNotices(out: TransitionOutcome, actor: { id: string; organizationId: string }): Promise<void> {
  const r = out.record;
  const { holdersOf } = await import('../sites/people.js');
  const base = { entityType: 'siteProject', entityId: out.id, severity: 'INFO' as const };
  const tell = async (userIds: string[], kind: string, title: string, body: string) => {
    for (const userId of new Set(userIds)) if (userId !== actor.id) await notify({ ...base, userId, kind, title, body });
  };
  if (out.action === 'submit_contract') {
    await tell(await holdersOf(actor.organizationId, 'site.contract.approve', { inOwnRight: true }), 'SITE_CONTRACT_PENDING',
      `قرارداد مکان در انتظار تأیید: ${r.name}`, `${r.code} — قرارداد را بخوانید و تأیید یا رد کنید.`);
  }
  if (out.action === 'request_closure') {
    await tell(await holdersOf(actor.organizationId, 'site.close', { inOwnRight: true }), 'SITE_CLOSURE_PENDING',
      `درخواست بستن پروژهٔ استقرار: ${r.name}`, `${r.code} — حساب‌ها تسویه شده؛ پروژه را ببندید یا به تسویه برگردانید.`);
  }
  if (['approve_contract', 'reject_contract', 'close', 'return_to_settlement'].includes(out.action) && r.responsibleId) {
    await tell([r.responsibleId], 'SITE_PROJECT_DECIDED', `${r.name}: ${out.action === 'approve_contract' ? 'قرارداد تأیید شد' : out.action === 'reject_contract' ? 'قرارداد رد شد' : out.action === 'close' ? 'پروژه بسته شد' : 'به تسویه برگشت'}`, r.code);
  }
}

/**
 * ADR-149 (master brief Phase 9): a task's move answers any request for news on it, and the project's account
 * manager hears of the moves that ask something of them or end the work — handed in, stopped, a question,
 * accepted, done or cancelled — unless the move was theirs; the person doing the work hears when it comes back
 * or is approved (ADR-153). The rest are on the monitor page, not in anyone's notifications.
 */
const TOLD_TO_ACCOUNT = new Set(['ACCEPTED', 'SUBMITTED', 'BLOCKED', 'CLARIFICATION_REQUESTED', 'APPROVED', 'CLOSED', 'CANCELLED']);
/** ADR-153: the moves the organisation's administrator may silence, each by its rule. */
const RULE_OF: Record<string, string> = { ACCEPTED: 'ON_ACCEPTED', SUBMITTED: 'ON_SUBMITTED', REVISION_REQUIRED: 'ON_RETURNED', APPROVED: 'ON_DONE', CLOSED: 'ON_DONE' };
export async function taskNotices(out: TransitionOutcome, actor: { id: string; organizationId: string }): Promise<void> {
  const r = out.record;
  const move = `${stateLabelFa(out.fromState)} ← ${stateLabelFa(out.toState)}`;
  await answerRequests({ id: out.id, code: r.code, organizationId: actor.organizationId, assigneeId: r.assigneeId ?? null }, actor.id, 'TRANSITION', move);
  // Whoever the work goes to hears of it at once, and that it reached them is on the task's record (ADR-153).
  if (['assign', 'reassign', 'clarify'].includes(out.action)) {
    await announceAssignment({ id: out.id, code: r.code, title: r.title, organizationId: actor.organizationId, assigneeId: r.assigneeId ?? null }, actor.id,
      out.action === 'clarify' ? 'CLARIFIED' : out.action === 'reassign' ? 'REASSIGNED' : 'ASSIGNED');
  }
  const rule = RULE_OF[out.toState];
  if (rule && !(await ruleOn(actor.organizationId, rule))) return;
  const toAccount = TOLD_TO_ACCOUNT.has(out.toState);
  const toAssignee = ['REVISION_REQUIRED', 'APPROVED', 'CLOSED'].includes(out.toState);
  if (!toAccount && !toAssignee) return;
  const project = await prisma.project.findFirst({ where: { id: r.projectId, organizationId: actor.organizationId }, select: { name: true, accountOwnerId: true } });
  if (!project) return;
  const told = new Set([...(toAccount ? [project.accountOwnerId] : []), ...(toAssignee && r.assigneeId ? [r.assigneeId as string] : [])]);
  told.delete(actor.id);
  for (const userId of told) {
    await notify({
      userId, kind: 'TASK_STATE_CHANGED', entityType: 'task', entityId: out.id,
      severity: ['BLOCKED', 'CLARIFICATION_REQUESTED', 'REVISION_REQUIRED'].includes(out.toState) ? 'WARNING' : 'INFO',
      title: out.action === 'decline' ? `${r.code}: وظیفه رد شد` : `${r.code}: ${stateLabelFa(out.toState)}`,
      body: `${r.title} — ${project.name} (${move})`,
    });
  }
}
