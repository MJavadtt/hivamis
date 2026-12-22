import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet, downloadFile } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, localDigits } from '../lib/format';
import { pageOf } from '../lib/plain';
import { PageBody, PageHeader } from '../components/Shell';
import { JalaliDateInput } from '../components/JalaliDateInput';
import { Avatar, IconClip, IconClock, IconLock, NoteFollowUp, NoteMeta, type NoteFollow } from '../components/NoteParts';
import { Button, EmptyState, ErrorBlock, Field, IconSearch, Input, LoadingBlock, Select } from '../components/ui';
import { tr } from '../i18n';

/**
 * ADR-162 (the owner, 2026-12-22) — «پیگیری‌ها»: the notes one wrote with a deadline or a mention, and those
 * one is named on; the system administrator may read the whole organisation's. Each shows when it was
 * registered, whom it names and when each saw it, its deadline and whether it is done.
 */
interface Row extends NoteFollow {
  entityType: string; entityId: string; body: string; author: { id: string; fullName: string }; record: string | null; files: number;
}
interface Person { id: string; fullName: string }
const STATUSES: [string, string][] = [['open', 'باز'], ['overdue', 'از مهلت گذشته'], ['unseen', 'هنوز دیده نشده'], ['done', 'انجام شده'], ['any', 'همه']];

export default function FollowUps() {
  const { hasRole } = useAuth();
  const admin = hasRole('SUPER_ADMIN');
  const [scope, setScope] = useState('mine');
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [personId, setPersonId] = useState('');
  const [dateOf, setDateOf] = useState('created');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [dates, setDates] = useState(false);
  const params = { scope, status, q: q.trim() || undefined, personId: personId || undefined, dateOf, from: from.slice(0, 10) || undefined, to: to.slice(0, 10) || undefined };
  const list = useQuery<Row[]>({ queryKey: ['/notes/follow-ups', params], queryFn: () => apiGet('/notes/follow-ups', params) });
  const people = useQuery<{ items: Person[] }>({ queryKey: ['/users', 'readers'], queryFn: () => apiGet('/users', { pageSize: 200, active: 'true' }) });
  const rows = list.data ?? [];
  const overdue = rows.filter((r) => r.overdue).length;
  const exportXlsx = () => {
    const qs = new URLSearchParams(Object.entries({ ...params, format: 'xlsx' }).filter(([, v]) => v) as [string, string][]).toString();
    void downloadFile(`/notes/follow-ups?${qs}`, `${tr('پیگیری‌ها')}.xlsx`);
  };
  return (
    <>
      <PageHeader title={tr('پیگیری‌ها')} subtitle={tr('یادداشت‌هایی که مهلت دارند یا در آن‌ها از کسی نام برده شده: کی ثبت شد، چه کسی کی دید، و آیا انجام شده است.')}
        actions={<Button variant="ghost" onClick={exportXlsx} disabled={!rows.length}>{tr('خروجی Excel')}</Button>} />
      <PageBody className="space-y-4">
        <div className="space-y-3" data-testid="follow-filters" data-tour="follow-filters">
          {/* The state first, as tabs: what one looks for most. */}
          <div className="flex flex-wrap gap-1 rounded-xl bg-ink-100/70 p-1" role="tablist" aria-label={tr('وضعیت')}>
            {STATUSES.map(([value, label]) => (
              <button key={value} type="button" role="tab" aria-selected={status === value} onClick={() => setStatus(value)}
                className={`rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors ${status === value ? 'bg-surface text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-800'}`}>
                {tr(label)}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-48 flex-1">
              <IconSearch className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('جستجو در متن یادداشت‌ها')} aria-label={tr('جستجو در متن')} className="ps-8!" draft={false} />
            </div>
            <Select value={scope} onChange={(e) => setScope(e.target.value)} aria-label={tr('کدام یادداشت‌ها')} className="w-auto! min-w-40" draft={false}>
              <option value="mine">{tr('همهٔ یادداشت‌های من')}</option>
              <option value="written">{tr('نوشتهٔ من')}</option>
              <option value="mentioned">{tr('از من نام برده شده')}</option>
              {admin && <option value="all">{tr('همهٔ سازمان')}</option>}
            </Select>
            <Select value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label={tr('همکار')} className="w-auto! min-w-40" draft={false}>
              <option value="">{tr('همهٔ همکاران')}</option>
              {(people.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
            </Select>
            <Button variant={dates || from || to ? 'secondary' : 'ghost'} onClick={() => setDates((v) => !v)} aria-expanded={dates}>
              <IconClock />{from || to ? tr('بازهٔ تاریخ (فعال)') : tr('بازهٔ تاریخ')}
            </Button>
          </div>
          {dates && (
            <div className="flex flex-wrap items-end gap-2 rounded-xl bg-surface p-3 ring-1 ring-edge">
              <Field label={tr('تاریخِ')}>
                <Select value={dateOf} onChange={(e) => setDateOf(e.target.value)} draft={false}>
                  <option value="created">{tr('ثبت')}</option>
                  <option value="deadline">{tr('مهلت')}</option>
                </Select>
              </Field>
              <Field label={tr('از')}><JalaliDateInput value={from} onChange={setFrom} /></Field>
              <Field label={tr('تا')}><JalaliDateInput value={to} onChange={setTo} /></Field>
              {(from || to) && <Button variant="ghost" size="sm" onClick={() => { setFrom(''); setTo(''); }}>{tr('پاک کردن')}</Button>}
            </div>
          )}
        </div>
        {list.isLoading ? <LoadingBlock /> : list.error ? <ErrorBlock error={list.error} onRetry={() => void list.refetch()} /> : (
          <>
            {rows.length > 0 && <p className="text-xs text-ink-500">{tr('{0} یادداشت، {1} از مهلت گذشته.', localDigits(rows.length), localDigits(overdue))}</p>}
            {!rows.length && <EmptyState title={tr('یادداشتی برای پیگیری نیست')} description={tr('در هر رکورد، هنگام نوشتن یادداشت، از همکاران نام ببرید یا برایش مهلت بگذارید.')} />}
            <ul className="divide-y divide-ink-100 overflow-hidden rounded-xl bg-surface ring-1 ring-edge" data-testid="follow-ups" data-tour="follow-list">
              {rows.map((n) => {
                const href = pageOf(n.entityType, n.entityId);
                return (
                  <li key={n.id} className="flex gap-3 px-4 py-3.5" data-testid="follow-up">
                    <Avatar name={n.author.fullName} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="text-[13px] font-semibold text-ink-800">{n.author.fullName}</span>
                        <time className="text-ink-400" dateTime={n.createdAt}>{tr('ثبت: {0}', formatDateTime(n.createdAt))}</time>
                        {n.confidential && <span className="text-amber-600" title={tr('محرمانه')} aria-label={tr('محرمانه')}><IconLock className="size-3.5" /></span>}
                        {n.record && (href
                          ? <Link to={href} className="ms-auto rounded-md bg-ink-50 px-2 py-0.5 text-ink-600 ring-1 ring-ink-200 hover:text-brand-700">{n.record}</Link>
                          : <span className="ms-auto rounded-md bg-ink-50 px-2 py-0.5 text-ink-600 ring-1 ring-ink-200">{n.record}</span>)}
                      </div>
                      {n.body && <p className="mt-0.5 whitespace-pre-wrap text-[13.5px] leading-6 text-ink-800">{n.body}</p>}
                      {n.files > 0 && <p className="mt-1 inline-flex items-center gap-1 text-xs text-ink-500"><IconClip className="size-3.5" />{tr('{0} فایل', localDigits(n.files))}</p>}
                      <NoteMeta note={n} />
                      <NoteFollowUp note={n} invalidate={['/notes/follow-ups', '/notes']} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </PageBody>
    </>
  );
}
