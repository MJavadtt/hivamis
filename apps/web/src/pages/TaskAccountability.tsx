import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ACCEPTANCE_LABELS, ACCEPTANCE_STATES, TASK_EVENT_LABELS, TASK_STAGES, TASK_STAGE_LABELS } from '@hiva/contracts';
import { apiGet, downloadFile } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime, localDigits, sep } from '../lib/format';
import { loc, tr, trx } from '../i18n';
import { PageBody, PageHeader } from '../components/Shell';
import { JalaliDateInput } from '../components/JalaliDateInput';
import { duration, stageTone, type TaskMetricsView } from '../components/TaskTimeline';
import { SOURCE_LABELS } from './Operations';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Pagination, Select, Table, Tabs, Td, Th, Tr, cx, useToast } from '../components/ui';

/**
 * ADR-153 — accountability across the work one supervises: who saw each task, took it on, did it and how long each
 * step took; and, for each person, the same figures added up. The filters live in the address, so a view can be
 * sent to someone, and outlasts a refresh or a change of language.
 */
interface Named { id: string; name: string }
interface Row extends TaskMetricsView {
  id: string; code: string; title: string; source: string; dueDate: string | null;
  project: { id: string; code: string; name: string }; company: Named; assignee: { id: string; fullName: string } | null; assignedBy: string | null;
}
interface Person {
  id: string; fullName: string; tasks: number; done: number; open: number; overdue: number; returned: number; handedAway: number; onTimePercent: number | null;
  avgWaiting: number | null; avgProgress: number | null; avgReview: number | null; totalDelay: number; actions: Record<string, number>; actionsTotal: number; lastActionAt: string | null;
}
export interface Accountability {
  items: Row[]; total: number; page: number; pageCount: number; limited: boolean; people: Person[];
  totals: { tasks: number; notViewed: number; notAccepted: number; inProgress: number; review: number; done: number; overdue: number };
}
interface Options {
  people: { id: string; fullName: string }[]; projects: { id: string; code: string; name: string; companyId: string }[];
  departments: { code: string; nameFa: string; nameEn: string }[]; companies: Named[]; sources: string[];
}

const FILTERS = ['q', 'userId', 'departmentCode', 'companyId', 'projectId', 'source', 'stage', 'acceptance', 'from', 'to', 'dueFrom', 'dueTo', 'overdue'] as const;
const DATES = new Set(['from', 'to', 'dueFrom', 'dueTo']);
const n = (v: number) => localDigits(v);
/** A chosen day as the instant it begins for the reader; the end of a range takes its last day in whole. */
const instant = (key: string, day: string) => {
  const d = new Date(`${day}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  if (key === 'to' || key === 'dueTo') d.setDate(d.getDate() + 1);
  return d.toISOString();
};

export default function TaskAccountability() {
  const { can } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState('');
  const get = (k: string) => params.get(k) ?? '';
  const set = (changes: Record<string, string>) => setParams((old) => {
    const next = new URLSearchParams(old);
    if (!('page' in changes)) next.delete('page');
    for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v); else next.delete(k);
    return next;
  }, { replace: true });
  const tab = get('tab') || 'tasks';
  const filters = Object.fromEntries(FILTERS.flatMap((k) => (get(k) ? [[k, DATES.has(k) ? instant(k, get(k)) : get(k)]] : [])));
  const query = { ...filters, ...(get('sort') ? { sort: get('sort'), order: get('order') || 'desc' } : {}), page: get('page') || '1', pageSize: '50' };
  const q = useQuery<Accountability>({ queryKey: ['/task-accountability', query], queryFn: () => apiGet('/task-accountability', query), placeholderData: keepPreviousData });
  const o = useQuery<Options>({ queryKey: ['/task-accountability/options'], queryFn: () => apiGet('/task-accountability/options'), staleTime: 60_000 });
  const d = q.data;

  const download = async (format: 'xlsx' | 'pdf') => {
    setBusy(format);
    try { await downloadFile(`/task-accountability/report.${format}?${new URLSearchParams(filters as Record<string, string>)}`, `task-accountability.${format}`); }
    catch (e: any) { toast(e?.message ?? tr('دریافت ناموفق بود.'), 'danger'); }
    finally { setBusy(''); }
  };
  const pick = (key: string, label: string, options: { value: string; label: string }[], everything: string) => (
    <Field label={label}>
      <Select draft={false} value={get(key)} onChange={(e) => set({ [key]: e.target.value })}>
        <option value="">{everything}</option>
        {options.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
      </Select>
    </Field>
  );
  const chip = (label: string, value: number, changes: Record<string, string>, tone?: string) => {
    const on = Object.entries(changes).every(([k, v]) => get(k) === v);
    return (
      <button type="button" aria-pressed={on} onClick={() => set(on ? Object.fromEntries(Object.keys(changes).map((k) => [k, ''])) : changes)}
        className={cx('rounded-full px-3 py-1 text-xs ring-1 ring-inset', on ? 'bg-brand-600 text-white ring-brand-600' : cx('bg-surface ring-ink-200 hover:bg-ink-50', tone ?? 'text-ink-700'))}>
        {label}: <b className="nums">{n(value)}</b>
      </button>
    );
  };
  const sortable = (key: string, label: string) => {
    const on = (get('sort') || 'assignedAt') === key;
    const down = (get('order') || 'desc') === 'desc';
    return (
      <th scope="col" aria-sort={on ? (down ? 'descending' : 'ascending') : 'none'} className="whitespace-nowrap px-4 py-2.5 text-xs font-bold text-ink-600">
        <button type="button" className="hover:text-ink-900" onClick={() => set({ sort: key, order: on && down ? 'asc' : 'desc' })}>{label}{on ? (down ? ' ↓' : ' ↑') : ''}</button>
      </th>
    );
  };
  const projects = (o.data?.projects ?? []).filter((p) => !get('companyId') || p.companyId === get('companyId'));
  const filtered = FILTERS.some((k) => get(k));

  return (
    <>
      <PageHeader title={tr('پاسخگویی وظایف')} subtitle={tr('چه کسی کار را دید، کی پذیرفت، کی تحویل داد و هر گام چقدر طول کشید')}
        actions={can('report.export') && (
          <div className="flex gap-2" data-tour="accountability-export">
            <Button size="sm" loading={busy === 'xlsx'} onClick={() => void download('xlsx')}>{tr('گزارش Excel')}</Button>
            <Button size="sm" loading={busy === 'pdf'} onClick={() => void download('pdf')}>{tr('گزارش PDF')}</Button>
          </div>
        )} />
      <PageBody className="space-y-5">
        <Card>
          <div data-tour="accountability-filters" className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
            <Field label={tr('جست‌وجو')}><Input draft={false} type="search" value={get('q')} onChange={(e) => set({ q: e.target.value })} placeholder={tr('کد، عنوان، پروژه، مشتری یا همکار')} /></Field>
            {pick('userId', tr('همکار'), (o.data?.people ?? []).map((p) => ({ value: p.id, label: p.fullName })), tr('همهٔ همکاران'))}
            {pick('departmentCode', tr('واحد'), (o.data?.departments ?? []).map((u) => ({ value: u.code, label: loc(u, 'name') })), tr('همهٔ واحدها'))}
            {pick('companyId', tr('مشتری'), (o.data?.companies ?? []).map((c) => ({ value: c.id, label: c.name })), tr('همهٔ مشتریان'))}
            {pick('projectId', tr('پروژه'), projects.map((p) => ({ value: p.id, label: `${p.code} — ${p.name}` })), tr('همهٔ پروژه‌ها'))}
            {pick('source', tr('گردش کار'), (o.data?.sources ?? []).map((s) => ({ value: s, label: trx(SOURCE_LABELS[s] ?? s) })), tr('همهٔ گردش‌های کار'))}
            {pick('stage', tr('وضعیت'), TASK_STAGES.map((s) => ({ value: s, label: trx(TASK_STAGE_LABELS[s]) })), tr('همهٔ وضعیت‌ها'))}
            {pick('acceptance', tr('پذیرش'), ACCEPTANCE_STATES.map((s) => ({ value: s, label: trx(ACCEPTANCE_LABELS[s]) })), tr('همه'))}
            {([['from', tr('ثبت از')], ['to', tr('ثبت تا')], ['dueFrom', tr('مهلت از')], ['dueTo', tr('مهلت تا')]] as const).map(([k, label]) => (
              <Field key={k} label={label}><JalaliDateInput value={get(k)} onChange={(v) => set({ [k]: v })} /></Field>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-ink-100 p-3" data-testid="accountability-totals">
            {d && (
              <>
                {chip(tr('دیده‌نشده'), d.totals.notViewed, { acceptance: 'NOT_VIEWED' }, 'text-amber-800')}
                {chip(tr('پذیرفته‌نشده'), d.totals.notAccepted, { acceptance: 'VIEWED' }, 'text-amber-800')}
                {chip(tr('در حال انجام'), d.totals.inProgress, { stage: 'IN_PROGRESS' })}
                {chip(tr('دیرکرد'), d.totals.overdue, { overdue: '1' }, 'text-rose-700')}
                <span className="text-xs text-ink-500">{[tr('در دست بررسی: {0}', n(d.totals.review)), tr('پایان‌یافته: {0}', n(d.totals.done)), tr('همه: {0}', n(d.totals.tasks))].join(sep())}</span>
              </>
            )}
            <span className="ms-auto flex items-center gap-3">
              <Checkbox draft={false} label={tr('فقط دیرکردها')} checked={get('overdue') === '1'} onChange={(e) => set({ overdue: e.target.checked ? '1' : '' })} />
              {filtered && <Button size="sm" variant="ghost" onClick={() => set(Object.fromEntries(FILTERS.map((k) => [k, ''])))}>{tr('پاک کردن صافی‌ها')}</Button>}
            </span>
          </div>
          {d?.limited && <p className="border-t border-ink-100 px-4 py-2 text-xs text-amber-800">{tr('وظایف این نما از سقف گزارش بیشتر است؛ تازه‌ترین‌ها آمده‌اند. برای گزارش کامل، بازه یا پروژه را محدود کنید.')}</p>}
        </Card>

        <Card>
          <Tabs active={tab} onChange={(k) => set({ tab: k === 'tasks' ? '' : k })} tabs={[{ key: 'tasks', label: tr('وظایف'), count: d?.total }, { key: 'people', label: tr('عملکرد همکاران'), count: d?.people.length }]} />
          {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorBlock error={q.error} onRetry={() => void q.refetch()} /> : !d ? null : tab === 'people' ? (
            !d.people.length ? <EmptyState title={tr('کسی در این نما نیست')} /> : (
              <Table>
                <thead className="bg-ink-50/60"><tr>
                  <Th>{tr('همکار')}</Th><Th>{tr('وظایف')}</Th><Th>{tr('پایان‌یافته / باز')}</Th><Th>{tr('دیرکرد')}</Th><Th>{tr('تحویل به‌موقع')}</Th><Th>{tr('میانگین انتظار پذیرش')}</Th>
                  <Th>{tr('میانگین زمان انجام')}</Th><Th>{tr('میانگین انتظار بررسی')}</Th><Th>{tr('مجموع تأخیر')}</Th><Th>{tr('برگشت‌ها')}</Th><Th>{tr('اقدام‌های ثبت‌شده')}</Th>
                </tr></thead>
                <tbody data-testid="accountability-people">
                  {d.people.map((p) => (
                    <Tr key={p.id}>
                      <Td><button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => set({ userId: p.id, tab: '' })}>{p.fullName}</button>
                        {p.lastActionAt && <p className="text-xs text-ink-500">{tr('آخرین اقدام: {0}', formatDateTime(p.lastActionAt))}</p>}</Td>
                      <Td className="nums">{n(p.tasks)}</Td><Td className="nums">{n(p.done)} / {n(p.open)}</Td>
                      <Td className={cx('nums', p.overdue > 0 && 'font-medium text-rose-700')}>{n(p.overdue)}</Td>
                      <Td className="nums">{p.onTimePercent === null ? '—' : tr('{0}٪', n(p.onTimePercent))}</Td>
                      <Td className="text-xs">{duration(p.avgWaiting)}</Td><Td className="text-xs">{duration(p.avgProgress)}</Td><Td className="text-xs">{duration(p.avgReview)}</Td>
                      <Td className="text-xs">{p.totalDelay ? duration(p.totalDelay) : '—'}</Td><Td className="nums">{n(p.returned)}</Td>
                      <Td title={Object.entries(p.actions).map(([k, v]) => `${trx(TASK_EVENT_LABELS[k] ?? k)}: ${n(v)}`).join('\n')} className="nums">{n(p.actionsTotal)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )
          ) : !d.items.length ? <EmptyState title={tr('وظیفه‌ای در این نما نیست')} /> : (
            <>
              <Table>
                <thead className="bg-ink-50/60"><tr>
                  {sortable('title', tr('وظیفه'))}{sortable('assignee', tr('مسئول'))}<Th>{tr('وضعیت')}</Th>{sortable('assignedAt', tr('سپرده شد'))}{sortable('firstViewedAt', tr('نخستین دیدن'))}
                  {sortable('acceptedAt', tr('پذیرش'))}{sortable('startedAt', tr('شروع کار'))}{sortable('submittedAt', tr('تحویل'))}{sortable('completedAt', tr('تأیید یا پایان'))}{sortable('dueDate', tr('مهلت'))}
                  {sortable('waiting', tr('انتظار پذیرش'))}{sortable('progress', tr('زمان انجام'))}{sortable('review', tr('انتظار بررسی'))}{sortable('delay', tr('تأخیر'))}
                </tr></thead>
                <tbody data-testid="accountability-tasks">
                  {d.items.map((r) => (
                    <Tr key={r.id}>
                      <Td className="min-w-56">
                        <Link to={`/tasks/${r.id}`} className="font-medium text-ink-800 hover:underline">{r.title}</Link>
                        <div className="text-xs text-ink-500"><Link to={`/projects/${r.project.id}`} className="hover:underline">{r.project.name}</Link> — {r.company.name}</div>
                      </Td>
                      <Td>{r.assignee?.fullName ?? <span className="text-rose-700">{tr('بی‌مسئول')}</span>}{r.assignedBy && <p className="text-xs text-ink-500">{tr('سپرندهٔ کار: {0}', r.assignedBy)}</p>}</Td>
                      <Td><Badge tone={stageTone(r.stage)}>{trx(TASK_STAGE_LABELS[r.stage])}</Badge></Td>
                      <Time at={r.assignedAt} />
                      {r.firstViewedAt || !r.assignedAt ? <Time at={r.firstViewedAt} /> : <Td className="text-xs text-amber-800">{r.viewKnown ? tr('هنوز دیده نشده') : tr('پیش از ثبت دیدن‌ها')}</Td>}
                      <Time at={r.acceptedAt} /><Time at={r.startedAt} /><Time at={r.submittedAt} /><Time at={r.completedAt ?? r.approvedAt} />
                      <Td className={cx('whitespace-nowrap text-xs', r.overdue && 'font-medium text-rose-700')}>{r.dueDate ? formatDate(r.dueDate) : '—'}</Td>
                      <Td className="whitespace-nowrap text-xs">{duration(r.waitingMinutes)}</Td><Td className="whitespace-nowrap text-xs">{duration(r.progressMinutes)}</Td><Td className="whitespace-nowrap text-xs">{duration(r.reviewMinutes)}</Td>
                      <Td className={cx('whitespace-nowrap text-xs', !!r.delayMinutes && 'text-rose-700')}>{r.delayMinutes === null ? '—' : r.delayMinutes ? duration(r.delayMinutes) : tr('ندارد')}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              <Pagination page={d.page} pageCount={d.pageCount} total={d.total} onChange={(p) => set({ page: String(p) })} />
            </>
          )}
        </Card>
      </PageBody>
    </>
  );
}

const Time = ({ at }: { at: string | null }) => <Td className="whitespace-nowrap text-xs">{at ? formatDateTime(at) : '—'}</Td>;
