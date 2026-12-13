import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { stateLabelFa } from '@hiva/contracts';
import { apiGet, apiPost, apiPut } from '../lib/api';
import { useMaybeAuth } from '../lib/auth';
import { ACTION_LABELS } from '../lib/audit-labels';
import { fieldLabel } from '../lib/field-labels';
import { formatDate, formatDateLong, formatRelative, localDigits } from '../lib/format';
import { flow, tr, trx } from '../i18n';
import { PageBody, PageHeader } from '../components/Shell';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorBlock, LoadingBlock, Modal, Select, cx, useToast } from '../components/ui';

/**
 * ADR-147 (master brief Phase 15) — the latest updates in the reader's projects, the day's summary shown once
 * after signing in, and the person's own choice of what it tells. All of it is the server's: what is shown,
 * to whom, and whether today's summary has been shown already.
 */
export type UpdateKind = 'NEW_PROJECT' | 'PROJECT_UPDATED' | 'WORKFLOW' | 'TASK_ASSIGNED' | 'DOCUMENT' | 'VERSION' | 'COMMENT' | 'DEADLINE' | 'OTHER';
export interface ProjectUpdate {
  id: string; at: string; kind: UpdateKind; projectId: string; project: string; entityType: string; entityId: string;
  entity?: string; action: string; actor?: string; from?: unknown; to?: unknown; fields?: string[]; fileName?: string; version?: number; assignee?: string;
}
interface UpdatesPage { items: ProjectUpdate[]; counts: Record<UpdateKind, number>; total: number }

export const KIND_LABELS: Record<UpdateKind, string> = {
  NEW_PROJECT: tr('پروژهٔ تازه'), PROJECT_UPDATED: tr('ویرایش پروژه'), WORKFLOW: tr('تغییر مرحله'), TASK_ASSIGNED: tr('وظیفهٔ سپرده‌شده'),
  DOCUMENT: tr('فایل تازه'), VERSION: tr('نسخهٔ تازه'), COMMENT: tr('دیدگاه'), DEADLINE: tr('تغییر مهلت'), OTHER: tr('سایر تغییرها'),
};
const KINDS = Object.keys(KIND_LABELS) as UpdateKind[];
const KIND_TONE: Partial<Record<UpdateKind, 'info' | 'success' | 'warning' | 'danger' | 'neutral'>> = {
  NEW_PROJECT: 'success', DEADLINE: 'warning', TASK_ASSIGNED: 'info', WORKFLOW: 'info',
};
const ENTITY_LABELS: Record<string, string> = {
  project: tr('پروژه'), task: tr('وظیفه'), workOrder: tr('سفارش کار'), deliverable: tr('تحویل‌دادنی'), revision: tr('اصلاحیه'),
  changeRequest: tr('درخواست تغییر'), meeting: tr('جلسه'), qcReview: tr('کنترل کیفیت'), document: tr('فایل'), comment: tr('دیدگاه'),
};
const ENTITY_PATHS: Record<string, string> = { task: '/tasks', workOrder: '/work-orders', changeRequest: '/changes' };

const state = (s: unknown) => (typeof s === 'string' ? trx(stateLabelFa(s)) : '—');
const day = (v: unknown) => (typeof v === 'string' && v ? formatDate(v) : tr('بدون تاریخ'));
const what = (u: ProjectUpdate) => (u.entityType === 'project' ? '' : `${ENTITY_LABELS[u.entityType] ?? tr('مورد')} ${u.entity ?? ''}`.trim());

/** One update as a sentence: what changed, and how. */
export function updateSentence(u: ProjectUpdate): string {
  switch (u.kind) {
    case 'NEW_PROJECT': return tr('پروژه ثبت شد.');
    case 'PROJECT_UPDATED': return tr('پروژه ویرایش شد: {0}', (u.fields ?? []).map(fieldLabel).join(tr('، ')));
    case 'WORKFLOW': return tr('{0}: از «{1}» {2} «{3}»', what(u) || tr('پروژه'), state(u.from), flow(), state(u.to));
    case 'TASK_ASSIGNED': return u.assignee ? tr('{0} به {1} سپرده شد.', what(u), u.assignee) : tr('{0} سپرده شد.', what(u));
    case 'DOCUMENT': return tr('فایل «{0}» افزوده شد.', u.fileName ?? '');
    case 'VERSION':
      if (u.entityType === 'document') return tr('نسخهٔ {0} از فایل «{1}» افزوده شد.', localDigits(String(u.version ?? '')), u.fileName ?? '');
      if (u.entityType === 'revision') return tr('{0} ثبت شد.', what(u));
      return tr('{0}: نسخه از «{1}» به «{2}»', what(u), String(u.from ?? '—'), String(u.to ?? '—'));
    case 'COMMENT': return tr('دیدگاه تازه‌ای نوشته شد.');
    case 'DEADLINE': {
      const field = (u.fields ?? []).find((f) => /date|end|start|deadline|due|needed/i.test(f)) ?? 'dueDate';
      return tr('{0} {1} از {2} به {3} تغییر کرد.', fieldLabel(field), what(u), day(u.from), day(u.to)).replace(/\s+/g, ' ');
    }
    default: return `${what(u) || tr('پروژه')}: ${ACTION_LABELS[u.action] ?? tr('تغییر')}${u.fields?.length ? ` — ${u.fields.map(fieldLabel).join(tr('، '))}` : ''}`;
  }
}

export function UpdateRow({ u, compact }: { u: ProjectUpdate; compact?: boolean }) {
  const href = ENTITY_PATHS[u.entityType] ? `${ENTITY_PATHS[u.entityType]}/${u.entityId}` : `/projects/${u.projectId}`;
  return (
    <li data-testid="update-row" className={cx('flex flex-wrap items-start gap-x-3 gap-y-1', compact ? 'py-1.5' : 'py-2.5')}>
      <Badge tone={KIND_TONE[u.kind] ?? 'neutral'}>{KIND_LABELS[u.kind]}</Badge>
      <div className="min-w-0 flex-1">
        <Link to={href} className="text-sm text-ink-900 hover:underline">{updateSentence(u)}</Link>
        <div className="text-xs text-ink-500">
          <Link to={`/projects/${u.projectId}`} className="hover:underline">{u.project}</Link>
          {u.actor && <> · {u.actor}</>} · {formatRelative(u.at)}
        </div>
      </div>
    </li>
  );
}

export default function ProjectUpdates() {
  const [days, setDays] = useState('7');
  const [kinds, setKinds] = useState<UpdateKind[]>([]);
  const [mine, setMine] = useState(false);
  const q = useQuery<UpdatesPage & { since: string }>({
    queryKey: ['/project-updates', days, kinds.join(','), mine],
    queryFn: () => apiGet('/project-updates', { days, ...(kinds.length ? { kind: kinds.join(',') } : {}), ...(mine ? { mine: 'include' } : {}) }),
  });
  const toggle = (k: UpdateKind) => setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : [...ks, k]));
  // Grouped by the day they happened.
  const groups = new Map<string, ProjectUpdate[]>();
  for (const u of q.data?.items ?? []) {
    const key = formatDateLong(u.at);
    groups.set(key, [...(groups.get(key) ?? []), u]);
  }
  return (
    <>
      <PageHeader title={tr('آخرین به‌روزرسانی‌های پروژه‌ها')} subtitle={tr('آنچه در پروژه‌هایی که می‌بینید تازه رخ داده است')}
        actions={<Link to="/me#daily-summary" className="text-sm text-brand-700 underline">{tr('تنظیم خلاصهٔ روزانه')}</Link>} />
      <PageBody>
        <Card>
          <div data-tour="updates-kinds" className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">
            <div className="w-40">
              <Select value={days} onChange={(e) => setDays(e.target.value)} aria-label={tr('بازهٔ زمانی')}>
                <option value="1">{tr('۲۴ ساعت گذشته')}</option>
                <option value="7">{tr('۷ روز گذشته')}</option>
                <option value="30">{tr('۳۰ روز گذشته')}</option>
              </Select>
            </div>
            {KINDS.map((k) => (
              <button key={k} type="button" onClick={() => toggle(k)} aria-pressed={kinds.includes(k)}
                className={cx('rounded-full px-3 py-1 text-xs ring-1 ring-inset', kinds.includes(k) ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-700 ring-ink-200 hover:bg-ink-50')}>
                {KIND_LABELS[k]}{q.data ? ` (${localDigits(String(q.data.counts[k] ?? 0))})` : ''}
              </button>
            ))}
            <Checkbox label={tr('کارهای خودم هم باشد')} checked={mine} onChange={(e) => setMine(e.target.checked)} />
          </div>
          {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorBlock error={q.error} onRetry={() => void q.refetch()} /> : !q.data?.items.length ? (
            <EmptyState title={tr('به‌روزرسانی تازه‌ای نیست')} description={tr('در این بازه در پروژه‌هایی که می‌بینید چیزی تغییر نکرده است.')} />
          ) : (
            <div className="divide-y divide-ink-100" data-testid="project-updates" data-tour="updates-list">
              {[...groups].map(([label, items]) => (
                <section key={label} className="px-4 py-2">
                  <h2 className="pt-2 text-xs font-semibold text-ink-500">{label}</h2>
                  <ul className="divide-y divide-ink-50">{items.map((u) => <UpdateRow key={u.id} u={u} />)}</ul>
                </section>
              ))}
            </div>
          )}
        </Card>
      </PageBody>
    </>
  );
}

interface Summary extends UpdatesPage { day: string; due: boolean; enabled: boolean; since?: string }

/** The day's summary, once, right after signing in; that it was shown is recorded on the server. */
export function DailySummary() {
  const auth = useMaybeAuth();
  const may = !!auth?.user && auth.can('project.read');
  const navigate = useNavigate();
  const { data } = useQuery<Summary>({
    queryKey: ['/me/daily-summary'], queryFn: () => apiGet('/me/daily-summary'), enabled: may,
    staleTime: Infinity, refetchOnWindowFocus: false, retry: false,
  });
  const [open, setOpen] = useState(false);
  const recorded = useRef(false);
  useEffect(() => {
    if (!data?.due || recorded.current) return;
    recorded.current = true;
    setOpen(true);
    // Recorded as soon as it is on the screen: a refresh, another tab or another device does not show it again today.
    void apiPost('/me/daily-summary/seen', { total: data.total }).catch(() => undefined);
  }, [data]);
  if (!open || !data) return null;
  const counted = KINDS.filter((k) => data.counts[k] > 0);
  return (
    <Modal open title={tr('خلاصهٔ امروز پروژه‌ها')} onClose={() => setOpen(false)}
      footer={<>
        <Button variant="ghost" onClick={() => setOpen(false)}>{tr('بستن')}</Button>
        <Button variant="primary" onClick={() => { setOpen(false); navigate('/project-updates'); }}>{tr('دیدن همهٔ به‌روزرسانی‌ها')}</Button>
      </>}>
      <div data-testid="daily-summary" className="space-y-3">
        <p className="text-sm text-ink-700">
          {tr('از {0} تا امروز {1} به‌روزرسانی در پروژه‌های شما:', data.since ? formatDate(data.since) : tr('دیروز'), localDigits(String(data.total)))}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {counted.map((k) => <Badge key={k} tone={KIND_TONE[k] ?? 'neutral'}>{KIND_LABELS[k]}: {localDigits(String(data.counts[k]))}</Badge>)}
        </div>
        <ul className="divide-y divide-ink-50">{data.items.map((u) => <UpdateRow key={u.id} u={u} compact />)}</ul>
        <p className="text-xs text-ink-500">
          {tr('این خلاصه روزی یک بار نشان داده می‌شود.')} <Link to="/me#daily-summary" onClick={() => setOpen(false)} className="text-brand-700 underline">{tr('تنظیم خلاصهٔ روزانه')}</Link>
        </p>
      </div>
    </Modal>
  );
}

/** The person's choice: a summary or none, and which kinds of update it tells of. */
export function DailySummarySettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery<{ dailySummary: boolean; summaryKinds: UpdateKind[] }>({
    queryKey: ['/me/preferences/daily-summary'], queryFn: () => apiGet('/me/preferences/daily-summary'),
  });
  const save = async (next: { dailySummary: boolean; summaryKinds: UpdateKind[] }) => {
    try {
      await apiPut('/me/preferences/daily-summary', next);
      await qc.invalidateQueries({ queryKey: ['/me/preferences/daily-summary'] });
      await qc.invalidateQueries({ queryKey: ['/me/daily-summary'] });
      toast(tr('تنظیم خلاصهٔ روزانه ذخیره شد.'));
    } catch (e: any) { toast(e?.message ?? tr('ذخیره نشد.'), 'danger'); }
  };
  // Read defensively: a missing answer is the default — on, every kind.
  const p = q.data ? { dailySummary: q.data.dailySummary ?? true, summaryKinds: Array.isArray(q.data.summaryKinds) ? q.data.summaryKinds : [] } : undefined;
  const all = !p?.summaryKinds.length;
  const has = (k: UpdateKind) => all || p!.summaryKinds.includes(k);
  return (
    <Card title={tr('خلاصهٔ روزانهٔ پروژه‌ها')} subtitle={tr('پس از ورود، روزی یک بار')}>
      <div id="daily-summary" data-testid="daily-summary-settings" className="space-y-3 p-5">
        {!p ? <LoadingBlock /> : (
          <>
            <Checkbox label={tr('خلاصهٔ روزانه پس از ورود نشان داده شود')} checked={p.dailySummary}
              onChange={(e) => void save({ ...p, dailySummary: e.target.checked })} />
            {p.dailySummary && (
              <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                {KINDS.map((k) => (
                  <Checkbox key={k} label={KIND_LABELS[k]} checked={has(k)} onChange={() => {
                    const now = all ? KINDS : p.summaryKinds;
                    const next = now.includes(k) ? now.filter((x) => x !== k) : [...now, k];
                    if (!next.length) { toast(tr('دست‌کم یک نوع را نگه دارید، یا خلاصهٔ روزانه را خاموش کنید.'), 'danger'); return; }
                    void save({ ...p, summaryKinds: next.length === KINDS.length ? [] : next });
                  }} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
