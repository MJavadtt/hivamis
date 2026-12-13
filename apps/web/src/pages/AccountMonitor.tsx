import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../lib/api';
import { fallbackInterval, useLiveStatus } from '../lib/live';
import { formatDate, formatRelative, localDigits } from '../lib/format';
import type { Transition } from '../lib/plain';
import { tr } from '../i18n';
import { PageBody, PageHeader } from '../components/Shell';
import { WorkflowActions } from '../components/common';
import {
  Badge, Button, Card, EmptyState, ErrorBlock, Field, LoadingBlock, Modal, ProgressBar, Select, StateBadge, Table, Td, Textarea, Th, Tr, cx, useToast,
} from '../components/ui';

/**
 * ADR-149 (master brief Phase 9) — the account team's live watch over its projects' work: who has each open
 * task, what is late or held up, when anyone last touched it, and a word to the person on it — a request for
 * news, a note, or handing it to someone else. Kept current by the live stream: any move re-reads the page.
 */
interface Person { id: string; fullName: string }
interface MonitorTask {
  id: string; code: string; title: string; state: string; priority: string; dueDate: string | null;
  project: { id: string; code: string; name: string }; assignee: Person | null;
  overdue: boolean; issue: boolean; waitingReview: boolean; quiet: boolean; lastActivityAt: string;
  request: { id: string; at: string; by: string; message: string | null } | null;
  availableTransitions: Transition[];
}
interface MonitorProject {
  id: string; code: string; name: string; state: string; plannedEnd: string | null; owner: Person;
  progress: { done: number; total: number; percent: number | null };
  open: number; overdue: number; issues: number; late: boolean; lastActivityAt: string | null;
}
interface MonitorPerson extends Person { open: number; overdue: number; issues: number; quiet: number; waiting: number }
export interface Monitor {
  at: string;
  /** Past the server's ceilings (500 open projects, 20,000 open tasks): the most recently touched are counted. */
  limited?: boolean;
  totals: { projects: number; open: number; overdue: number; issues: number; waitingReview: number; quiet: number; unanswered: number; unassigned: number };
  projects: MonitorProject[]; tasks: MonitorTask[]; people: MonitorPerson[];
}

const n = (v: number) => localDigits(String(v));

export default function AccountMonitor() {
  const [userId, setUserId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [only, setOnly] = useState<'' | 'overdue' | 'issue' | 'quiet' | 'waiting'>('');
  const [asking, setAsking] = useState<MonitorTask | null>(null);
  const [noting, setNoting] = useState<MonitorTask | null>(null);
  const live = useLiveStatus();
  const q = useQuery<Monitor>({
    queryKey: ['/account-monitor', userId, projectId],
    queryFn: () => apiGet('/account-monitor', { ...(userId ? { userId } : {}), ...(projectId ? { projectId } : {}) }),
    refetchInterval: fallbackInterval(live),
  });
  // The pickers keep every person and project of the unfiltered view.
  const all = useQuery<Monitor>({ queryKey: ['/account-monitor', '', ''], queryFn: () => apiGet('/account-monitor'), enabled: !!(userId || projectId) });
  const pick = (userId || projectId) ? all.data : q.data;
  const d = q.data;
  const person = pick?.people.find((p) => p.id === userId);
  const tasks = (d?.tasks ?? []).filter((t) => !only || (only === 'overdue' ? t.overdue : only === 'issue' ? t.issue : only === 'quiet' ? t.quiet : !!t.request));

  return (
    <>
      <PageHeader
        title={person ? tr('پایش کار {0}', person.fullName) : tr('پایش اکانت')}
        subtitle={tr('پروژه‌ها و وظایف باز، با اینکه هر کار دست کیست، چه چیز دیر یا گیر است، و پیگیری از همین‌جا')}
        badge={<Badge tone={live === 'live' ? 'success' : 'neutral'}>{live === 'live' ? tr('زنده') : tr('به‌روزرسانی دوره‌ای')}</Badge>}
      />
      <PageBody className="space-y-5">
        <Card>
          <div data-tour="monitor-filters" className="flex flex-wrap items-center gap-2 p-3">
            <div className="w-56">
              <Select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label={tr('همکار')}>
                <option value="">{tr('همهٔ همکاران')}</option>
                {pick?.people.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
              </Select>
            </div>
            <div className="w-64">
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label={tr('پروژه')}>
                <option value="">{tr('همهٔ پروژه‌ها')}</option>
                {pick?.projects.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
              </Select>
            </div>
            {(userId || projectId) && <Button variant="ghost" size="sm" onClick={() => { setUserId(''); setProjectId(''); }}>{tr('همه')}</Button>}
            {d && <span className="ms-auto text-xs text-ink-500">{tr('به‌روز: {0}', formatRelative(d.at))}</span>}
          </div>
          {d && (
            <div data-testid="monitor-totals" className="flex flex-wrap gap-2 border-t border-ink-100 p-3">
              <Chip label={tr('وظیفهٔ باز')} value={d.totals.open} active={!only} onClick={() => setOnly('')} />
              <Chip label={tr('دیرکرد')} value={d.totals.overdue} tone="danger" active={only === 'overdue'} onClick={() => setOnly('overdue')} />
              <Chip label={tr('گیر و ابهام')} value={d.totals.issues} tone="warning" active={only === 'issue'} onClick={() => setOnly('issue')} />
              <Chip label={tr('بی‌خبر بیش از ۳ روز')} value={d.totals.quiet} tone="warning" active={only === 'quiet'} onClick={() => setOnly('quiet')} />
              <Chip label={tr('منتظر پاسخ')} value={d.totals.unanswered} active={only === 'waiting'} onClick={() => setOnly('waiting')} />
              <span className="self-center text-xs text-ink-500">
                {tr('در انتظار بررسی: {0} · بی‌مسئول: {1}', n(d.totals.waitingReview), n(d.totals.unassigned))}
              </span>
              {d.limited && <span className="self-center text-xs text-amber-800">{tr('کار باز بیش از اندازهٔ این صفحه است؛ شمارش‌ها پروژه‌هایی را می‌گیرند که تازه‌تر کار شده‌اند. یک همکار یا پروژه را بگزینید.')}</span>}
            </div>
          )}
        </Card>

        {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorBlock error={q.error} onRetry={() => void q.refetch()} /> : !d ? null : (
          <>
            <Card title={tr('وظایف باز')} subtitle={tr('اول دیرکردها، بعد کارهای گیر، بعد کارهای بی‌خبر')}>
              {!tasks.length ? <EmptyState title={tr('وظیفهٔ بازی در این نما نیست')} /> : (
                <Table>
                  <thead className="bg-ink-50/60"><tr>
                    <Th>{tr('وظیفه')}</Th><Th>{tr('مسئول')}</Th><Th>{tr('وضعیت')}</Th><Th>{tr('مهلت')}</Th><Th>{tr('آخرین کار روی آن')}</Th><Th>{tr('پیگیری')}</Th>
                  </tr></thead>
                  <tbody data-testid="monitor-tasks">
                    {tasks.map((t) => (
                      <Tr key={t.id}>
                        <Td>
                          <Link to={`/tasks/${t.id}`} className="font-medium text-ink-800 hover:underline">{t.title}</Link>
                          <div className="text-xs text-ink-500"><Link to={`/projects/${t.project.id}`} className="hover:underline">{t.project.code} — {t.project.name}</Link></div>
                        </Td>
                        <Td>
                          {t.assignee
                            ? <button type="button" className="text-sm text-brand-700 hover:underline" onClick={() => setUserId(t.assignee!.id)}>{t.assignee.fullName}</button>
                            : <span className="text-sm text-rose-700">{tr('بی‌مسئول')}</span>}
                        </Td>
                        <Td><StateBadge state={t.state} /></Td>
                        <Td className={cx('text-xs', t.overdue && 'font-medium text-rose-700')}>
                          {t.dueDate ? <>{formatDate(t.dueDate)}<p className="text-ink-500">{formatRelative(t.dueDate)}</p></> : '—'}
                        </Td>
                        <Td className={cx('text-xs', t.quiet ? 'text-amber-800' : 'text-ink-600')}>{formatRelative(t.lastActivityAt)}</Td>
                        <Td>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {t.request
                              ? <Badge tone="warning">{tr('منتظر پاسخ از {0}', formatRelative(t.request.at))}</Badge>
                              : t.assignee && <Button size="sm" variant="ghost" onClick={() => setAsking(t)}>{tr('درخواست به‌روزرسانی')}</Button>}
                            <Button size="sm" variant="ghost" onClick={() => setNoting(t)}>{tr('یادداشت')}</Button>
                            <WorkflowActions entity="task" id={t.id} transitions={t.availableTransitions} onDone={() => void q.refetch()} />
                          </div>
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>

            <div className="grid gap-5 xl:grid-cols-5">
              <Card title={tr('پروژه‌ها')} className="xl:col-span-3">
                {!d.projects.length ? <EmptyState title={tr('پروژهٔ بازی نیست')} /> : (
                  <Table>
                    <thead className="bg-ink-50/60"><tr><Th>{tr('پروژه')}</Th><Th>{tr('پیشرفت')}</Th><Th>{tr('باز / دیر / گیر')}</Th><Th>{tr('پایان')}</Th></tr></thead>
                    <tbody data-testid="monitor-projects">
                      {d.projects.map((p) => (
                        <Tr key={p.id}>
                          <Td>
                            <button type="button" className="text-start text-sm font-medium text-ink-800 hover:underline" onClick={() => setProjectId(p.id)}>{p.name}</button>
                            <div className="text-xs text-ink-500">{p.code} · {p.owner.fullName}</div>
                          </Td>
                          <Td className="w-40">
                            {p.progress.percent == null ? <span className="text-xs text-ink-500">{tr('بی‌وظیفه')}</span> : (
                              <><ProgressBar value={p.progress.percent} tone={p.progress.percent === 100 ? 'success' : 'progress'} />
                                <span className="text-xs text-ink-500">{tr('{0} از {1}', n(p.progress.done), n(p.progress.total))}</span></>
                            )}
                          </Td>
                          <Td className="text-sm nums">{n(p.open)} / <span className={p.overdue ? 'text-rose-700' : ''}>{n(p.overdue)}</span> / <span className={p.issues ? 'text-amber-800' : ''}>{n(p.issues)}</span></Td>
                          <Td className={cx('text-xs', p.late && 'font-medium text-rose-700')}>{p.plannedEnd ? formatDate(p.plannedEnd) : '—'}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </Card>
              <Card title={tr('همکاران')} subtitle={tr('روی نام بزنید تا کار همان فرد را ببینید')} className="xl:col-span-2">
                {!d.people.length ? <EmptyState title={tr('کسی کار باز ندارد')} /> : (
                  <ul data-testid="monitor-people" className="divide-y divide-ink-100">
                    {d.people.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                        <button type="button" className="text-sm font-medium text-brand-700 hover:underline" onClick={() => setUserId(p.id)}>{p.fullName}</button>
                        <span className="text-xs text-ink-600">
                          {tr('{0} باز', n(p.open))}
                          {p.overdue > 0 && <span className="text-rose-700"> · {tr('{0} دیر', n(p.overdue))}</span>}
                          {p.issues > 0 && <span className="text-amber-800"> · {tr('{0} گیر', n(p.issues))}</span>}
                          {p.waiting > 0 && <span> · {tr('{0} منتظر پاسخ', n(p.waiting))}</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </>
        )}
      </PageBody>
      {asking && <RequestUpdate task={asking} onClose={() => setAsking(null)} />}
      {noting && <FollowUpNote task={noting} onClose={() => setNoting(null)} />}
    </>
  );
}

function Chip({ label, value, tone, active, onClick }: { label: string; value: number; tone?: 'danger' | 'warning'; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={cx('rounded-full px-3 py-1 text-xs ring-1 ring-inset', active ? 'bg-brand-600 text-white ring-brand-600'
        : value && tone === 'danger' ? 'bg-rose-50 text-rose-800 ring-rose-200' : value && tone === 'warning' ? 'bg-amber-50 text-amber-900 ring-amber-200' : 'bg-white text-ink-700 ring-ink-200')}>
      {label}: <span className="nums font-semibold">{n(value)}</span>
    </button>
  );
}

/** Ask the person on the task for news; they are told at once, and you when they answer. */
function RequestUpdate({ task, onClose }: { task: MonitorTask; onClose: () => void }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const send = async () => {
    setBusy(true);
    try {
      await apiPost(`/tasks/${task.id}/request-update`, message.trim() ? { message: message.trim() } : {});
      toast(tr('درخواست به {0} رسید.', task.assignee?.fullName ?? ''));
      await qc.invalidateQueries({ queryKey: ['/account-monitor'] });
      onClose();
    } catch (e: any) { toast(e?.message ?? tr('فرستاده نشد.'), 'danger'); } finally { setBusy(false); }
  };
  return (
    <Modal open title={tr('درخواست به‌روزرسانی: {0}', task.title)} onClose={onClose} draftKey={`request-update:${task.id}`}
      footer={<><Button variant="ghost" onClick={onClose}>{tr('انصراف')}</Button><Button variant="primary" loading={busy} onClick={() => void send()}>{tr('فرستادن')}</Button></>}>
      <p className="mb-3 text-sm text-ink-700">{tr('{0} همین حالا خبردار می‌شود. وقتی یادداشتی بنویسد یا وضعیت را تغییر دهد، به شما خبر داده می‌شود.', task.assignee?.fullName ?? '')}</p>
      <Field label={tr('پیام (اختیاری)')} hint={tr('اگر بنویسید، روی وظیفه هم به‌عنوان یادداشت می‌ماند.')}>
        <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={500} aria-label={tr('پیام')} />
      </Field>
    </Modal>
  );
}

/** A follow-up note on the task, for everyone on it. */
function FollowUpNote({ task, onClose }: { task: MonitorTask; onClose: () => void }) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const send = async () => {
    setBusy(true);
    try {
      await apiPost(`/tasks/${task.id}/comments`, { body: body.trim() });
      toast(tr('یادداشت روی وظیفه نوشته شد.'));
      await qc.invalidateQueries({ queryKey: ['/account-monitor'] });
      onClose();
    } catch (e: any) { toast(e?.message ?? tr('فرستاده نشد.'), 'danger'); } finally { setBusy(false); }
  };
  return (
    <Modal open title={tr('یادداشت پیگیری: {0}', task.title)} onClose={onClose} draftKey={`follow-up:${task.id}`}
      footer={<><Button variant="ghost" onClick={onClose}>{tr('انصراف')}</Button><Button variant="primary" loading={busy} disabled={!body.trim()} onClick={() => void send()}>{tr('نوشتن')}</Button></>}>
      <Field label={tr('یادداشت')} required>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} aria-label={tr('یادداشت')} />
      </Field>
    </Modal>
  );
}
