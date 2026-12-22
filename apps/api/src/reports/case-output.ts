import ExcelJS from 'exceljs';
import type { AccessTokenClaims } from '../auth/tokens.js';
import { redactionFor } from '../pdf/access.js';
import { date, dateTime, esc, money, num, table } from '../pdf/fmt.js';
import { docHeader, routingBand, section } from '../pdf/sections.js';
import type { BuiltDocument } from '../pdf/templates.js';
import { translate, type Locale } from '../lib/i18n.js';
import { safeText } from '../sites/excel.js';
import { loadCase, type CaseReport, type CaseRow } from './case.js';

/** ADR-140: the complete case report on paper and in a workbook — one snapshot, two forms. */

const WHEN = new Set(['at', 'deadline', 'assignedAt', 'viewedAt', 'acceptedAt', 'startedAt', 'submittedAt', 'finishedAt']);
const DAY = new Set(['due', 'done']);
const STAMPED = new Set(['mentions', 'follow']);
const AMOUNT = new Set(['amount']);
/** Columns whose words are the system's own, read into the reader's language; what people wrote stays as written. */
const OURS = new Set(['kind', 'state', 'item', 'event', 'action', 'from', 'to', 'stage', 'type', 'status', 'decision', 'waited', 'worked', 'reviewed', 'delay', 'what', 'record', 'on', 'who', 'confidential']);
const ORIGIN_DATES = new Set(['ثبت سرنخ']);

function cell(key: string, v: CaseRow[string], row: CaseRow): string {
  if (v == null || v === '') return '—';
  if (WHEN.has(key)) return dateTime(v);
  // ADR-162: a note's mentions and follow-up carry their moments inside the words; each is written as a date.
  if (STAMPED.has(key) && typeof v === 'string') return v.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, (m) => dateTime(m));
  if (DAY.has(key)) return date(v);
  if (AMOUNT.has(key)) return money(v);
  if (key === 'value' && typeof row.item === 'string' && ORIGIN_DATES.has(row.item)) return dateTime(v);
  if (key === 'value' && typeof v === 'number') return money(v);
  if (typeof v === 'number') return num(v);
  return esc(v);
}

export function caseHtml(r: CaseReport): string {
  return [
    docHeader({ title: `گزارش کامل پرونده — ${r.name}`, code: r.code, subtitle: r.company, state: r.state }),
    routingBand([
      ['مشتری', esc(r.company)],
      ['وضعیت پروژه', esc(r.state)],
      ['زمان تهیه', dateTime(r.generatedAt)],
      ['بخش‌های حذف‌شده', r.withheld.length ? esc(r.withheld.map(withheldFa).join('، ')) : 'هیچ — گزارش کامل'],
    ]),
    ...r.sections.map((s) => section(s.titleFa, table(s.columns.map((c) => c.titleFa), s.rows.map((row) => s.columns.map((c) => cell(c.key, row[c.key] ?? null, row)))))),
  ].join('\n');
}

const withheldFa = (w: string) => ({ cost: 'بهای تمام‌شده', price: 'قیمت', finance: 'اطلاعات مالی', 'confidential-files': 'فایل‌های محرمانه‌ای که اجازهٔ دیدنشان را ندارید' } as Record<string, string>)[w] ?? w;

/** The printed form, through the PDF engine like every other document (visibility already checked by the route's hook). */
export async function buildCaseReport(id: string, _orgId: string, user: AccessTokenClaims): Promise<BuiltDocument> {
  const r = await loadCase(id, user);
  return { html: caseHtml(r), code: r.code, titleFa: 'گزارش کامل پرونده', redaction: redactionFor(user) };
}

/** One sheet per part, in the reader's language, dates as dates and amounts as numbers. */
export async function caseWorkbook(r: CaseReport, locale: Locale = 'fa'): Promise<Buffer> {
  const w = (x: string) => translate(x, locale);
  const rightToLeft = locale === 'fa';
  const wb = new ExcelJS.Workbook();
  wb.created = r.generatedAt;
  const cover = wb.addWorksheet(w('پرونده'), { views: [{ rightToLeft }] });
  cover.columns = [{ header: w('مورد'), key: 'k', width: 28 }, { header: w('مقدار'), key: 'v', width: 60 }];
  cover.getRow(1).font = { bold: true };
  cover.addRow({ k: w('پروژه'), v: safeText(`${r.code} — ${r.name}`) });
  cover.addRow({ k: w('مشتری'), v: safeText(r.company) });
  cover.addRow({ k: w('وضعیت'), v: w(r.state) });
  cover.addRow({ k: w('زمان تهیه'), v: r.generatedAt });
  cover.addRow({ k: w('بخش‌های حذف‌شده'), v: r.withheld.length ? w(r.withheld.map(withheldFa).join('، ')) : w('هیچ — گزارش کامل') });
  for (const s of r.sections) {
    const sheet = wb.addWorksheet(w(s.titleFa).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), { views: [{ rightToLeft, state: 'frozen', ySplit: 1 }] });
    sheet.columns = s.columns.map((c) => ({ header: w(c.titleFa), key: c.key, width: ['body', 'summary', 'detail', 'value', 'reason', 'title'].includes(c.key) ? 48 : 18, style: AMOUNT.has(c.key) ? { numFmt: '#,##0.##' } : {} }));
    sheet.getRow(1).font = { bold: true };
    for (const row of s.rows) {
      const values: Record<string, unknown> = {};
      for (const c of s.columns) {
        const v = row[c.key];
        values[c.key] = v == null ? null
          : (WHEN.has(c.key) || DAY.has(c.key)) && typeof v === 'string' ? new Date(v)
          : STAMPED.has(c.key) && typeof v === 'string' ? safeText(cell(c.key, v, row))
          : typeof v === 'string' ? safeText(OURS.has(c.key) ? w(v) : v) : v;
      }
      sheet.addRow(values);
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
