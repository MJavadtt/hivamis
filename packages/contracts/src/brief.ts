/**
 * ADR-148 (master brief Phase 11) — a brief's fields, defined once. The two brief forms (A04, N129), the
 * server's completeness rule and score, and the web form that makes and completes a brief all read this list,
 * so a field cannot be on one and missing from another, or required on one and optional on another.
 */
export type BriefFieldKind = 'area' | 'money' | 'date' | 'units';
export interface BriefFieldDef {
  key: 'businessObjective' | 'targetAudience' | 'scope' | 'expectedDeliverables' | 'budgetRange' | 'desiredDeadline'
    | 'unitsNeeded' | 'competitorContext' | 'constraints' | 'successCriteria';
  /** The field's name; for a required one, also what the brief's «missing» list says. */
  fa: string; en: string;
  /** The plain question the form asks. */
  askFa: string; askEn: string;
  kind: BriefFieldKind;
  /** Required before Account may approve the brief (Doc_H control point A). */
  required: boolean;
}

export const BRIEF_FIELDS: readonly BriefFieldDef[] = [
  { key: 'businessObjective', fa: 'هدف کسب‌وکار', en: 'Business objective', askFa: 'مشتری چه می‌خواهد به دست آورد؟', askEn: 'What does the client want to achieve?', kind: 'area', required: true },
  { key: 'targetAudience', fa: 'مخاطب هدف', en: 'Target audience', askFa: 'برای چه کسانی؟', askEn: 'For whom?', kind: 'area', required: true },
  { key: 'scope', fa: 'Scope درخواستی', en: 'Requested scope', askFa: 'چه کاری باید انجام شود؟', askEn: 'What work is to be done?', kind: 'area', required: true },
  { key: 'expectedDeliverables', fa: 'خروجی‌های مورد انتظار', en: 'Expected deliverables', askFa: 'چه چیزهایی تحویل داده می‌شود؟ مثلاً لوگو، تیزر ۳۰ ثانیه‌ای، بیلبورد', askEn: 'What will be delivered? For example a logo, a 30-second teaser, a billboard', kind: 'area', required: true },
  { key: 'budgetRange', fa: 'بودجه تقریبی', en: 'Budget range', askFa: 'بودجهٔ تقریبی مشتری (ریال)', askEn: 'The client\'s approximate budget (rials)', kind: 'money', required: true },
  { key: 'desiredDeadline', fa: 'زمان مورد انتظار', en: 'Desired deadline', askFa: 'تا کی؟', askEn: 'By when?', kind: 'date', required: true },
  { key: 'unitsNeeded', fa: 'واحدهای احتمالی درگیر', en: 'Likely units', askFa: 'کدام واحدها لازم‌اند؟', askEn: 'Which units are needed?', kind: 'units', required: false },
  { key: 'competitorContext', fa: 'رقبا و سابقه', en: 'Competitor context', askFa: 'رقبا و کارهای پیشین مشتری', askEn: 'Competitors and the client\'s earlier work', kind: 'area', required: false },
  { key: 'constraints', fa: 'محدودیت‌ها', en: 'Constraints', askFa: 'محدودیت‌ها و بایدها و نبایدها', askEn: 'Constraints, musts and must-nots', kind: 'area', required: false },
  { key: 'successCriteria', fa: 'معیار موفقیت', en: 'Success criteria', askFa: 'موفقیت با چه سنجیده می‌شود؟', askEn: 'How will success be measured?', kind: 'area', required: false },
];

/** The units a brief may name. */
export const BRIEF_UNITS = ['ST', 'CR', 'ME', 'DM'] as const;

const blank = (v: unknown) => v == null || v === '' || (typeof v === 'string' && v.trim().length === 0) || (Array.isArray(v) && v.length === 0);

/**
 * How complete a brief is: the share of required fields filled, and which are not — by key, and by the name
 * the brief's «missing» list shows. The same answer on the server and in the browser.
 */
export function briefCompleteness(brief: Record<string, unknown>): { score: number; missing: string[]; missingKeys: BriefFieldDef['key'][] } {
  const required = BRIEF_FIELDS.filter((f) => f.required);
  const empty = required.filter((f) => blank(brief[f.key]));
  return {
    score: Math.round(((required.length - empty.length) / required.length) * 100),
    missing: empty.map((f) => f.fa),
    missingKeys: empty.map((f) => f.key),
  };
}

/** A brief Account has approved is changed only by those who may edit any record (ADR-134). */
export const BRIEF_LOCKED_STATES: readonly string[] = ['APPROVED'];
