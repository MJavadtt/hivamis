import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ACCEPTANCE_LABELS, TASK_EVENT_LABELS, TASK_NOTICE_RULES, TASK_STAGE_LABELS, type AcceptanceState, type TaskStage } from '@hiva/contracts';
import { apiGet, apiPost } from '../lib/api';
import { useMaybeAuth } from '../lib/auth';
import { formatDate, formatDateTime, localDigits } from '../lib/format';
import { tr, trx } from '../i18n';
import { Badge, Card, DescRow, ErrorBlock, LoadingBlock, cx } from './ui';

/**
 * ADR-153 — a task's accountability record: who it was given to, when they saw it, took it on, started, handed it
 * in, and what came of it. Everyone who sees the task reads the same record, the person it is with included.
 */
export interface TaskMetricsView {
  stage: TaskStage; acceptance: AcceptanceState | null; assignedAt: string | null; deliveredAt: string | null; firstViewedAt: string | null; viewKnown: boolean;
  acceptedAt: string | null; startedAt: string | null; submittedAt: string | null; reviewStartedAt: string | null; approvedAt: string | null; completedAt: string | null;
  returns: number; reassignments: number; waitingMinutes: number; progressMinutes: number; reviewMinutes: number;
  completionMinutes: number | null; delayMinutes: number | null; overdue: boolean;
}
interface Event {
  id: string; kind: string; source: 'USER' | 'SYSTEM'; at: string; actor: string | null; assignee: string | null; previousAssignee: string | null;
  note: string | null; from?: string | null; to?: string | null; rule?: string; told?: string | null; backfilled: boolean;
}
interface Timeline { metrics: TaskMetricsView & { assignedBy: string | null; firstViewedBy: string | null }; events: Event[] }

/** A length of time as people say it. */
export function duration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return '—';
  if (minutes < 60) return tr('{0} دقیقه', localDigits(minutes));
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? tr('{0} ساعت و {1} دقیقه', localDigits(hours), localDigits(minutes % 60)) : tr('{0} ساعت', localDigits(hours));
  const days = Math.floor(hours / 24);
  return hours % 24 ? tr('{0} روز و {1} ساعت', localDigits(days), localDigits(hours % 24)) : tr('{0} روز', localDigits(days));
}

export const stageTone = (s: TaskStage) =>
  s === 'APPROVED' || s === 'COMPLETED' ? 'success' as const : s === 'REVISION_REQUIRED' || s === 'BLOCKED' || s === 'CLARIFICATION' ? 'warning' as const
    : s === 'IN_PROGRESS' || s === 'SUBMITTED' || s === 'UNDER_REVIEW' || s === 'ACCEPTED' ? 'progress' as const : 'neutral' as const;

function detail(e: Event): string {
  if (e.kind === 'REASSIGNED') return tr('از {0} به {1}', e.previousAssignee ?? '—', e.assignee ?? '—');
  if (e.kind === 'ASSIGNED') return e.assignee ? tr('به {0}', e.assignee) : '';
  if (e.kind === 'DEADLINE_CHANGED') return tr('از {0} به {1}', e.from ? formatDate(e.from) : tr('بدون تاریخ'), e.to ? formatDate(e.to) : tr('بدون تاریخ'));
  if (e.rule) return [trx(TASK_NOTICE_RULES.find((r) => r.code === e.rule)?.labelFa), e.told ? tr('به {0}', e.told) : ''].filter(Boolean).join(' — ');
  return '';
}

export function TaskTimeline({ task }: { task: { id: string; assigneeId: string | null; state: string } }) {
  const auth = useMaybeAuth();
  const qc = useQueryClient();
  const key = [`/tasks/${task.id}/timeline`];
  const q = useQuery<Timeline>({ queryKey: key, queryFn: () => apiGet(`/tasks/${task.id}/timeline`) });
  const mine = !!auth?.user && auth.user.id === task.assigneeId;
  const told = useRef('');
  // The first sight of the work by the person it is with — once the page is really in front of them, not
  // when a tab loads behind another. The server keeps the first one only, and it accepts nothing on their behalf.
  useEffect(() => {
    const round = `${task.id}:${task.assigneeId}`;
    if (!auth?.user || told.current === round) return undefined;
    const seen = () => {
      if (document.visibilityState !== 'visible' || told.current === round) return;
      told.current = round;
      void apiPost<{ recorded: boolean }>(`/tasks/${task.id}/viewed`, {})
        .then((r) => { if (r?.recorded) void qc.invalidateQueries({ queryKey: [`/tasks/${task.id}/timeline`] }); })
        .catch(() => undefined);
    };
    const timer = setTimeout(seen, 1000);
    document.addEventListener('visibilitychange', seen);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', seen); };
  }, [auth?.user, qc, task.id, task.assigneeId]);

  const m = q.data?.metrics;
  return (
    <Card title={tr('مسیر وظیفه')} subtitle={tr('چه کسی، کی، چه کرد — این سابقه تغییر نمی‌کند')} action={m && <Badge tone={stageTone(m.stage)}>{trx(TASK_STAGE_LABELS[m.stage])}</Badge>}>
      {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorBlock error={q.error} onRetry={() => void q.refetch()} /> : !m || !q.data ? null : (
        <div data-testid="task-timeline" data-tour="task-timeline">
          <dl className="grid px-4 py-1 sm:grid-cols-2 sm:gap-x-6">
            <DescRow label={tr('سپرده شد')}>{m.assignedAt ? formatDateTime(m.assignedAt) : '—'}{m.assignedBy && <span className="block text-xs text-ink-500">{m.assignedBy}</span>}</DescRow>
            <DescRow label={tr('نخستین دیدن')}>{m.firstViewedAt ? formatDateTime(m.firstViewedAt) : m.viewKnown ? tr('هنوز دیده نشده') : tr('پیش از ثبت دیدن‌ها')}</DescRow>
            <DescRow label={tr('پذیرش')}>{m.acceptedAt ? formatDateTime(m.acceptedAt) : m.acceptance ? trx(ACCEPTANCE_LABELS[m.acceptance]) : '—'}</DescRow>
            <DescRow label={tr('شروع کار')}>{m.startedAt ? formatDateTime(m.startedAt) : '—'}</DescRow>
            <DescRow label={tr('انتظار پذیرش')}>{duration(m.waitingMinutes)}</DescRow>
            <DescRow label={tr('زمان انجام')}>{duration(m.progressMinutes)}</DescRow>
            <DescRow label={tr('انتظار بررسی')}>{duration(m.reviewMinutes)}</DescRow>
            <DescRow label={tr('تأخیر')}><span className={m.delayMinutes ? 'text-rose-700' : undefined}>{m.delayMinutes === null ? '—' : m.delayMinutes ? duration(m.delayMinutes) : tr('ندارد')}</span></DescRow>
          </dl>
          <ol className="max-h-96 space-y-0 overflow-y-auto border-t border-ink-100 px-4 py-3">
            {q.data.events.map((e) => (
              <li key={e.id} data-testid="task-event" className="relative border-s border-ink-200 pb-3 ps-4 last:pb-0">
                <span aria-hidden className={cx('absolute -start-[5px] top-1.5 size-2.5 rounded-full', e.source === 'SYSTEM' ? 'bg-ink-300' : 'bg-brand-500')} />
                <p className="text-sm text-ink-800">{trx(TASK_EVENT_LABELS[e.kind] ?? TASK_EVENT_LABELS.MOVED)}{detail(e) && <span className="text-ink-600"> — {detail(e)}</span>}</p>
                <p className="text-xs text-ink-500">{e.source === 'SYSTEM' ? tr('سامانه') : e.actor ?? '—'} · {formatDateTime(e.at)}{e.backfilled && ` · ${tr('از سوابق پیشین')}`}</p>
                {e.note && <p className="mt-0.5 whitespace-pre-line text-xs leading-5 text-ink-700">{trx(e.note)}</p>}
              </li>
            ))}
          </ol>
          {mine && <p className="border-t border-ink-100 px-4 py-2 text-xs text-ink-500">{tr('نخستین بار که این صفحه را دیدید هم ثبت شده است. دیدن، پذیرفتن نیست؛ پذیرش را خودتان با دکمه اعلام می‌کنید.')}</p>}
        </div>
      )}
    </Card>
  );
}
