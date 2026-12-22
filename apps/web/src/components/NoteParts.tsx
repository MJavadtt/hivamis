import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPatch } from '../lib/api';
import { formatDateTime, formatRelative, localDigits } from '../lib/format';
import { JalaliDateInput } from './JalaliDateInput';
import { Button, cx, useToast } from './ui';
import { loc, tr } from '../i18n';

/**
 * ADR-162 (the owner, 2026-12-22) — the parts of a note beyond its words: the colleagues it names and when
 * each first saw it, and its deadline and follow-up. Shared by a record's notes and the «پیگیری‌ها» page.
 * Quiet by default (the owner: «مینیمال‌تر، کاربرپسندتر و حرفه‌ای‌تر»): small icons and chips, colour only
 * where something needs attention — a passed deadline, a lock.
 */
interface Person { id: string; fullName: string }
export interface NoteFollow {
  id: string; createdAt: string; confidential: boolean; readers: Person[]; readerRoles: string[];
  mentions: (Person & { seenAt: string | null })[];
  deadlineAt: string | null; doneAt: string | null; doneBy: { id: string; fullName: string | null } | null; overdue: boolean;
  mayChangeDeadline: boolean; mayMarkDone: boolean;
}

/* ── Small pieces ─────────────────────────────────────────────────────── */

const svg = (path: ReactNode) => ({ className = 'size-4' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>{path}</svg>
);
export const IconAt = svg(<><circle cx="12" cy="12" r="4" /><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" /></>);
export const IconClock = svg(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>);
export const IconLock = svg(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>);
export const IconClip = svg(<path d="m21 11-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l9-9a3.7 3.7 0 0 1 5.2 5.2l-9 9a1.8 1.8 0 0 1-2.6-2.6L15.5 6.5" />);
export const IconCheck = svg(<path d="M5 12.5 10 17 19 7" />);
export const IconEye = svg(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>);
export const IconTrash = svg(<><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>);
export const IconX = svg(<path d="M18 6 6 18M6 6l12 12" />);

/** A person's first letter in a soft circle, the same colour for the same name. */
const TONES = ['bg-sky-100 text-sky-800', 'bg-violet-100 text-violet-800', 'bg-emerald-100 text-emerald-800', 'bg-amber-100 text-amber-800', 'bg-rose-100 text-rose-800', 'bg-teal-100 text-teal-800'];
export function Avatar({ name, small }: { name: string; small?: boolean }) {
  const tone = TONES[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % TONES.length];
  return <span className={cx('inline-grid shrink-0 place-items-center rounded-full font-bold', small ? 'size-6 text-xs' : 'size-8 text-xs', tone)} aria-hidden>{[...name.trim()][0] ?? '?'}</span>;
}

/** An icon button of the writing box's toolbar: its words in its tooltip and for screen readers. */
export function ToolButton({ label, active, onClick, children, testId, pressed }: {
  label: string; active?: boolean; onClick: () => void; children: ReactNode; testId?: string; pressed?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} data-testid={testId}
      aria-pressed={pressed} aria-expanded={pressed === undefined ? active : undefined}
      className={cx('inline-grid size-8 place-items-center rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500',
        active ? 'bg-brand-50 text-brand-700' : 'text-ink-500 hover:bg-ink-100 hover:text-ink-800')}>
      {children}
    </button>
  );
}

/** A choice made in the writing box, shown as a chip one can take back. */
export function Chip({ children, tone = 'neutral', onRemove, removeLabel, onClick }: {
  children: ReactNode; tone?: 'neutral' | 'brand' | 'amber' | 'rose' | 'green'; onRemove?: () => void; removeLabel?: string; onClick?: () => void;
}) {
  const tones = { neutral: 'bg-ink-50 text-ink-700 ring-ink-200', brand: 'bg-brand-50 text-brand-800 ring-brand-100', amber: 'bg-amber-50 text-amber-800 ring-amber-200', rose: 'bg-rose-50 text-rose-800 ring-rose-200', green: 'bg-emerald-50 text-emerald-800 ring-emerald-200' };
  const Body = onClick ? 'button' : 'span';
  return (
    <span className={cx('inline-flex max-w-full items-center gap-1 rounded-full py-0.5 ps-2 text-xs ring-1', onRemove ? 'pe-1' : 'pe-2', tones[tone])}>
      <Body {...(onClick ? { type: 'button' as const, onClick } : {})} className="inline-flex min-w-0 items-center gap-1 truncate">{children}</Body>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={removeLabel} title={removeLabel} className="grid size-4 place-items-center rounded-full opacity-60 hover:bg-black/5 hover:opacity-100">
          <IconX className="size-3" />
        </button>
      )}
    </span>
  );
}

/** A panel under the writing box: a title, what to choose, and a way to close it. */
export function Panel({ title, onClose, children, testId }: { title: string; onClose: () => void; children: ReactNode; testId?: string }) {
  return (
    <div className="border-t border-ink-100 px-3 pb-3 pt-2.5" data-testid={testId}>
      <div className="mb-2 flex items-center justify-between">
        <p className="text-xs font-semibold text-ink-600">{title}</p>
        <button type="button" onClick={onClose} className="rounded p-0.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700" aria-label={tr('بستن')}><IconX className="size-3.5" /></button>
      </div>
      {children}
    </div>
  );
}

/* ── Choosing colleagues ──────────────────────────────────────────────── */

export const usePeople = () => useQuery<{ items: Person[] }>({ queryKey: ['/users', 'readers'], queryFn: () => apiGet('/users', { pageSize: 200, active: 'true' }) });

/** The active colleagues to name, searchable; the writer left out. Who is chosen shows as chips in the box. */
export function MentionPicker({ value, onChange, exclude }: { value: string[]; onChange: (ids: string[]) => void; exclude?: string }) {
  const people = usePeople();
  const [q, setQ] = useState('');
  const all = (people.data?.items ?? []).filter((p) => p.id !== exclude);
  const shown = all.filter((p) => !q.trim() || p.fullName.includes(q.trim()));
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div data-testid="mention-picker">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('جستجوی نام همکار')} aria-label={tr('جستجوی نام همکار')} autoFocus
        className="w-full rounded-md bg-surface px-2.5 py-1.5 text-sm ring-1 ring-ink-200 placeholder:text-ink-400 focus:outline-none focus:ring-2 focus:ring-brand-500" />
      <ul className="mt-1.5 max-h-44 overflow-y-auto">
        {!shown.length && !people.isLoading && <li className="px-2 py-1.5 text-xs text-ink-500">{tr('— همکاری پیدا نشد —')}</li>}
        {shown.map((p) => {
          const on = value.includes(p.id);
          return (
            <li key={p.id}>
              <label className={cx('flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm', on ? 'bg-brand-50 text-brand-900' : 'hover:bg-ink-50')}>
                <input type="checkbox" className="sr-only" checked={on} onChange={() => toggle(p.id)} />
                <Avatar name={p.fullName} small />
                <span className="flex-1 truncate">{p.fullName}</span>
                {on && <IconCheck className="size-4 text-brand-600" />}
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ── A note's people and follow-up ────────────────────────────────────── */

/** Whom the note names and when each saw it; for a confidential note, its writer also sees who else reads it. */
export function NoteMeta({ note }: { note: NoteFollow }) {
  // A role is shown by its name, as the picker showed it (the same cached /roles list).
  const roles = useQuery<{ code: string; nameFa?: string; nameEn?: string }[]>({ queryKey: ['/roles'], queryFn: () => apiGet('/roles'), staleTime: 300_000, enabled: note.readerRoles.length > 0 });
  const roleName = (code: string) => { const r = roles.data?.find((x) => x.code === code); return r ? loc(r as never, 'name') : code; };
  if (!note.mentions.length && !note.readers.length && !note.readerRoles.length) return null;
  return (
    <div className="mt-2 space-y-1.5 text-xs" data-testid="note-meta">
      {note.mentions.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={tr('نام‌برده‌ها')}>
          {note.mentions.map((m) => (
            <li key={m.id} className="inline-flex items-center gap-1.5 rounded-full bg-ink-50 py-0.5 pe-2 ps-0.5 ring-1 ring-ink-100" data-testid="note-mention"
              title={m.seenAt ? tr('دیده: {0}', formatDateTime(m.seenAt)) : tr('هنوز ندیده')}>
              <Avatar name={m.fullName} small />
              <span className="text-ink-700">{m.fullName}</span>
              {m.seenAt
                ? <span className="inline-flex items-center gap-0.5 text-emerald-700"><IconCheck className="size-3" />{tr('دیده: {0}', formatDateTime(m.seenAt))}</span>
                : <span className="text-ink-400">{tr('هنوز ندیده')}</span>}
            </li>
          ))}
        </ul>
      )}
      {(note.readers.length > 0 || note.readerRoles.length > 0) && (
        <p className="flex items-center gap-1 text-ink-500"><IconEye className="size-3.5" />{tr('خوانندگان: {0}', [...note.readers.map((r) => r.fullName), ...note.readerRoles.map((c) => roleName(c))].join('، '))}</p>
      )}
    </div>
  );
}

/** The deadline, whether it is done, and the buttons for whoever may act on them. */
export function NoteFollowUp({ note, invalidate = ['/notes'] }: { note: NoteFollow; invalidate?: string[] }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [deadline, setDeadline] = useState(note.deadlineAt ?? '');
  const [busy, setBusy] = useState(false);
  const send = async (body: { deadlineAt?: string | null; done?: boolean }, said: string) => {
    setBusy(true);
    try {
      await apiPatch(`/notes/${note.id}/follow-up`, body);
      await Promise.all(invalidate.map((k) => qc.invalidateQueries({ queryKey: [k] })));
      setEditing(false);
      toast(said, 'success');
    } catch (e: any) { toast(e?.message ?? tr('ذخیره ناموفق بود.'), 'danger'); } finally { setBusy(false); }
  };
  const mayDone = note.mayMarkDone && (note.deadlineAt || note.mentions.length > 0);
  if (!note.deadlineAt && !note.doneAt && !note.mayChangeDeadline && !mayDone) return null;
  const link = 'text-xs font-medium text-ink-500 hover:text-brand-700 disabled:opacity-50';
  return (
    <div className="mt-2" data-testid="note-follow">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {note.doneAt ? (
          <Chip tone="green"><span data-testid="note-done" className="inline-flex items-center gap-1"><IconCheck className="size-3" />{tr('انجام شد {0}', formatDateTime(note.doneAt))}{note.doneBy?.fullName ? ` — ${note.doneBy.fullName}` : ''}</span></Chip>
        ) : note.deadlineAt ? (
          <Chip tone={note.overdue ? 'rose' : 'amber'}>
            <span data-testid="note-deadline-badge" className="inline-flex items-center gap-1" title={formatRelative(note.deadlineAt)}>
              <IconClock className="size-3" />{note.overdue ? tr('از مهلت گذشته: {0}', formatDateTime(note.deadlineAt)) : tr('مهلت: {0}', formatDateTime(note.deadlineAt))}
            </span>
          </Chip>
        ) : null}
        {mayDone && (note.doneAt
          ? <button type="button" className={link} disabled={busy} onClick={() => void send({ done: false }, tr('یادداشت دوباره باز شد.'))}>{tr('باز کردن دوباره')}</button>
          : <button type="button" disabled={busy} onClick={() => void send({ done: true }, tr('انجام‌شدن یادداشت ثبت شد.'))} data-testid="note-mark-done"
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-50 disabled:opacity-50">
              <IconCheck className="size-3" />{tr('انجام شد')}
            </button>)}
        {note.mayChangeDeadline && !note.doneAt && !editing && (
          <button type="button" className={link} onClick={() => setEditing(true)}>{note.deadlineAt ? tr('تغییر مهلت') : tr('افزودن مهلت')}</button>
        )}
      </div>
      {editing && (
        <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg bg-ink-50 p-2">
          <div className="min-w-56 flex-1"><JalaliDateInput mode="datetime" value={deadline} onChange={setDeadline} label={tr('مهلت این یادداشت')} /></div>
          <Button size="sm" variant="primary" loading={busy} disabled={!deadline && !note.deadlineAt} onClick={() => void send({ deadlineAt: deadline || null }, deadline ? tr('مهلت ذخیره شد.') : tr('مهلت برداشته شد.'))}>{tr('ذخیره')}</Button>
          {note.deadlineAt && <Button size="sm" variant="ghost" loading={busy} onClick={() => void send({ deadlineAt: null }, tr('مهلت برداشته شد.'))}>{tr('برداشتن مهلت')}</Button>}
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>{tr('انصراف')}</Button>
        </div>
      )}
    </div>
  );
}

/** «۳ نفر هنوز ندیده‌اند» — for the lists. */
export const unseenCount = (n: NoteFollow) => n.mentions.filter((m) => !m.seenAt).length;
export const unseenLabel = (n: NoteFollow) => { const c = unseenCount(n); return c ? tr('{0} نفر هنوز ندیده‌اند', localDigits(c)) : null; };
