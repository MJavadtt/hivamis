import ExcelJS from 'exceljs';
import { ACCEPTANCE_LABELS, TASK_EVENT_LABELS, TASK_STAGE_LABELS } from '@hiva/contracts';
import { translate, type Locale } from '../lib/i18n.js';
import { date, dateTime, esc, num, table } from '../pdf/fmt.js';
import { docHeader, routingBand, section } from '../pdf/sections.js';
import { safeText } from '../sites/excel.js';
import { totalsOf, type AccountabilityRow, type EmployeeRow, type TaskEventRow } from '../tasks/accountability.js';

/**
 * ADR-153 — the accountability report: each person's work measured from what was recorded, the tasks behind the
 * figures, and the record itself, so every number can be traced to the events it came from. Persian labels are
 * the source; the workbook is written in the reader's language and the PDF is translated as it is printed.
 */
export interface AccountabilityReport {
  generatedAt: Date; by: string; filters: [string, string][];
  rows: AccountabilityRow[]; people: EmployeeRow[]; events: ReadonlyMap<string, TaskEventRow[]>; names: ReadonlyMap<string, string>;
  limited: boolean;
}

/** A length of time as people say it: «۲ روز و ۳ ساعت». */
export function duration(minutes: number | null): string {
  if (minutes === null) return '—';
  if (minutes < 60) return `${num(minutes)} دقیقه`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${num(hours)} ساعت و ${num(minutes % 60)} دقیقه` : `${num(hours)} ساعت`;
  return hours % 24 ? `${num(Math.floor(hours / 24))} روز و ${num(hours % 24)} ساعت` : `${num(Math.floor(hours / 24))} روز`;
}

type Cell = string | number | Date | null;
/** `kind` says how a value is written: a time, a day, a length of time in minutes, or as it is. */
interface Column<T> { title: string; kind?: 'time' | 'day' | 'minutes' | 'percent'; width?: number; value: (row: T) => Cell; print?: boolean }

const PEOPLE: Column<EmployeeRow>[] = [
  { title: 'همکار', width: 26, value: (p) => p.fullName },
  { title: 'وظایف', value: (p) => p.tasks }, { title: 'پایان‌یافته', value: (p) => p.done }, { title: 'باز', value: (p) => p.open },
  { title: 'دیرکرد', value: (p) => p.overdue }, { title: 'برگشت برای اصلاح', value: (p) => p.returned }, { title: 'واگذارشده به دیگری', value: (p) => p.handedAway },
  { title: 'تحویل به‌موقع', kind: 'percent', value: (p) => p.onTimePercent },
  { title: 'میانگین انتظار پذیرش', kind: 'minutes', value: (p) => p.avgWaiting }, { title: 'میانگین زمان انجام', kind: 'minutes', value: (p) => p.avgProgress },
  { title: 'میانگین انتظار بررسی', kind: 'minutes', value: (p) => p.avgReview }, { title: 'مجموع تأخیر', kind: 'minutes', value: (p) => p.totalDelay },
  { title: 'اقدام‌های ثبت‌شده', value: (p) => p.actionsTotal }, { title: 'آخرین اقدام', kind: 'time', width: 20, value: (p) => p.lastActionAt },
];
const TASKS: Column<AccountabilityRow>[] = [
  { title: 'کد', value: (r) => r.code }, { title: 'وظیفه', width: 36, value: (r) => r.title }, { title: 'پروژه', width: 28, value: (r) => `${r.project.code} — ${r.project.name}` },
  { title: 'مشتری', width: 24, print: false, value: (r) => r.company.name }, { title: 'مسئول', width: 22, value: (r) => r.assignee?.fullName ?? null },
  { title: 'سپرده‌شده توسط', width: 22, print: false, value: (r) => r.assignedBy },
  { title: 'وضعیت', width: 18, value: (r) => TASK_STAGE_LABELS[r.stage] }, { title: 'پذیرش', width: 20, print: false, value: (r) => (r.acceptance ? ACCEPTANCE_LABELS[r.acceptance] : null) },
  { title: 'زمان سپردن', kind: 'time', width: 20, value: (r) => r.assignedAt }, { title: 'نخستین دیدن', kind: 'time', width: 20, value: (r) => r.firstViewedAt },
  { title: 'پذیرش در', kind: 'time', width: 20, value: (r) => r.acceptedAt }, { title: 'شروع کار', kind: 'time', width: 20, value: (r) => r.startedAt },
  { title: 'تحویل', kind: 'time', width: 20, value: (r) => r.submittedAt }, { title: 'تأیید', kind: 'time', width: 20, print: false, value: (r) => r.approvedAt },
  { title: 'پایان', kind: 'time', width: 20, value: (r) => r.completedAt }, { title: 'مهلت', kind: 'day', value: (r) => r.dueDate },
  { title: 'انتظار پذیرش', kind: 'minutes', value: (r) => r.waitingMinutes }, { title: 'زمان انجام', kind: 'minutes', value: (r) => r.progressMinutes },
  { title: 'انتظار بررسی', kind: 'minutes', value: (r) => r.reviewMinutes }, { title: 'کل زمان تا تحویل', kind: 'minutes', print: false, value: (r) => r.completionMinutes },
  { title: 'تأخیر', kind: 'minutes', value: (r) => r.delayMinutes }, { title: 'برگشت‌ها', value: (r) => r.returns },
];
interface EventLine { event: TaskEventRow; row: AccountabilityRow; names: ReadonlyMap<string, string> }
const EVENTS: Column<EventLine>[] = [
  { title: 'زمان', kind: 'time', width: 20, value: (l) => l.event.at }, { title: 'کد', value: (l) => l.row.code }, { title: 'وظیفه', width: 36, value: (l) => l.row.title },
  { title: 'رویداد', width: 24, value: (l) => TASK_EVENT_LABELS[l.event.kind] ?? TASK_EVENT_LABELS.MOVED! },
  { title: 'توسط', width: 22, value: (l) => (l.event.source === 'SYSTEM' ? 'سامانه' : (l.event.actorId && l.names.get(l.event.actorId)) || null) },
  { title: 'مسئول آن زمان', width: 22, value: (l) => (l.event.assigneeId && l.names.get(l.event.assigneeId)) || null },
  { title: 'مسئول پیشین', width: 22, value: (l) => (l.event.previousAssigneeId && l.names.get(l.event.previousAssigneeId)) || null },
  { title: 'دلیل یا توضیح', width: 48, value: (l) => l.event.note },
];
/** What the paper carries of the record; the workbook carries all of it. */
const PRINTED = 400;

const eventLines = (r: AccountabilityReport): EventLine[] =>
  r.rows.flatMap((row) => (r.events.get(row.id) ?? []).map((event) => ({ event, row, names: r.names }))).sort((a, b) => Number(a.event.seq - b.event.seq));

function printed<T>(columns: Column<T>[], rows: readonly T[]): string {
  const cols = columns.filter((c) => c.print !== false);
  return table(cols.map((c) => c.title), rows.map((row) => cols.map((c) => {
    const v = c.value(row);
    if (v === null || v === '') return '—';
    if (c.kind === 'time') return dateTime(v);
    if (c.kind === 'day') return date(v);
    if (c.kind === 'minutes') return esc(duration(Number(v)));
    if (c.kind === 'percent') return `${num(v)}٪`;
    return typeof v === 'number' ? num(v) : esc(v);
  })));
}

export function accountabilityHtml(r: AccountabilityReport): string {
  const t = totalsOf(r.rows);
  const lines = eventLines(r);
  return [
    docHeader({ title: 'گزارش پاسخگویی وظایف و عملکرد همکاران', subtitle: r.by }),
    routingBand([
      ['زمان تهیه', dateTime(r.generatedAt)], ...r.filters.map(([k, v]): [string, string] => [k, esc(v)]),
      ['وظایف', num(t.tasks)], ['پایان‌یافته', num(t.done)], ['دیرکرد', num(t.overdue)], ['دیده‌نشده', num(t.notViewed)], ['پذیرفته‌نشده', num(t.notAccepted)], ['در دست بررسی', num(t.review)],
    ]),
    section('عملکرد همکاران', printed(PEOPLE, r.people)),
    section('وظایف', printed(TASKS, r.rows.slice(0, PRINTED))),
    section('مسیر زمانی', printed(EVENTS, lines.slice(-PRINTED))),
    ...(lines.length > PRINTED || r.rows.length > PRINTED ? [`<p class="muted">روی کاغذ تا ${num(PRINTED)} ردیف از هر بخش آمده است؛ همهٔ ردیف‌ها در خروجی Excel هست.</p>`] : []),
    ...(r.limited ? ['<p class="muted">وظایف این نما از سقف گزارش بیشتر است؛ تازه‌ترین‌ها آمده‌اند. برای گزارش کامل، بازه یا پروژه را محدود کنید.</p>'] : []),
  ].join('\n');
}

export async function accountabilityWorkbook(r: AccountabilityReport, locale: Locale): Promise<Buffer> {
  const w = (s: string) => translate(s, locale);
  const rtl = locale === 'fa';
  const wb = new ExcelJS.Workbook();
  wb.created = r.generatedAt;
  const cover = wb.addWorksheet(w('خلاصه'), { views: [{ rightToLeft: rtl }] });
  cover.columns = [{ header: w('مورد'), key: 'k', width: 30 }, { header: w('مقدار'), key: 'v', width: 50 }];
  cover.getRow(1).font = { bold: true };
  const t = totalsOf(r.rows);
  cover.addRow({ k: w('زمان تهیه'), v: r.generatedAt }).getCell('v').numFmt = 'yyyy-mm-dd hh:mm';
  cover.addRow({ k: w('تهیه‌کننده'), v: safeText(r.by) });
  for (const [k, v] of r.filters) cover.addRow({ k: w(k), v: safeText(w(v)) });
  for (const [k, v] of [['وظایف', t.tasks], ['پایان‌یافته', t.done], ['دیرکرد', t.overdue], ['دیده‌نشده', t.notViewed], ['پذیرفته‌نشده', t.notAccepted], ['در حال انجام', t.inProgress], ['در دست بررسی', t.review]] as const) cover.addRow({ k: w(k), v });
  if (r.limited) cover.addRow({ k: w('توجه'), v: w('وظایف این نما از سقف گزارش بیشتر است؛ تازه‌ترین‌ها آمده‌اند. برای گزارش کامل، بازه یا پروژه را محدود کنید.') });

  const sheet = <T>(title: string, columns: Column<T>[], rows: readonly T[], words: ReadonlySet<string>) => {
    const s = wb.addWorksheet(w(title).slice(0, 31), { views: [{ rightToLeft: rtl, state: 'frozen', ySplit: 1 }] });
    // A length of time goes out as hours, so it can be added up and averaged in the sheet.
    s.columns = columns.map((c, i) => ({
      header: c.kind === 'minutes' ? w(`${c.title} (ساعت)`) : w(c.title), key: String(i), width: c.width ?? 16,
      style: c.kind === 'time' ? { numFmt: 'yyyy-mm-dd hh:mm' } : c.kind === 'day' ? { numFmt: 'yyyy-mm-dd' } : c.kind === 'minutes' ? { numFmt: '#,##0.0' } : c.kind === 'percent' ? { numFmt: '0%' } : {},
    }));
    s.getRow(1).font = { bold: true };
    for (const row of rows) {
      s.addRow(Object.fromEntries(columns.map((c, i) => {
        const v = c.value(row);
        return [String(i), v === null ? null : c.kind === 'minutes' ? Math.round(Number(v) / 6) / 10 : c.kind === 'percent' ? Number(v) / 100
          : typeof v === 'string' ? safeText(words.has(c.title) ? w(v) : v) : v];
      })));
    }
    if (rows.length) s.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  };
  // Only our own words are read into the reader's language; names and what people wrote stay as written.
  sheet('عملکرد همکاران', PEOPLE, r.people, new Set());
  sheet('وظایف', TASKS, r.rows, new Set(['وضعیت', 'پذیرش']));
  sheet('مسیر زمانی', EVENTS, eventLines(r), new Set(['رویداد', 'توسط']));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
