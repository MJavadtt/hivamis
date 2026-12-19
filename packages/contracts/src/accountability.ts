/**
 * ADR-153 — task accountability: what is recorded about a task, where it stands in the words of whoever
 * waits for it, and when the system speaks up. Persian is the source; the catalogues carry the rest.
 */
export const TASK_EVENT_LABELS: Record<string, string> = {
  CREATED: 'ثبت شد', OPENED: 'از سامانهٔ پیشین آمد', ASSIGNED: 'سپرده شد', DELIVERED: 'به دست مسئول رسید', VIEWED: 'نخستین بار دیده شد',
  ACCEPTED: 'پذیرفته شد', DECLINED: 'رد شد', CLARIFICATION_REQUESTED: 'توضیح خواسته شد', CLARIFIED: 'توضیح داده شد',
  STARTED: 'کار شروع شد', BLOCKED: 'متوقف شد', RESUMED: 'کار از سر گرفته شد', SUBMITTED: 'تحویل شد', REVIEW_STARTED: 'بررسی شروع شد',
  RETURNED: 'برای اصلاح برگشت', APPROVED: 'تأیید شد', COMPLETED: 'پایان یافت', CANCELLED: 'لغو شد', REASSIGNED: 'به فرد دیگری واگذار شد',
  STEPPED_BACK: 'به مرحلهٔ قبل برگشت', COMMENTED: 'یادداشت نوشته شد', DEADLINE_CHANGED: 'مهلت تغییر کرد', OVERDUE: 'از مهلت گذشت',
  REMINDED: 'یادآوری فرستاده شد', ESCALATED: 'به سرپرست خبر داده شد', MOVED: 'وضعیت تغییر کرد',
};

/** Where a task stands, telling apart «it reached them», «they saw it» and «they took it on». */
export const TASK_STAGES = ['UNASSIGNED', 'ASSIGNED', 'DELIVERED', 'VIEWED', 'CLARIFICATION', 'ACCEPTED', 'IN_PROGRESS', 'BLOCKED', 'SUBMITTED', 'UNDER_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'COMPLETED', 'CANCELLED'] as const;
export type TaskStage = (typeof TASK_STAGES)[number];
export const TASK_STAGE_LABELS: Record<TaskStage, string> = {
  UNASSIGNED: 'سپرده‌نشده', ASSIGNED: 'سپرده‌شده', DELIVERED: 'رسیده، دیده‌نشده', VIEWED: 'دیده‌شده، پذیرفته‌نشده', CLARIFICATION: 'منتظر توضیح',
  ACCEPTED: 'پذیرفته‌شده', IN_PROGRESS: 'در حال انجام', BLOCKED: 'متوقف', SUBMITTED: 'تحویل‌شده', UNDER_REVIEW: 'در دست بررسی',
  REVISION_REQUIRED: 'نیازمند اصلاح', APPROVED: 'تأییدشده', COMPLETED: 'پایان‌یافته', CANCELLED: 'لغوشده',
};

export const ACCEPTANCE_STATES = ['NOT_VIEWED', 'VIEWED', 'ACCEPTED', 'DECLINED'] as const;
export type AcceptanceState = (typeof ACCEPTANCE_STATES)[number];
export const ACCEPTANCE_LABELS: Record<AcceptanceState, string> = {
  NOT_VIEWED: 'دیده نشده', VIEWED: 'دیده شده، پذیرفته نشده', ACCEPTED: 'پذیرفته شده', DECLINED: 'رد شده یا منتظر توضیح',
};

/** Whom an unanswered task is taken to. */
export const ESCALATION_TARGETS = ['ACCOUNT_OWNER', 'CREATOR', 'UNIT_MANAGER'] as const;
export type EscalationTarget = (typeof ESCALATION_TARGETS)[number];
export const ESCALATION_TARGET_LABELS: Record<EscalationTarget, string> = {
  ACCOUNT_OWNER: 'مسئول اکانت پروژه', CREATOR: 'ثبت‌کنندهٔ وظیفه', UNIT_MANAGER: 'مدیر واحد مسئول',
};

export interface TaskNoticeRuleDef {
  code: string; labelFa: string; hintFa: string;
  /** TIMED: after so many working hours; EVENT: the moment it happens. */
  kind: 'TIMED' | 'EVENT';
  enabled: boolean;
  /** Working hours before the first reminder (for the deadline: before it). */
  afterHours: number;
  repeatHours: number;
  /** How many reminders the person gets at most; 0 is none, and only the escalation remains. */
  maxTimes: number;
  /** Working hours before whoever is responsible is told; null is never. */
  escalateAfterHours: number | null;
  escalateTo: EscalationTarget;
}

/** The defaults, each changed by the organisation's administrator (`task_notice_rules`). */
export const TASK_NOTICE_RULES: readonly TaskNoticeRuleDef[] = [
  { code: 'NOT_VIEWED', kind: 'TIMED', labelFa: 'سپرده شده و دیده نشده', hintFa: 'از زمان سپردن کار شمرده می‌شود.', enabled: true, afterHours: 2, repeatHours: 4, maxTimes: 2, escalateAfterHours: 8, escalateTo: 'ACCOUNT_OWNER' },
  { code: 'NOT_ACCEPTED', kind: 'TIMED', labelFa: 'دیده شده و پذیرفته نشده', hintFa: 'از نخستین دیدن کار شمرده می‌شود. هشدار مهلت پذیرش جداگانه و پیش از این می‌رسد.', enabled: true, afterHours: 8, repeatHours: 0, maxTimes: 1, escalateAfterHours: 16, escalateTo: 'ACCOUNT_OWNER' },
  { code: 'NOT_STARTED', kind: 'TIMED', labelFa: 'پذیرفته شده و شروع نشده', hintFa: 'از زمان پذیرش شمرده می‌شود.', enabled: true, afterHours: 16, repeatHours: 16, maxTimes: 2, escalateAfterHours: 32, escalateTo: 'ACCOUNT_OWNER' },
  { code: 'DEADLINE_NEAR', kind: 'TIMED', labelFa: 'نزدیک شدن مهلت', hintFa: 'ساعت کاری مانده تا مهلت.', enabled: true, afterHours: 8, repeatHours: 0, maxTimes: 1, escalateAfterHours: null, escalateTo: 'ACCOUNT_OWNER' },
  { code: 'OVERDUE', kind: 'TIMED', labelFa: 'گذشتن از مهلت', hintFa: 'مسئول کار خلاصهٔ هر صبح را جداگانه می‌گیرد؛ اینجا خبر دادن به سرپرست تنظیم می‌شود.', enabled: true, afterHours: 0, repeatHours: 0, maxTimes: 0, escalateAfterHours: 8, escalateTo: 'ACCOUNT_OWNER' },
  { code: 'ON_ACCEPTED', kind: 'EVENT', labelFa: 'پذیرفته شدن وظیفه', hintFa: 'به مسئول اکانت پروژه خبر داده می‌شود.', enabled: true, afterHours: 0, repeatHours: 0, maxTimes: 1, escalateAfterHours: null, escalateTo: 'ACCOUNT_OWNER' },
  { code: 'ON_SUBMITTED', kind: 'EVENT', labelFa: 'تحویل کار', hintFa: 'به مسئول اکانت پروژه خبر داده می‌شود.', enabled: true, afterHours: 0, repeatHours: 0, maxTimes: 1, escalateAfterHours: null, escalateTo: 'ACCOUNT_OWNER' },
  { code: 'ON_RETURNED', kind: 'EVENT', labelFa: 'برگشت کار برای اصلاح', hintFa: 'به مسئول کار خبر داده می‌شود.', enabled: true, afterHours: 0, repeatHours: 0, maxTimes: 1, escalateAfterHours: null, escalateTo: 'ACCOUNT_OWNER' },
  { code: 'ON_DONE', kind: 'EVENT', labelFa: 'تأیید یا پایان کار', hintFa: 'به مسئول کار و مسئول اکانت پروژه خبر داده می‌شود.', enabled: true, afterHours: 0, repeatHours: 0, maxTimes: 1, escalateAfterHours: null, escalateTo: 'ACCOUNT_OWNER' },
];
