import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPatch } from '../lib/api';
import { formatDateTime, localDigits } from '../lib/format';
import { JalaliDateInput } from './JalaliDateInput';
import { Button, Input, useToast } from './ui';
import { loc, tr } from '../i18n';

/**
 * ADR-162 (the owner, 2026-12-22) — the parts of a note beyond its words: the colleagues it names and when
 * each first saw it, and its deadline and follow-up. Shared by a record's notes and the «پیگیری‌ها» page.
 */
interface Person { id: string; fullName: string }
export interface NoteFollow {
  id: string; createdAt: string; confidential: boolean; readers: Person[]; readerRoles: string[];
  mentions: (Person & { seenAt: string | null })[];
  deadlineAt: string | null; doneAt: string | null; doneBy: { id: string; fullName: string | null } | null; overdue: boolean;
  mayChangeDeadline: boolean; mayMarkDone: boolean;
}

/** The active colleagues to name, searchable; the writer left out. */
export function MentionPicker({ value, onChange, exclude }: { value: string[]; onChange: (ids: string[]) => void; exclude?: string }) {
  const people = useQuery<{ items: Person[] }>({ queryKey: ['/users', 'readers'], queryFn: () => apiGet('/users', { pageSize: 200, active: 'true' }) });
  const [q, setQ] = useState('');
  const all = (people.data?.items ?? []).filter((p) => p.id !== exclude);
  const shown = all.filter((p) => !q.trim() || p.fullName.includes(q.trim()));
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const chosen = all.filter((p) => value.includes(p.id));
  return (
    <div className="rounded-lg bg-surface p-2 ring-1 ring-ink-200" data-testid="mention-picker">
      <p className="mb-1 text-xs font-bold text-ink-600">{tr('از چه کسانی نام ببرید — به آن‌ها خبر داده می‌شود')}</p>
      {chosen.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1">
          {chosen.map((p) => (
            <button key={p.id} type="button" onClick={() => toggle(p.id)} className="rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-800 ring-1 ring-brand-200" aria-label={tr('برداشتن {0}', p.fullName)}>@{p.fullName} ×</button>
          ))}
        </div>
      )}
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('جستجوی نام همکار')} aria-label={tr('جستجوی نام همکار')} />
      <ul className="mt-1 max-h-48 overflow-y-auto">
        {!shown.length && !people.isLoading && <li className="py-1 text-xs text-ink-500">{tr('— همکاری پیدا نشد —')}</li>}
        {shown.map((p) => (
          <li key={p.id}>
            <label className="flex items-center gap-2 py-0.5 text-sm">
              <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />{p.fullName}
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Whom the note names and when each saw it; for a confidential note, its writer also sees who else reads it. */
export function NoteMeta({ note }: { note: NoteFollow }) {
  // A role is shown by its name, as the picker showed it (the same cached /roles list).
  const roles = useQuery<{ code: string; nameFa?: string; nameEn?: string }[]>({ queryKey: ['/roles'], queryFn: () => apiGet('/roles'), staleTime: 300_000, enabled: note.readerRoles.length > 0 });
  const roleName = (code: string) => { const r = roles.data?.find((x) => x.code === code); return r ? loc(r as never, 'name') : code; };
  if (!note.mentions.length && !note.readers.length && !note.readerRoles.length) return null;
  return (
    <div className="mt-1.5 space-y-1 text-xs" data-testid="note-meta">
      {note.mentions.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={tr('نام‌برده‌ها')}>
          {note.mentions.map((m) => (
            <li key={m.id} className={`rounded-full px-2 py-0.5 ring-1 ${m.seenAt ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-ink-50 text-ink-600 ring-ink-200'}`} data-testid="note-mention">
              @{m.fullName} — {m.seenAt ? tr('دیده: {0}', formatDateTime(m.seenAt)) : tr('هنوز ندیده')}
            </li>
          ))}
        </ul>
      )}
      {(note.readers.length > 0 || note.readerRoles.length > 0) && (
        <p className="text-amber-800">{tr('خوانندگان: {0}', [...note.readers.map((r) => r.fullName), ...note.readerRoles.map((c) => roleName(c))].join('، '))}</p>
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
  if (!note.deadlineAt && !note.doneAt && !note.mayChangeDeadline) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs" data-testid="note-follow">
      {note.doneAt ? (
        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-800 ring-1 ring-emerald-200" data-testid="note-done">
          ✓ {tr('انجام شد {0}', formatDateTime(note.doneAt))}{note.doneBy?.fullName ? ` — ${note.doneBy.fullName}` : ''}
        </span>
      ) : note.deadlineAt ? (
        <span className={`rounded-full px-2 py-0.5 ring-1 ${note.overdue ? 'bg-rose-50 text-rose-800 ring-rose-200' : 'bg-amber-50 text-amber-800 ring-amber-200'}`} data-testid="note-deadline-badge">
          ⏰ {note.overdue ? tr('از مهلت گذشته: {0}', formatDateTime(note.deadlineAt)) : tr('مهلت: {0}', formatDateTime(note.deadlineAt))}
        </span>
      ) : null}
      {note.mayMarkDone && (note.deadlineAt || note.mentions.length > 0) && (
        note.doneAt
          ? <Button size="sm" variant="ghost" loading={busy} onClick={() => void send({ done: false }, tr('یادداشت دوباره باز شد.'))}>{tr('باز کردن دوباره')}</Button>
          : <Button size="sm" variant="secondary" loading={busy} onClick={() => void send({ done: true }, tr('انجام‌شدن یادداشت ثبت شد.'))} data-testid="note-mark-done">{tr('انجام شد')}</Button>
      )}
      {note.mayChangeDeadline && !note.doneAt && !editing && (
        <button type="button" className="text-brand-700 hover:underline" onClick={() => setEditing(true)}>{note.deadlineAt ? tr('تغییر مهلت') : tr('افزودن مهلت')}</button>
      )}
      {editing && (
        <div className="flex w-full flex-wrap items-end gap-2">
          <div className="min-w-56"><JalaliDateInput mode="datetime" value={deadline} onChange={setDeadline} label={tr('مهلت این یادداشت')} /></div>
          <Button size="sm" loading={busy} disabled={!deadline && !note.deadlineAt} onClick={() => void send({ deadlineAt: deadline || null }, deadline ? tr('مهلت ذخیره شد.') : tr('مهلت برداشته شد.'))}>{tr('ذخیره')}</Button>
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
