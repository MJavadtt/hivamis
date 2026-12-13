import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { stateLabelFa } from '@hiva/contracts';
import { apiGet, downloadFile } from '../lib/api';
import { formatDate, formatDateTime, formatRelative, localDigits } from '../lib/format';
import { ACTION_LABELS } from '../lib/audit-labels';
import { fieldLabel } from '../lib/field-labels';
import { flow, tr, trx } from '../i18n';
import { PageBody, PageHeader } from '../components/Shell';
import { Badge, Card, EmptyState, ErrorBlock, LoadingBlock, Pagination, StateBadge, Table, Tabs, Td, Th, Tr, cx } from '../components/ui';

/**
 * ADR-150 (master brief Phase 8) — «سوابق من»: the tasks one has, finished and handed on, the projects one took
 * part in, one's notes, uploaded files, and every change and step, read off the records and the audit trail.
 * What is now out of one's reach is listed by when, without its words. `?for=` reads a colleague's, for those
 * who see that colleague's records.
 */
type Section = 'tasks' | 'projects' | 'notes' | 'files' | 'changes';
interface Summary {
  person: { id: string; fullName: string }; self: boolean;
  counts: { tasks: number; tasksOpen: number; tasksDone: number; tasksPast: number; projects: number; notes: number; files: number; changes: number; steps: number };
}
interface Page<T> { total: number; page: number; pageSize: number; items: T[] }
interface TaskRow {
  id: string | null; code: string | null; title: string | null; state: string | null; dueDate: string | null; closedAt: string | null; updatedAt: string;
  project: { id: string; code: string; name: string } | null; assignee: { id: string; fullName: string } | null;
  role: 'ASSIGNEE' | 'MEMBER' | 'PAST'; handedAt: string | null; hidden: boolean;
}
interface ProjectRow { id: string; code: string; name: string; state: string; plannedEnd: string | null; updatedAt: string; company: { legalName: string } | null; account: boolean; tasks: number }
interface NoteRow { id: string; at: string; entityType: string; entityId: string | null; name: string | null; body: string | null; hidden: boolean }
interface FileRow {
  id: string; at: string; fileName: string | null; mimeType: string | null; sizeBytes: number | null; version: number | null; confidential: boolean;
  on: { entityType: string; entityId: string } | null; onName: string | null; hidden: boolean;
}
interface ChangeRow {
  id: string; at: string; action: string; entityType: string; entityId: string | null; name: string | null; fields: string[];
  from: string | null; to: string | null; reason: string | null; hidden: boolean;
}

/** Where a record of each kind opens. */
const PATHS: Record<string, string> = {
  project: '/projects', task: '/tasks', company: '/companies', opportunity: '/opportunities', brief: '/briefs', proposal: '/proposals',
  contract: '/contracts', workOrder: '/work-orders', changeRequest: '/changes', booking: '/bookings',
};
const KINDS: Record<string, string> = {
  project: tr('پروژه'), task: tr('وظیفه'), company: tr('مشتری'), contact: tr('مخاطب'), lead: tr('سرنخ'), opportunity: tr('فرصت فروش'),
  brief: tr('بریف'), proposal: tr('پروپوزال'), contract: tr('قرارداد'), invoice: tr('فاکتور'), payment: tr('پرداخت'), workOrder: tr('سفارش کار'),
  deliverable: tr('تحویل‌دادنی'), changeRequest: tr('درخواست تغییر'), meeting: tr('جلسه'), booking: tr('رزرو'), document: tr('فایل'),
};
const kindOf = (k: string) => KINDS[k] ?? k;
const RecordLink = ({ kind, id, name }: { kind: string; id: string | null; name: string | null }) => {
  const label = name ?? tr('مورد حذف‌شده یا نامشخص');
  return id && PATHS[kind] ? <Link to={`${PATHS[kind]}/${id}`} className="text-brand-700 hover:underline">{label}</Link> : <span>{label}</span>;
};
const Gone = () => <span className="text-ink-500">{tr('روی رکوردی که دیگر در دسترس شما نیست')}</span>;
const n = (v: number) => localDigits(String(v));

export default function MyHistory() {
  const [params, setParams] = useSearchParams();
  const forId = params.get('for') ?? '';
  const section = (params.get('section') as Section) || 'tasks';
  const which = params.get('which') ?? '';
  const page = Number(params.get('page')) || 1;
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    if (!('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
  };
  const forQ = forId ? { for: forId } : {};
  const sum = useQuery<Summary>({ queryKey: ['/me/history', forId], queryFn: () => apiGet('/me/history', forQ) });
  const list = useQuery<Page<unknown>>({
    queryKey: ['/me/history', forId, section, which, page],
    queryFn: () => apiGet(`/me/history/${section}`, { ...forQ, page: String(page), ...(which ? { which } : {}) }),
  });
  const c = sum.data?.counts;
  const tabs = [
    { key: 'tasks', label: tr('وظایف'), count: c?.tasks },
    { key: 'projects', label: tr('پروژه‌ها'), count: c?.projects },
    { key: 'notes', label: tr('یادداشت‌ها'), count: c?.notes },
    { key: 'files', label: tr('فایل‌ها'), count: c?.files },
    { key: 'changes', label: tr('تغییرها و مراحل'), count: c?.changes },
  ];

  return (
    <>
      <PageHeader
        title={sum.data && !sum.data.self ? tr('سوابق {0}', sum.data.person.fullName) : tr('سوابق من')}
        subtitle={tr('هر کاری که کرده‌اید، از روی خود رکوردها و تاریخچه — چیزی پاک نمی‌شود؛ آنچه دیگر در دسترس شما نیست فقط با تاریخش می‌آید.')}
      />
      <PageBody className="space-y-4">
        {sum.error ? <ErrorBlock error={sum.error} /> : c && (
          <div data-tour="history-counts" data-testid="history-counts" className="flex flex-wrap gap-2 text-xs">
            <Badge tone="info">{tr('وظیفهٔ باز: {0}', n(c.tasksOpen))}</Badge>
            <Badge tone="success">{tr('انجام‌شده: {0}', n(c.tasksDone))}</Badge>
            <Badge tone="neutral">{tr('سپرده‌شده به دیگران: {0}', n(c.tasksPast))}</Badge>
            <Badge tone="neutral">{tr('مرحله‌هایی که پیش برده‌اید: {0}', n(c.steps))}</Badge>
          </div>
        )}
        <Card>
          <div data-tour="history-tabs"><Tabs tabs={tabs} active={section} onChange={(k) => set({ section: k, which: '' })} /></div>
          {section === 'tasks' && (
            <Filter value={which} onChange={(v) => set({ which: v })} options={[
              ['', tr('همه')], ['open', tr('باز')], ['done', tr('انجام‌شده')], ['past', tr('سپرده‌شده به دیگران')],
            ]} />
          )}
          {section === 'changes' && (
            <Filter value={which} onChange={(v) => set({ which: v })} options={[['', tr('همهٔ تغییرها')], ['steps', tr('فقط مرحله‌ها')]]} />
          )}
          {list.isLoading ? <LoadingBlock /> : list.error ? <ErrorBlock error={list.error} onRetry={() => void list.refetch()} /> : list.data && (
            <>
              {!list.data.items.length ? <EmptyState title={tr('چیزی در این بخش نیست')} /> : (
                <div data-testid="history-list">
                  {section === 'tasks' && <Tasks rows={list.data.items as TaskRow[]} />}
                  {section === 'projects' && <Projects rows={list.data.items as ProjectRow[]} />}
                  {section === 'notes' && <Notes rows={list.data.items as NoteRow[]} />}
                  {section === 'files' && <Files rows={list.data.items as FileRow[]} />}
                  {section === 'changes' && <Changes rows={list.data.items as ChangeRow[]} />}
                </div>
              )}
              <Pagination page={list.data.page} total={list.data.total} pageCount={Math.ceil(list.data.total / list.data.pageSize)} onChange={(p) => set({ page: String(p) })} />
            </>
          )}
        </Card>
      </PageBody>
    </>
  );
}

function Filter({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="flex flex-wrap gap-1.5 border-b border-ink-100 px-4 py-2.5" role="group">
      {options.map(([v, label]) => (
        <button key={v || 'all'} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={cx('rounded-full px-3 py-1 text-xs ring-1 ring-inset', value === v ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-700 ring-ink-200')}>
          {label}
        </button>
      ))}
    </div>
  );
}

const ROLE: Record<TaskRow['role'], string> = { ASSIGNEE: tr('مسئول'), MEMBER: tr('همکار در وظیفه'), PAST: tr('سپرده‌شده به دیگری') };

function Tasks({ rows }: { rows: TaskRow[] }) {
  return (
    <Table>
      <thead className="bg-ink-50/60"><tr><Th>{tr('وظیفه')}</Th><Th>{tr('نقش شما')}</Th><Th>{tr('وضعیت')}</Th><Th>{tr('مهلت / پایان')}</Th></tr></thead>
      <tbody>
        {rows.map((t, i) => (
          <Tr key={t.id ?? `h${i}`}>
            <Td>
              {t.hidden ? <Gone /> : <>
                <Link to={`/tasks/${t.id}`} className="font-medium text-ink-800 hover:underline">{t.title}</Link>
                {t.project && <div className="text-xs text-ink-500"><Link to={`/projects/${t.project.id}`} className="hover:underline">{t.project.code} — {t.project.name}</Link></div>}
              </>}
            </Td>
            <Td className="text-xs">
              {ROLE[t.role]}
              {t.role === 'PAST' && t.handedAt && <p className="text-ink-500">{formatDate(t.handedAt)}{t.assignee ? ` · ${tr('اکنون با {0}', t.assignee.fullName)}` : ''}</p>}
            </Td>
            <Td>{t.state ? <StateBadge state={t.state} /> : '—'}</Td>
            <Td className="text-xs">{t.closedAt ? formatDate(t.closedAt) : t.dueDate ? formatDate(t.dueDate) : '—'}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

function Projects({ rows }: { rows: ProjectRow[] }) {
  return (
    <Table>
      <thead className="bg-ink-50/60"><tr><Th>{tr('پروژه')}</Th><Th>{tr('نقش شما')}</Th><Th>{tr('وضعیت')}</Th><Th>{tr('پایان')}</Th></tr></thead>
      <tbody>
        {rows.map((p) => (
          <Tr key={p.id}>
            <Td>
              <Link to={`/projects/${p.id}`} className="font-medium text-ink-800 hover:underline">{p.name}</Link>
              <div className="text-xs text-ink-500">{p.code}{p.company ? ` · ${p.company.legalName}` : ''}</div>
            </Td>
            <Td className="text-xs">{[p.account ? tr('اکانت پروژه') : null, p.tasks ? tr('{0} وظیفه', n(p.tasks)) : null].filter(Boolean).join(' · ') || tr('مشارکت')}</Td>
            <Td><StateBadge state={p.state} /></Td>
            <Td className="text-xs">{p.plannedEnd ? formatDate(p.plannedEnd) : '—'}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

function Notes({ rows }: { rows: NoteRow[] }) {
  return (
    <ul className="divide-y divide-ink-100">
      {rows.map((r) => (
        <li key={r.id} className="px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
            <span>{r.hidden ? <Gone /> : <>{kindOf(r.entityType)}: <RecordLink kind={r.entityType} id={r.entityId} name={r.name} /></>}</span>
            <span title={formatDateTime(r.at)}>{formatRelative(r.at)}</span>
          </div>
          {r.body && <p className="mt-1 whitespace-pre-line text-sm text-ink-800">{r.body}</p>}
        </li>
      ))}
    </ul>
  );
}

const size = (b: number | null) => (b == null ? '' : b >= 1_048_576 ? tr('{0} مگابایت', localDigits((b / 1_048_576).toFixed(1))) : tr('{0} کیلوبایت', localDigits(String(Math.max(1, Math.round(b / 1024))))));

function Files({ rows }: { rows: FileRow[] }) {
  return (
    <Table>
      <thead className="bg-ink-50/60"><tr><Th>{tr('فایل')}</Th><Th>{tr('روی')}</Th><Th>{tr('زمان')}</Th></tr></thead>
      <tbody>
        {rows.map((f) => (
          <Tr key={f.id}>
            <Td>
              {f.hidden ? <Gone /> : (
                <button type="button" className="text-start text-sm font-medium text-brand-700 hover:underline" onClick={() => void downloadFile(`/documents/${f.id}/download`, f.fileName ?? 'file')}>
                  {f.fileName}
                </button>
              )}
              <div className="text-xs text-ink-500">
                {[size(f.sizeBytes), f.version && f.version > 1 ? tr('نسخهٔ {0}', n(f.version)) : null].filter(Boolean).join(' · ')}
                {f.confidential && <Badge tone="warning" className="ms-1">{tr('محرمانه')}</Badge>}
              </div>
            </Td>
            <Td className="text-xs">{f.on ? <>{kindOf(f.on.entityType)}: <RecordLink kind={f.on.entityType} id={f.on.entityId} name={f.onName} /></> : '—'}</Td>
            <Td className="text-xs" title={formatDateTime(f.at)}>{formatRelative(f.at)}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

function Changes({ rows }: { rows: ChangeRow[] }) {
  return (
    <ul className="divide-y divide-ink-100">
      {rows.map((r) => (
        <li key={r.id} className="px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <Badge tone={r.action === 'STATE_TRANSITION' ? 'info' : r.action === 'DELETE' ? 'danger' : 'neutral'}>{ACTION_LABELS[r.action] ?? r.action}</Badge>{' '}
              {r.hidden ? <Gone /> : <>{kindOf(r.entityType)}: <RecordLink kind={r.entityType} id={r.entityId} name={r.name} /></>}
            </span>
            <span className="text-xs text-ink-500" title={formatDateTime(r.at)}>{formatRelative(r.at)}</span>
          </div>
          {!r.hidden && r.from && r.to && <p className="mt-1 text-xs text-ink-600">{trx(stateLabelFa(r.from))} {flow()} {trx(stateLabelFa(r.to))}</p>}
          {!r.hidden && r.fields.length > 0 && <p className="mt-1 text-xs text-ink-600">{tr('فیلدها: {0}', r.fields.map(fieldLabel).join('، '))}</p>}
          {!r.hidden && r.reason && <p className="mt-1 text-xs text-ink-600">{tr('دلیل: {0}', r.reason)}</p>}
        </li>
      ))}
    </ul>
  );
}
