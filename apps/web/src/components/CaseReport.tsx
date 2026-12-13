import { useState } from 'react';
import { downloadFile } from '../lib/api';
import { useAuth } from '../lib/auth';
import { PdfButton } from './PdfButton';
import { Button, useToast } from './ui';
import { tr } from '../i18n';

/**
 * ADR-140 — the complete case report: the project's whole history, from the lead to the last log line,
 * as one snapshot, on paper or in a workbook. Shown to whoever may take reports away (`report.export`).
 */
export function CaseReportButtons({ id, code }: { id: string; code: string }) {
  const { can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!can('project.read', 'report.export')) return null;
  const excel = async () => {
    setBusy(true);
    try { await downloadFile(`/projects/${id}/case-report.xlsx`, `case-report-${code}.xlsx`); }
    catch (e: any) { toast(e?.message ?? tr('دریافت ناموفق بود.'), 'danger'); }
    finally { setBusy(false); }
  };
  return (
    <span className="inline-flex gap-1" role="group" aria-label={tr('گزارش کامل پرونده')}>
      <PdfButton kind="case-report" id={id} label={tr('گزارش کامل پرونده')} />
      <Button variant="secondary" size="sm" loading={busy} onClick={() => void excel()} title={tr('گزارش کامل پرونده در Excel، هر بخش در یک برگه')}>Excel</Button>
    </span>
  );
}
