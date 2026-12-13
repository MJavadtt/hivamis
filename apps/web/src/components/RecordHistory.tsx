import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { WORKFLOWS, stateLabelFa } from '@hiva/contracts';
import { apiGet } from '../lib/api';
import { Badge, Button, EmptyState, Modal, cx } from './ui';
import { Code } from './common';
import { JalaliDateInput } from './JalaliDateInput';
import { formatDateTime, formatNumber, localDigits, sep } from '../lib/format';
import { fieldLabel, isMoneyField, isTechnicalField } from '../lib/field-labels';
import { useMaybeAuth } from '../lib/auth';
import { ACTION_LABELS } from '../lib/audit-labels';
import { flow, isEnglish, tr, trx } from '../i18n';

interface Change { field: string; before?: unknown; after?: unknown; withheld?: string }
interface Event {
  id: string; at: string; action: string; reason: string | null; actorName: string | null; changes: Change[];
  onBehalfOfName?: string | null;
  /** The system administrator who did it in this person's account (owner's report, 2026-10-23). */
  actingAdminName?: string | null;
  /** Metadata of an event about the record (an export, a pause) — not a change to it. */
  details: Record<string, unknown> | null;
}
/** ADR-142: the people and records an id points at, by name (only this organisation's). */
type Names = Record<string, string>;
interface History { events: Event[]; withheld: string[]; names?: Names }
interface Snapshot {
  names?: Names;
  known: boolean; snapshot: Record<string, unknown> | null; withheld?: string[];
  asOf: { at: string; action: string } | null; earliest?: string;
}

const ACTION_FA: Record<string, string> = {
  CREATE: tr('ایجاد'), UPDATE: tr('ویرایش'), DELETE: tr('حذف'), STATE_TRANSITION: tr('تغییر وضعیت'), APPROVE: tr('تأیید'),
  EXPORT: tr('خروجی PDF'), FILE_UPLOAD: tr('بارگذاری فایل'), FILE_DOWNLOAD: tr('دانلود فایل'), FILE_VIEW: tr('مشاهدهٔ فایل'),
  SLA_PAUSE: tr('توقف مهلت'), SLA_RESUME: tr('از سرگیری مهلت'),
  LESSON_REVIEWED: tr('بررسی درس آموخته'),
};
const WITHHELD_FA: Record<string, string> = {
  cost: tr('قیمت تمام‌شده — خارج از سطح دسترسی'), price: tr('قیمت فروش — خارج از سطح دسترسی'), sensitive: tr('محرمانه'),
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A value as a person would read it (ADR-142, master brief §6.3): a person or record by its name, states
 * by their label, dates as Jalali, amounts grouped, yes/no for a flag — never an id or raw JSON. The
 * technical view (`admin.audit`) shows the stored value as it is.
 */
function show(field: string, v: unknown, names: Names = {}, technical = false, depth = 0): string {
  if (v == null || v === '') return '—';
  if (technical) return typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (typeof v === 'string' && UUID.test(v)) return names[v] ?? tr('مورد حذف‌شده یا نامشخص');
  if (typeof v === 'boolean') return v ? tr('بله') : tr('خیر');
  if ((field === 'state' || field === 'opening') && typeof v === 'string') return trx(stateLabelFa(v));
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return formatDateTime(v);
  if (typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v))) {
    return isMoneyField(field) ? formatNumber(v) : localDigits(v);
  }
  if (Array.isArray(v)) {
    if (!v.length) return '—';
    return v.map((x) => show(field, x, names, false, depth + 1)).join(sep());
  }
  if (typeof v === 'object') {
    if (depth > 1) return '…';
    const parts = Object.entries(v as Record<string, unknown>)
      .filter(([k, x]) => !isTechnicalField(k) && x != null && x !== '')
      .map(([k, x]) => `${fieldLabel(k)}: ${show(k, x, names, false, depth + 1)}`);
    return parts.length ? parts.join(sep()) : '—';
  }
  return String(v);
}

/** What an event is called: every action the API writes has a name (audit-labels.ts); the code only in the technical view. */
function actionName(action: string, technical: boolean): string {
  if (technical) return action;
  return ACTION_FA[action] ?? (ACTION_LABELS[action] ? trx(ACTION_LABELS[action]!) : tr('رویداد ثبت‌شده'));
}

/** A workflow step by the label its button carries («فعال‌سازی پروژه»), not its machine name. */
function stepName(entityType: string, action: string): string | undefined {
  const t = WORKFLOWS[entityType]?.transitions.find((x) => x.action === action);
  return t ? (isEnglish() ? t.labelEn : t.labelFa) : undefined;
}

/** What a field is called: its name, or its key in the technical view. */
function FieldName({ field, technical }: { field: string; technical: boolean }) {
  return technical ? <Code>{field}</Code> : <span className="font-medium text-ink-600">{fieldLabel(field)}</span>;
}

/**
 * The record's history as evidence: every change with who and when, field by field, and the
 * record as it stood on any date. Everything here is read from the audit trail — nothing the
 * page shows can be edited into being.
 */
export function RecordHistory({ entityType, entityId }: { entityType: string; entityId: string }) {
  const [open, setOpen] = useState(false);
  const [asOf, setAsOf] = useState<string>('');
  // The stored keys and ids stay for the audit role; everyone else reads names (ADR-142).
  const mayAudit = useMaybeAuth()?.can('admin.audit') ?? false;
  const [technical, setTechnical] = useState(false);
  const tech = mayAudit && technical;
  const { data, isLoading } = useQuery<History>({
    queryKey: ['/history', entityType, entityId],
    queryFn: () => apiGet(`/history/${entityType}/${entityId}`),
    enabled: open,
  });
  const { data: snap } = useQuery<Snapshot>({
    queryKey: ['/history/at', entityType, entityId, asOf],
    queryFn: () => apiGet(`/history/${entityType}/${entityId}/at`, { ts: asOf }),
    enabled: open && !!asOf,
  });

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>{tr('تاریخچه')}</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={tr('تاریخچهٔ تغییرات')} wide>
        {mayAudit && (
          <label className="mb-3 flex items-center gap-2 text-xs text-ink-600">
            <input type="checkbox" checked={technical} onChange={(e) => setTechnical(e.target.checked)} data-testid="history-technical" />
            {tr('نمای فنی (نام فیلدها و شناسه‌ها، برای حسابرسی)')}
          </label>
        )}
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <label className="text-xs text-ink-600">
            <span className="mb-1 block">{tr('وضعیت رکورد در تاریخ')}</span>
            <JalaliDateInput value={asOf} onChange={setAsOf} mode="datetime" id="history-as-of" />
          </label>
          {asOf && snap && (
            <div className="min-w-0 flex-1 rounded-lg bg-ink-50/60 p-3 text-xs" data-testid="history-snapshot">
              {!snap.known ? (
                <p>{tr('در آن تاریخ هنوز اثری از این رکورد ثبت نشده بود{0}.', snap.earliest ? tr(' — نخستین ثبت: {0}', formatDateTime(snap.earliest)) : '')}</p>
              ) : (
                <>
                  <p className="mb-2 text-ink-500">{tr('بر اساس آخرین رویداد تا آن لحظه: {0} در {1}', actionName(snap.asOf!.action, tech), formatDateTime(snap.asOf!.at))}</p>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                    {Object.entries(snap.snapshot!).filter(([k]) => tech || !isTechnicalField(k)).map(([k, v]) => (
                      <div key={k} className="contents">
                        <dt><FieldName field={k} technical={tech} /></dt>
                        <dd className="truncate">{show(k, v, snap.names, tech)}</dd>
                      </div>
                    ))}
                    {snap.withheld?.map((k) => (
                      <div key={k} className="contents text-ink-400">
                        <dt><FieldName field={k} technical={tech} /></dt>
                        <dd>{tr('محرمانه — خارج از سطح دسترسی')}</dd>
                      </div>
                    ))}
                  </dl>
                </>
              )}
            </div>
          )}
        </div>

        {isLoading ? null : !data?.events.length ? <EmptyState title={tr('تغییری ثبت نشده')} /> : (
          <ol className="space-y-3" data-testid="history-timeline">
            {[...data.events].reverse().map((ev) => (
              <li key={ev.id} className="rounded-lg ring-1 ring-ink-200 p-3 text-xs">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <Badge tone={ev.action === 'DELETE' ? 'danger' : ev.action === 'STATE_TRANSITION' ? 'info' : 'neutral'}>
                    {actionName(ev.action, tech)}
                  </Badge>
                  <span className="text-ink-700">{ev.actorName ?? tr('نامشخص')}{ev.onBehalfOfName && <span className="text-ink-500">{' '}{tr('به نمایندگی از {0}', ev.onBehalfOfName)}</span>}{ev.actingAdminName && <span className="text-amber-700">{' '}{tr('— انجام‌شده به دست مدیر سیستم، {0}', ev.actingAdminName)}</span>}</span>
                  <span className="text-ink-400">{formatDateTime(ev.at)}</span>
                  {ev.reason && <span className="text-ink-500">— {ev.reason}</span>}
                </div>
                {ev.details && (
                  <p className="text-ink-500" data-testid="history-details">
                    {Object.entries(ev.details)
                      .filter(([k, v]) => tech ? (typeof v !== 'object' || v === null) : (!isTechnicalField(k) && v != null && v !== '' && typeof v !== 'object'))
                      .map(([k, v]) => `${tech ? k : fieldLabel(k)}: ${(!tech && k === 'action' && typeof v === 'string' && stepName(entityType, v)) || show(k, v, data.names, tech)}`).join(' · ')}
                  </p>
                )}
                {ev.changes.length > 0 && (
                  <ul className="space-y-0.5">
                    {ev.changes.filter((c) => tech || !isTechnicalField(c.field)).map((c) => (
                      <li key={c.field} className={cx('flex flex-wrap items-baseline gap-1.5', c.withheld && 'text-ink-400')}>
                        <FieldName field={c.field} technical={tech} />
                        {c.withheld ? <span>{WITHHELD_FA[c.withheld] ?? tr('محرمانه')}</span> : (
                          <>
                            <span className="text-ink-500 line-through decoration-rose-400">{show(c.field, c.before, data.names, tech)}</span>
                            <span aria-hidden>{flow()}</span>
                            <span className="font-medium text-ink-800">{show(c.field, c.after, data.names, tech)}</span>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
      </Modal>
    </>
  );
}
