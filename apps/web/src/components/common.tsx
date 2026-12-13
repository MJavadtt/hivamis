import { useState, type ReactNode } from 'react';
import { sendOrQueue } from '../lib/sync';
import { Freshness } from './Freshness';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../lib/api';
import { WORKFLOWS, stateLabelFa } from '@hiva/contracts';
import { useList, type Transition } from '../hooks/queries';
import { useAuth, useSystemAdmin } from '../lib/auth';
import {
  Button, Card, EmptyState, ErrorBlock, Input, LoadingBlock, Modal, Pagination, Select,
  StateBadge, Table, Td, Textarea, Th, Tr, useToast, cx, Field, IconSearch, IconRefresh,
} from './ui';
import { formatRelative, localDigits } from '../lib/format';
import { AssigneePicker } from './AssigneePicker';
import { EditRecordButton, QuickCreateButton, RECORD_KINDS } from './QuickCreate';
import { flow, loc, tr, trx } from '../i18n';
import { StepBackBar } from './StepBack';
import { ListFilters, activeFilterCount, useListFilters } from './ListFilters';

/* ── Workflow action bar ───────────────────────────────────────────────── */

/**
 * Renders exactly the transitions the API says this user may perform right now.
 * The available-action list is computed server-side from the workflow definition plus the
 * caller's permissions, so the UI can never offer a move the engine would reject on authority.
 */
/** Moves a person may make with no connection, queued until there is one (audit F-7). */
const OFFLINE_MOVES = new Set(['task.submit']);

export function WorkflowActions({
  entity, id, transitions, onDone, size = 'sm', minimal,
}: {
  entity: string;
  id: string;
  transitions: Transition[] | undefined;
  onDone?: () => void;
  size?: 'sm' | 'md';
  /**
   * Only these moves, as buttons — on a work card, where the record's own page holds the rest: no
   * direct state change, no edit, no prerequisites list (a missing one still marks its button).
   */
  minimal?: boolean;
}) {
  const [pending, setPending] = useState<Transition | null>(null);
  const [reason, setReason] = useState('');
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiving, setWaiving] = useState<{ action: string; guard: string; labelFa: string } | null>(null);
  const [waiverReason, setWaiverReason] = useState('');
  const qc = useQueryClient();
  const toast = useToast();
  const { can } = useAuth();
  // The system administrator acts past the process's rules (the owner's instruction, 2026-10-28): a
  // missing prerequisite is said, not obeyed; a reason is welcome, not required; any state is a click away.
  const systemAdmin = useSystemAdmin();
  const [forcing, setForcing] = useState(false);
  const [toState, setToState] = useState('');

  // "Why can't I?" before the click. Every guard's verdict for every action offered, so a
  // blocked move shows what is missing instead of a 422 after the attempt.
  const { data: preflight } = useQuery<{ transitions: PreflightEntry[] }>({
    queryKey: [`/workflow/${entity}/${id}/preflight`],
    queryFn: () => apiGet(`/workflow/${entity}/${id}/preflight`),
    enabled: !!transitions?.length,
  });
  const checksFor = (action: string) =>
    preflight?.transitions?.find((t) => t.action === action)?.checks ?? [];
  const blocked = (transitions ?? []).filter((t) => checksFor(t.action).some((c) => !c.ok));

  // The way back stays on a record's own page even when no move forward is the caller's (ADR-128).
  if (!transitions?.length && (!systemAdmin || minimal)) return minimal ? null : <StepBackBar entity={entity} id={id} onDone={onDone} />;

  const prompt = PAYLOAD_PROMPTS[`${entity}.${pending?.action ?? ''}`];
  const run = async (t: Transition, why?: string) => {
    setBusy(true);
    try {
      const p = PAYLOAD_PROMPTS[`${entity}.${t.action}`];
      const payload = p && extra.trim() !== '' ? { [p.key]: extra.trim() } : undefined;
      const body = { action: t.action, reason: why, ...(payload ? { payload } : {}) };
      // Handing a task in is the one move that may wait for the network (audit F-7): it is the
      // person's own, and its guards judge it when it arrives. Every other move needs the server now.
      let result: { toState?: string } | undefined;
      if (OFFLINE_MOVES.has(`${entity}.${t.action}`)) {
        const r = await sendOrQueue<{ toState?: string }>({ kind: 'submit', path: `/workflow/${entity}/${id}/transitions`, body, label: loc(t, 'label'), link: `/tasks/${id}` });
        if (r.queued) {
          toast(tr('بدون اتصال: «{0}» در صف ماند و با بازگشت شبکه انجام می‌شود.', t.labelFa));
          setPending(null);
          return;
        }
        result = r.result;
      } else {
        result = await apiPost<{ toState?: string }>(`/workflow/${entity}/${id}/transitions`, body);
      }
      // Name the state it landed in, not just the action taken — the engine returns it.
      toast(result?.toState
        ? tr('«{0}» انجام شد — وضعیت: {1}', t.labelFa, stateLabelFa(result.toState))
        : tr('«{0}» انجام شد.', t.labelFa));
      setPending(null);
      setReason('');
      setExtra('');
      await qc.invalidateQueries();
      onDone?.();
    } catch (e: any) {
      // A governance rejection names the Doc_H clause; show it rather than a generic failure.
      toast(e?.rule ? `${e.message} (${e.rule})` : (e?.message ?? tr('عملیات ناموفق بود.')), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div data-tour="workflow" className="flex flex-wrap gap-1.5">
        {(transitions ?? []).map((t) => {
          const failing = checksFor(t.action).filter((c) => !c.ok);
          return (
            <Button
              key={t.action}
              size={size}
              variant={destructive(t.action) ? 'danger' : primary(t.action) ? 'primary' : 'secondary'}
              onClick={() => (t.requiresReason || PAYLOAD_PROMPTS[`${entity}.${t.action}`] ? setPending(t) : void run(t))}
              disabled={busy}
              // Still clickable: the engine is the authority, and its 422 names the clause.
              // The marker just says the answer is already known — in colour, not by fading the label,
              // which fell below a readable contrast (audit UI-3).
              className={failing.length ? 'ring-1 ring-inset ring-rose-300' : undefined}
              title={failing.length ? failing.map((c) => trx(c.messageFa ?? c.labelFa)).join('\n') : undefined}
            >
              {loc(t, 'label')}
              {failing.length > 0 && (
                <span className="ms-1.5 rounded-full bg-rose-100 px-1.5 text-[12px] font-semibold text-rose-700" aria-label={tr('{0} پیش‌نیاز برقرار نیست', localDigits(failing.length))}>
                  {localDigits(failing.length)}
                </span>
              )}
            </Button>
          );
        })}
        {!minimal && systemAdmin && WORKFLOWS[entity] && (
          <Button size={size} variant="ghost" onClick={() => { setToState(''); setReason(''); setForcing(true); }}>{tr('تغییر مستقیم وضعیت')}</Button>
        )}
        {/* Every part of the record, the system administrator's to change (the owner's instruction, 2026-10-30). */}
        {!minimal && RECORD_KINDS.some((k) => k.key === entity) && <EditRecordButton path={RECORD_KINDS.find((k) => k.key === entity)!.path} id={id} />}
      </div>
      {!minimal && <StepBackBar entity={entity} id={id} onDone={onDone} />}

      {!minimal && blocked.length > 0 && (
        <div className="mt-2 space-y-2" data-testid="preflight">
          {systemAdmin && <p className="text-xs font-medium text-amber-800">{tr('شما مدیر سیستم هستید: این کارها بدون این پیش‌نیازها هم انجام می‌شود و با نام شما در سابقه می‌ماند.')}</p>}
          {blocked.map((t) => (
            <div key={t.action} className="rounded-lg bg-ink-50/60 px-3 py-2 text-xs">
              <p className="mb-1 font-medium text-ink-700">{tr('پیش‌نیازهای «{0}»', t.labelFa)}</p>
              <ul className="space-y-0.5">
                {[...checksFor(t.action)].sort((a, b) => Number(a.ok) - Number(b.ok)).map((c) => (
                  <li key={c.guard} className={cx('flex gap-1.5', c.ok ? 'text-emerald-700' : 'text-rose-700')}>
                    <span aria-hidden className="shrink-0">{c.ok ? '✓' : '✗'}</span>
                    <span className="min-w-0 flex-1">
                      {loc(c, 'label')}
                      {!c.ok && c.messageFa && <span className="text-ink-500"> — {loc(c, 'message')}</span>}
                      {c.waived && <span className="text-amber-700">{' '}{tr('— استثنا: {0}', c.waived.reason)}</span>}
                    </span>
                    {!c.ok && can('governance.waive') && (
                      <button type="button" className="shrink-0 text-[12.5px] text-brand-700 underline"
                        onClick={() => { setWaiving({ action: t.action, guard: c.guard, labelFa: c.labelFa }); setWaiverReason(''); }}>{tr('صدور استثنا')}</button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={!!pending}
        onClose={() => { setPending(null); setReason(''); }}
        title={trx(pending?.labelFa ?? '')}
        draftKey={`${entity}:${id}:${pending?.action}`}
        footer={
          <>
            <Button variant="ghost" onClick={() => { setPending(null); setReason(''); }}>{tr('انصراف')}</Button>
            <Button
              variant={destructive(pending?.action ?? '') ? 'danger' : 'primary'}
              loading={busy}
              disabled={(!!pending?.requiresReason && !systemAdmin && reason.trim().length < 3) || (!!prompt?.required && extra.trim() === '')}
              onClick={() => pending && void run(pending, pending.requiresReason ? reason.trim() || undefined : undefined)}
            >{tr('ثبت و ادامه')}</Button>
          </>
        }
      >
        {pending?.requiresReason && (
          <Field label={tr('دلیل')} required={!systemAdmin} hint={systemAdmin ? tr('برای مدیر سیستم اختیاری است؛ اگر بنویسید در سابقه می‌ماند.') : tr('ثبت دلیل برای این اقدام طبق قوانین حاکم بر فرآیند الزامی است.')}>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={4} autoFocus />
          </Field>
        )}
        {prompt && (
          <Field label={loc(prompt, 'label')} hint={loc(prompt, 'hint')} required={prompt.required}>
            {prompt.kind === 'assignee'
              ? <AssigneePicker taskId={id} value={extra} onChange={setExtra} excludeCurrent={pending?.action === 'reassign'} />
              : <Input type="number" inputMode="decimal" min={0} step={0.5} value={extra} onChange={(e) => setExtra(e.target.value)} aria-label={loc(prompt, 'label')} autoFocus={!pending?.requiresReason} />}
          </Field>
        )}
      </Modal>

      {/* Any state, straight — the system administrator's alone; written to the history as every move is. */}
      <Modal
        open={forcing}
        onClose={() => setForcing(false)}
        title={tr('تغییر مستقیم وضعیت')}
        draftKey={`${entity}:${id}:force`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setForcing(false)}>{tr('انصراف')}</Button>
            <Button variant="danger" loading={busy} disabled={!toState}
              onClick={async () => {
                setBusy(true);
                try {
                  await apiPost(`/workflow/${entity}/${id}/force`, { toState, reason: reason.trim() || undefined });
                  toast(tr('وضعیت مستقیم تغییر کرد — وضعیت: {0}', stateLabelFa(toState)));
                  setForcing(false); setReason('');
                  await qc.invalidateQueries();
                  onDone?.();
                } catch (e: any) {
                  toast(e?.message ?? tr('عملیات ناموفق بود.'), 'danger');
                } finally { setBusy(false); }
              }}>{tr('تغییر وضعیت')}</Button>
          </>
        }
      >
        <p className="mb-3 text-xs text-ink-600">{tr('رکورد بی‌گذر از مراحل میانی و بی‌بررسی قوانین به وضعیت انتخاب‌شده می‌رود؛ کارهایی که مراحل میانی خودکار انجام می‌دادند انجام نمی‌شود. این تغییر با نام شما در سابقه ثبت می‌شود.')}</p>
        <Field label={tr('وضعیت تازه')} required>
          <Select value={toState} onChange={(e) => setToState(e.target.value)} aria-label={tr('وضعیت تازه')}>
            <option value="">{tr('— برگزینید —')}</option>
            {(WORKFLOWS[entity]?.states ?? []).map((st) => <option key={st} value={st}>{trx(stateLabelFa(st))}</option>)}
          </Select>
        </Field>
        <div className="mt-3"><Field label={tr('دلیل (اختیاری)')}><Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} /></Field></div>
      </Modal>

      {/* A governed exception: one guard, this record, once, on the executive's authority. */}
      <Modal
        open={!!waiving}
        onClose={() => setWaiving(null)}
        title={tr('صدور استثنا — {0}', waiving?.labelFa ?? '')}
        draftKey={`${entity}:${id}:waive:${waiving?.action}`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setWaiving(null)}>{tr('انصراف')}</Button>
            <Button variant="danger" loading={busy} disabled={waiverReason.trim().length < 10}
              onClick={async () => {
                if (!waiving) return;
                setBusy(true);
                try {
                  await apiPost('/waivers', { entityType: entity, entityId: id, guard: waiving.guard, action: waiving.action, reason: waiverReason.trim() });
                  toast(tr('استثنا ثبت شد — یک بار، تا هفت روز، به نام شما.'));
                  setWaiving(null);
                  await qc.invalidateQueries({ queryKey: [`/workflow/${entity}/${id}/preflight`] });
                } catch (e: any) {
                  toast(e?.message ?? tr('ثبت استثنا ناموفق بود.'), 'danger');
                } finally { setBusy(false); }
              }}>{tr('ثبت استثنا با مسئولیت من')}</Button>
          </>
        }
      >
        <p className="mb-3 text-xs text-ink-600">{tr('این قانون برای همین رکورد و فقط برای یک بار کنار گذاشته می‌شود، تا هفت روز اعتبار دارد، و در دفتر استثناها و گزارش کیفیت داده دیده می‌شود.')}</p>
        <Field label={tr('دلیل')} required hint={tr('دست‌کم ده حرف — این متن در دفتر استثناها می‌ماند.')}>
          <Textarea value={waiverReason} onChange={(e) => setWaiverReason(e.target.value)} rows={3} autoFocus aria-label={tr('دلیل استثنا')} />
        </Field>
      </Modal>
    </>
  );
}

/**
 * A transition that carries one extra value, asked for in the same dialog as the reason.
 * task.submit asks for hours — the least a person can be told to type and still close the cost
 * loop (roadmap #14); optional, and blank submits without logging. task.assign asks who, which
 * is not optional, and asks it beside each candidate's free capacity (roadmap #12).
 */
const PAYLOAD_PROMPTS: Record<string, { key: string; labelFa: string; hintFa: string; kind?: 'number' | 'assignee'; required?: boolean }> = {
  'task.submit': { key: 'hours', labelFa: tr('ساعت‌های صرف‌شده'), hintFa: tr('یک عدد کافی است — به‌عنوان ثبت زمان روی وظیفه نگه داشته می‌شود. خالی یعنی بدون ثبت.') },
  'task.assign': { key: 'assigneeId', labelFa: tr('مسئول وظیفه'), hintFa: tr('رتبه‌بندی بر پایهٔ ظرفیت آزاد روی تقویم خود فرد و سابقهٔ تحویل او — انتخاب پرظرفیت مجاز است، فقط با عدد جلوی چشم.'), kind: 'assignee', required: true },
  // ADR-138: handed to someone else — the new person accepts afresh.
  'task.reassign': { key: 'assigneeId', labelFa: tr('مسئول تازه'), hintFa: tr('وظیفه با دلیلی که می‌نویسید به این فرد می‌رسد و باید دوباره پذیرفته شود.'), kind: 'assignee', required: true },
};

interface PreflightEntry {
  action: string;
  ready: boolean;
  permitted: boolean;
  checks: Array<{ guard: string; labelFa: string; ok: boolean; messageFa?: string; rule?: string; waived?: { reason: string } }>;
}

const destructive = (action: string) =>
  /reject|cancel|lose|disqualify|terminate|return|withdraw|hold|block/.test(action);
const primary = (action: string) =>
  /approve|accept|authorize|activate|submit|issue|close|complete|register|sign|win|convert|deliver/.test(action);

/* ── Generic list page ─────────────────────────────────────────────────── */

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  className?: string;
}

export interface FilterDef {
  key: string;
  label: string;
  options: { value: string; label: string }[];
}

export function EntityList<T extends { id: string }>({
  path, columns, filters, searchPlaceholder, rowHref, emptyTitle, emptyDescription, actions, extraQuery, offline,
}: {
  path: string;
  /** Kept on the device to read without a connection (audit F-7): the lists used in the field. */
  offline?: boolean;
  columns: Column<T>[];
  filters?: FilterDef[];
  searchPlaceholder?: string;
  rowHref?: (row: T) => string;
  emptyTitle?: string;
  emptyDescription?: string;
  actions?: ReactNode;
  extraQuery?: Record<string, string | undefined>;
}) {
  const [page, setPage] = useState(1);
  // A list opened from the global search arrives with `?q=`, already searching for it (ADR-136).
  const [q, setQ] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [search, setSearch] = useState(q);
  const [filterValues, setFilterValues] = useState<Record<string, string>>({});
  // ADR-146: the list's advanced filters, kept while the person moves around; filtered on the server.
  const [advanced, setAdvanced] = useListFilters(path);
  const advancedCount = activeFilterCount(advanced);
  const [showFilters, setShowFilters] = useState(() => advancedCount > 0);
  // Offered only where the server filters this list; the panel reads the same answer from the cache.
  const filterable = !!useQuery({
    queryKey: [path, 'filter-fields'], queryFn: () => apiGet(`${path}/filter-fields`), staleTime: 10 * 60_000, retry: false,
  }).data;
  const navigate = useNavigate();

  const listQuery = { page, pageSize: 25, q: search || undefined, ...filterValues, ...(filterable ? advanced : {}), ...extraQuery };
  const editable = useSystemAdmin() && RECORD_KINDS.some((k) => k.path === path);
  const { data, isLoading, error, refetch, isFetching } = useList<T>(path, listQuery, undefined, offline);

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setSearch(q);
    setPage(1);
  };

  return (
    <Card className="overflow-hidden">
      {offline && <Freshness path={path} query={listQuery} />}
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">
        <form onSubmit={submitSearch} data-tour="list-search" className="relative flex-1 basis-56 max-w-sm">
          <IconSearch className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-ink-400" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={searchPlaceholder ?? tr('جستجو…')}
            aria-label={searchPlaceholder ?? tr('جستجو…')}
            className="ps-9"
          />
        </form>
        {/* Selects carry `w-full` from the shared control style, so the sizing lives on a wrapper. */}
        {filters?.map((f) => (
          <div key={f.key} data-tour="list-filter" className="w-44 shrink-0">
            <Select
              value={filterValues[f.key] ?? ''}
              onChange={(e) => {
                setFilterValues((v) => ({ ...v, [f.key]: e.target.value }));
                setPage(1);
              }}
              aria-label={f.label}
            >
              <option value="">{tr('{0} — همه', f.label)}</option>
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </Select>
          </div>
        ))}
        {filterable && (
          <Button variant={advancedCount ? 'primary' : 'ghost'} size="sm" data-testid="filters-toggle" aria-expanded={showFilters}
            onClick={() => setShowFilters((v) => !v)}>
            {advancedCount ? tr('فیلتر پیشرفته ({0})', localDigits(String(advancedCount))) : tr('فیلتر پیشرفته')}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => void refetch()} aria-label={tr('به‌روزرسانی')}>
          <IconRefresh className={cx('size-4', isFetching && 'animate-spin')} />
        </Button>
        {actions && <div data-tour="list-actions" className="flex flex-wrap items-center gap-2">{actions}</div>}
        {/* The system administrator adds a record of this list's kind directly (the owner's instruction, 2026-10-28). */}
        <QuickCreateButton path={path} />
      </div>
      {filterable && showFilters && <ListFilters path={path} values={advanced} onChange={(v) => { setAdvanced(v); setPage(1); }} />}

      {isLoading ? (
        <LoadingBlock />
      ) : error ? (
        <ErrorBlock error={error} onRetry={() => void refetch()} />
      ) : !data?.items.length ? (
        <EmptyState title={emptyTitle ?? tr('رکوردی یافت نشد')} description={emptyDescription} />
      ) : (
        <>
          <div data-tour="list-table"><Table>
            <thead className="bg-ink-50/60">
              <tr>{columns.map((c) => <Th key={c.key} className={c.className}>{c.header}</Th>)}{editable && <Th className="w-10"><span className="sr-only">{tr('ویرایش')}</span></Th>}</tr>
            </thead>
            <tbody>
              {data.items.map((row) => (
                <Tr key={row.id} onClick={rowHref ? () => navigate(rowHref(row)) : undefined}>
                  {columns.map((c) => <Td key={c.key} className={c.className}>{c.render(row)}</Td>)}
                  {editable && <Td className="w-10"><EditRecordButton path={path} id={row.id} compact /></Td>}
                </Tr>
              ))}
            </tbody>
          </Table></div>
          <Pagination page={data.page} pageCount={data.pageCount} total={data.total} onChange={setPage} />
        </>
      )}
    </Card>
  );
}

/* ── Small presentational helpers ──────────────────────────────────────── */

/** A record's code (PRJ-000016). Never broken at its hyphen: on two lines it reads as two codes, or none (audit UI-V). */
export const Code = ({ children }: { children: ReactNode }) => (
  <span className="ltr whitespace-nowrap rounded bg-ink-100 px-1.5 py-0.5 font-mono text-[12.5px] text-ink-600">{children}</span>
);

export const StateCell = ({ state }: { state: string }) => <StateBadge state={state} />;

export function MetricRow({ items }: { items: { label: string; value: ReactNode; tone?: string }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 sm:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="border-b border-ink-100 py-2">
          <dt className="text-xs text-ink-500">{i.label}</dt>
          <dd className="mt-0.5 text-sm font-medium text-ink-800 nums">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Compact health indicator used in project lists and dashboards. */
export function HealthDot({ status }: { status: string }) {
  const map: Record<string, string> = {
    GREEN: 'bg-emerald-500', AMBER: 'bg-amber-500', RED: 'bg-rose-500',
  };
  const label: Record<string, string> = { GREEN: tr('سالم'), AMBER: tr('نیازمند توجه'), RED: tr('بحرانی') };
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-ink-600">
      <span className={cx('size-2 rounded-full', map[status] ?? 'bg-ink-300')} />
      {label[status] ?? status}
    </span>
  );
}

export const Count = ({ value }: { value: number | null | undefined }) => (
  <span className="nums">{value == null ? '—' : localDigits(value)}</span>
);

/**
 * A record's lifecycle, read from the workflow engine's own transition log.
 *
 * The endpoint is gated by the entity's read permission (a transition's `reason` says why a
 * proposal was rejected or a brief returned), so a caller without it gets 403 — rendered here
 * as a quiet absence rather than an error, since the surrounding page is still perfectly usable.
 */
interface StateTransitionRow {
  id: string;
  fromState: string;
  toState: string;
  reason: string | null;
  createdAt: string;
  actor: { fullName: string } | null;
}

export function StateHistory({ entity, id }: { entity: string; id: string }) {
  const { data, isLoading, error } = useQuery<StateTransitionRow[]>({
    queryKey: [`/workflow/${entity}/${id}/history`],
    queryFn: () => apiGet(`/workflow/${entity}/${id}/history`),
    enabled: !!id,
    retry: false,
  });

  if (isLoading || error || !data?.length) return null;

  return (
    <Card tour="history" title={tr('تاریخچه وضعیت')} subtitle={tr('{0} تغییر', localDigits(data.length))}>
      <ol className="divide-y divide-ink-100">
        {data.map((t) => (
          <li key={t.id} className="px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <StateBadge state={t.fromState} />
              <span className="text-ink-400">{flow()}</span>
              <StateBadge state={t.toState} />
              <span className="ms-auto text-ink-400">{formatRelative(t.createdAt)}</span>
            </div>
            <p className="mt-1 text-[12.5px] text-ink-500">
              {t.actor?.fullName ?? '—'}
              {t.reason ? <span className="text-ink-700"> — {t.reason}</span> : null}
            </p>
          </li>
        ))}
      </ol>
    </Card>
  );
}
