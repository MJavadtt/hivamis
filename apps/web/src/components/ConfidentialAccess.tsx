import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button, Modal, useToast } from './ui';
import { loc, tr } from '../i18n';

/**
 * ADR-139: a confidential file and who reads it. Whoever uploads it chooses the people; no one else
 * who sees the record sees the file. Its uploader and the system administrator change the list.
 */

interface Person { id: string; fullName: string }
interface RoleRow { code: string; nameFa: string; nameEn: string; userCount?: number }

/**
 * ADR-141: the chosen readers are people's ids and roles, a role written `role:CODE` (no id starts so).
 * Split just before sending.
 */
export const roleKey = (code: string) => `role:${code}`;
export function splitReaders(values: string[]): { userIds: string[]; roleCodes: string[] } {
  return {
    userIds: values.filter((v) => !v.startsWith('role:')),
    roleCodes: values.filter((v) => v.startsWith('role:')).map((v) => v.slice(5)),
  };
}

const OpenLock = () => (
  <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 7.5-2" strokeLinecap="round" />
  </svg>
);

export const Lock = () => (
  <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" strokeLinecap="round" />
  </svg>
);

/** The active colleagues to choose from, the signed-in person left out (their own file is always theirs). */
export function ReaderPicker({ value, onChange, exclude, title, bare }: { value: string[]; onChange: (ids: string[]) => void; exclude?: string; title?: string; bare?: boolean }) {
  const people = useQuery<{ items: Person[] }>({ queryKey: ['/users', 'readers'], queryFn: () => apiGet('/users', { pageSize: 200, active: 'true' }) });
  const roles = useQuery<RoleRow[]>({ queryKey: ['/roles'], queryFn: () => apiGet('/roles'), staleTime: 300_000 });
  const [q, setQ] = useState('');
  const needle = q.trim();
  const list = (people.data?.items ?? []).filter((p) => p.id !== exclude && (!needle || p.fullName.includes(needle)));
  const roleRows = (roles.data ?? []).filter((r) => !needle || loc(r, 'name').includes(needle));
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const name = title ?? tr('چه کسانی این فایل را ببینند');
  const row = (key: string, on: boolean, label: string, flip: () => void) => (
    <label key={key} className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm ${on ? 'bg-amber-50 text-amber-900' : 'hover:bg-ink-50'}`}>
      <input type="checkbox" className="accent-amber-600" checked={on} onChange={flip} />{label}
    </label>
  );
  return (
    <fieldset className={bare ? '' : 'rounded-lg p-2 ring-1 ring-ink-200'} aria-label={name}>
      {!bare && <legend className="px-1 text-xs font-bold text-ink-600">{name}</legend>}
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('جستجوی نام همکار یا نقش')} aria-label={tr('جستجوی نام همکار یا نقش')}
        className="mb-1.5 w-full rounded-md bg-surface px-2.5 py-1.5 text-sm ring-1 ring-ink-200 placeholder:text-ink-400 focus:outline-none focus:ring-2 focus:ring-brand-500" />
      <div className="grid max-h-52 gap-x-3 overflow-y-auto sm:grid-cols-2">
        {roleRows.length > 0 && (
          <div role="group" aria-label={tr('همهٔ دارندگان یک نقش')}>
            <p className="px-2 pb-0.5 text-xs font-semibold text-ink-400">{tr('همهٔ دارندگان یک نقش')}</p>
            {roleRows.map((r) => row(r.code, value.includes(roleKey(r.code)), loc(r, 'name'), () => toggle(roleKey(r.code))))}
          </div>
        )}
        <div>
          <p className="px-2 pb-0.5 text-xs font-semibold text-ink-400">{tr('یا افراد')}</p>
          {!list.length && !people.isLoading && <p className="px-2 text-xs text-ink-500">{tr('— همکاری پیدا نشد —')}</p>}
          {list.map((p) => row(p.id, value.includes(p.id), p.fullName, () => toggle(p.id)))}
        </div>
      </div>
    </fieldset>
  );
}

/** Who may change a file's readers: whoever put it here, and the system administrator. */
export function useMayManageAccess() {
  const { user, hasRole } = useAuth();
  return (f: { uploadedById?: string }) => !!user && (f.uploadedById === user.id || hasRole('SUPER_ADMIN'));
}

export function AccessButton({ file }: { file: { id: string; fileName: string; confidential?: boolean; uploadedById?: string } }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={file.confidential ? 'text-amber-700 hover:text-brand-700' : 'text-ink-400 hover:text-brand-700'}
        aria-label={tr('دسترسی {0}', file.fileName)} title={file.confidential ? tr('چه کسانی این فایل را ببینند') : tr('محرمانه کردن این فایل')}>{file.confidential ? <Lock /> : <OpenLock />}</button>
      {open && <AccessEditor file={file} onClose={() => setOpen(false)} />}
    </>
  );
}

function AccessEditor({ file, onClose }: { file: { id: string; fileName: string; uploadedById?: string }; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const current = useQuery<{ confidential: boolean; readers: Person[]; roles?: RoleRow[] }>({ queryKey: [`/documents/${file.id}/access`], queryFn: () => apiGet(`/documents/${file.id}/access`) });
  const [confidential, setConfidential] = useState<boolean | null>(null);
  const [readers, setReaders] = useState<string[] | null>(null);
  const isConfidential = confidential ?? current.data?.confidential ?? false;
  const chosen = readers ?? [...(current.data?.roles ?? []).map((r) => roleKey(r.code)), ...(current.data?.readers ?? []).map((r) => r.id)];
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const { userIds, roleCodes } = splitReaders(isConfidential ? chosen : []);
      await apiPut(`/documents/${file.id}/access`, { confidential: isConfidential, userIds, roleCodes });
      await Promise.all([qc.invalidateQueries({ queryKey: ['/documents'] }), qc.invalidateQueries({ queryKey: [`/documents/${file.id}/access`] })]);
      toast(tr('دسترسی فایل ذخیره شد.'), 'success');
      onClose();
    } catch (e: any) { toast(e?.message ?? tr('ذخیره ناموفق بود.'), 'danger'); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={tr('دسترسی — {0}', file.fileName)}>
      <div className="space-y-3">
        <label className="flex items-center gap-2 text-sm font-bold">
          <input type="checkbox" checked={isConfidential} onChange={(e) => setConfidential(e.target.checked)} />
          {tr('محرمانه — فقط من، نقش‌ها و افرادی که انتخاب می‌کنم و مدیر سیستم')}
        </label>
        {isConfidential && <ReaderPicker value={chosen} onChange={setReaders} exclude={file.uploadedById} />}
        <p className="text-xs text-ink-500">{tr('هر بار دریافت یا دیدن این فایل در گزارش رویدادها ثبت می‌شود.')}</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{tr('انصراف')}</Button>
          <Button loading={busy} onClick={() => void save()}>{tr('ذخیره')}</Button>
        </div>
      </div>
    </Modal>
  );
}
