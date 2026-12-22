import ExcelJS from 'exceljs';
import { dateTime } from '../pdf/fmt.js';
import { safeText } from '../sites/excel.js';
import { documentLocale } from '../lib/locale-context.js';
import { translate } from '../lib/i18n.js';

/** ADR-162: «پیگیری‌ها» as a workbook — registered when, by whom, on what, whom it names and when each saw it, its deadline and state. */
interface Row {
  createdAt: Date; author: { fullName: string }; record: string | null; body: string; confidential: boolean;
  mentions: { fullName: string; seenAt: Date | null }[]; deadlineAt: Date | null; doneAt: Date | null; doneBy: { fullName: string | null } | null; overdue: boolean; files: number;
}

export async function followUpsWorkbook(rows: Row[]): Promise<Buffer> {
  const l = documentLocale();
  const w = (fa: string) => translate(fa, l);
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet(w('پیگیری‌ها'), { views: [{ rightToLeft: l === 'fa', state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: w('تاریخ ثبت'), key: 'at', width: 20 },
    { header: w('نویسنده'), key: 'author', width: 20 },
    { header: w('روی'), key: 'on', width: 28 },
    { header: w('متن'), key: 'body', width: 60 },
    { header: w('محرمانه'), key: 'secret', width: 10 },
    { header: w('نام‌برده‌ها و زمان دیدن'), key: 'mentions', width: 44 },
    { header: w('مهلت'), key: 'deadline', width: 20 },
    { header: w('وضعیت'), key: 'state', width: 22 },
    { header: w('فایل‌ها'), key: 'files', width: 8 },
  ];
  sheet.getRow(1).font = { bold: true };
  for (const r of rows) {
    sheet.addRow({
      at: dateTime(r.createdAt), author: safeText(r.author.fullName), on: safeText(r.record ?? '—'), body: safeText(r.body),
      secret: r.confidential ? w('بله') : '',
      mentions: safeText(r.mentions.map((m) => `${m.fullName} (${m.seenAt ? `${w('دیده')}: ${dateTime(m.seenAt)}` : w('هنوز ندیده')})`).join('، ')),
      deadline: r.deadlineAt ? dateTime(r.deadlineAt) : '—',
      state: r.doneAt ? `${w('انجام شد')} ${dateTime(r.doneAt)}${r.doneBy?.fullName ? ` — ${r.doneBy.fullName}` : ''}` : r.overdue ? w('از مهلت گذشته') : w('باز'),
      files: r.files || '',
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
