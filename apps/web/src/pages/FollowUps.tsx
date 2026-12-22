import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet, downloadFile } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, localDigits } from '../lib/format';
import { pageOf } from '../lib/plain';
import { PageBody, PageHeader } from '../components/Shell';
import { JalaliDateInput } from '../components/JalaliDateInput';
import { Lock } from '../components/ConfidentialAccess';
import { NoteFollowUp, NoteMeta, type NoteFollow } from '../components/NoteParts';
import { Button, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select } from '../components/ui';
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
        <div className="grid gap-3 rounded-xl bg-surface p-3 ring-1 ring-edge sm:grid-cols-2 lg:grid-cols-4" data-testid="follow-filters" data-tour="follow-filters">
          <Field label={tr('کدام یادداشت‌ها')}>
            <Select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="mine">{tr('همهٔ یادداشت‌های من')}</option>
              <option value="written">{tr('نوشتهٔ من')}</option>
              <option value="mentioned">{tr('از من نام برده شده')}</option>
              {admin && <option value="all">{tr('همهٔ سازمان')}</option>}
            </Select>
          </Field>
          <Field label={tr('وضعیت')}>
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="open">{tr('باز')}</option>
              <option value="overdue">{tr('از مهلت گذشته')}</option>
              <option value="unseen">{tr('هنوز دیده نشده')}</option>
              <option value="done">{tr('انجام شده')}</option>
              <option value="any">{tr('همه')}</option>
            </Select>
          </Field>
          <Field label={tr('همکار')}>
            <Select value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="">{tr('همه')}</option>
              {(people.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
            </Select>
          </Field>
          <Field label={tr('جستجو در متن')}><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('بخشی از متن یادداشت')} /></Field>
          <Field label={tr('تاریخِ')}>
            <Select value={dateOf} onChange={(e) => setDateOf(e.target.value)}>
              <option value="created">{tr('ثبت')}</option>
              <option value="deadline">{tr('مهلت')}</option>
            </Select>
          </Field>
          <Field label={tr('از')}><JalaliDateInput value={from} onChange={setFrom} /></Field>
          <Field label={tr('تا')}><JalaliDateInput value={to} onChange={setTo} /></Field>
        </div>
        {list.isLoading ? <LoadingBlock /> : list.error ? <ErrorBlock error={list.error} onRetry={() => void list.refetch()} /> : (
          <>
            <p className="text-sm text-ink-700">{tr('{0} یادداشت، {1} از مهلت گذشته.', localDigits(rows.length), localDigits(overdue))}</p>
            {!rows.length && <EmptyState title={tr('یادداشتی برای پیگیری نیست')} description={tr('در هر رکورد، هنگام نوشتن یادداشت، از همکاران نام ببرید یا برایش مهلت بگذارید.')} />}
            <ul className="space-y-2" data-testid="follow-ups" data-tour="follow-list">
              {rows.map((n) => {
                const href = pageOf(n.entityType, n.entityId);
                return (
                  <li key={n.id} className={`rounded-xl bg-surface px-4 py-3 ring-1 ${n.overdue ? 'ring-rose-300' : 'ring-edge'}`} data-testid="follow-up">
                    <p className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
                      <span className="font-semibold text-ink-700">{n.author.fullName}</span>
                      <span>{tr('ثبت: {0}', formatDateTime(n.createdAt))}</span>
                      {n.record && (href ? <Link to={href} className="text-brand-700 hover:underline">{n.record}</Link> : <span>{n.record}</span>)}
                      {n.confidential && <span className="inline-flex items-center gap-1 text-amber-700"><Lock />{tr('محرمانه')}</span>}
                      {n.files > 0 && <span>{tr('{0} فایل', localDigits(n.files))}</span>}
                    </p>
                    {n.body && <p className="mt-1 whitespace-pre-wrap text-[13.5px] text-ink-800">{n.body}</p>}
                    <NoteMeta note={n} />
                    <NoteFollowUp note={n} invalidate={['/notes/follow-ups', '/notes']} />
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
