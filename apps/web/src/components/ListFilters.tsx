import { useDeferredValue, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDelete, apiGet, apiPost } from '../lib/api';
import { useMaybeAuth } from '../lib/auth';
import { fieldLabel, hasFieldLabel, isMoneyField, isTechnicalField } from '../lib/field-labels';
import { tr } from '../i18n';
import { localDigits } from '../lib/format';
import { AmountInput } from './AmountInput';
import { JalaliDateInput } from './JalaliDateInput';
import { choiceLabel } from './QuickCreate';
import { Button, Checkbox, IconClose, Input, Select, useToast } from './ui';

/**
 * ADR-146 (master brief Phase 12) — a list's advanced filters. The list's fields come from the server
 * (`/<list>/filter-fields`), the choices for a pick-from-list filter too (`/<list>/filter-options`, only
 * values on the reader's own rows), and the filtering itself is the server's: nothing is filtered here.
 * The filters stay while the person moves around and comes back (this tab's session), and can be saved
 * under a name, for oneself or the whole organisation.
 */
export interface FilterFieldMeta {
  key: string;
  kind: 'text' | 'enum' | 'date' | 'number' | 'boolean' | 'ref';
  nullable: boolean;
  target?: string;
  /** For a person's department: the column holding the person, e.g. "ownerId". */
  via?: string;
  integer?: boolean;
}
export type FilterValues = Record<string, string>;

const storageKey = (path: string) => `hiva.filters:${path}`;

/** A list's filters, kept for this browser tab while the person moves between pages. */
export function useListFilters(path: string) {
  const [values, setValues] = useState<FilterValues>(() => {
    try { return JSON.parse(sessionStorage.getItem(storageKey(path)) ?? '{}') as FilterValues; } catch { return {}; }
  });
  useEffect(() => {
    try { sessionStorage.setItem(storageKey(path), JSON.stringify(values)); } catch { /* private mode: kept for the page only */ }
  }, [path, values]);
  return [values, setValues] as const;
}

const baseKey = (k: string) => k.replace(/^f\./, '').replace(/\.(eq|from|to|empty)$/, '');
/** How many fields are filtered on now. */
export const activeFilterCount = (v: FilterValues) =>
  new Set(Object.keys(v).filter((k) => k.startsWith('f.') && v[k]).map(baseKey)).size;

const labelOf = (f: FilterFieldMeta) => (f.via ? `${fieldLabel(f.via)} — ${tr('واحد')}` : fieldLabel(f.key));
const offered = (f: FilterFieldMeta) => (f.via ? hasFieldLabel(f.via) : hasFieldLabel(f.key) && !isTechnicalField(f.key));

const toQuery = (v: FilterValues) => new URLSearchParams(Object.entries(v).filter(([, x]) => x)).toString();
const fromQuery = (q: string): FilterValues => Object.fromEntries(new URLSearchParams(q));

export function ListFilters({ path, values, onChange }: { path: string; values: FilterValues; onChange: (v: FilterValues) => void }) {
  const meta = useQuery<{ fields: FilterFieldMeta[]; sortable: string[] }>({
    queryKey: [path, 'filter-fields'], queryFn: () => apiGet(`${path}/filter-fields`), staleTime: 10 * 60_000,
  });
  const fields = (meta.data?.fields ?? []).filter(offered);
  const [added, setAdded] = useState<string[]>([]);
  const inUse = new Set(Object.keys(values).filter((k) => k.startsWith('f.')).map(baseKey));
  const rows = fields.filter((f) => inUse.has(f.key) || added.includes(f.key));
  const sortable = (meta.data?.sortable ?? []).filter((k) => hasFieldLabel(k) && !isTechnicalField(k));

  const put = (next: FilterValues) => onChange(Object.fromEntries(Object.entries(next).filter(([, x]) => x)));
  const set = (k: string, v: string) => put({ ...values, [k]: v });
  const drop = (key: string) => {
    put(Object.fromEntries(Object.entries(values).filter(([k]) => !(k.startsWith('f.') && baseKey(k) === key))));
    setAdded((a) => a.filter((x) => x !== key));
  };

  return (
    <div data-testid="list-filters" className="space-y-2 border-b border-ink-100 bg-ink-50/40 p-3">
      {rows.map((f) => (
        <div key={f.key} data-testid={`filter-${f.key}`} className="flex flex-wrap items-start gap-2 rounded-lg border border-ink-100 bg-white p-2">
          <div className="w-40 shrink-0 pt-2 text-sm font-medium text-ink-700">{labelOf(f)}</div>
          <div className="min-w-0 flex-1"><FilterControl path={path} field={f} values={values} set={set} put={put} /></div>
          {f.nullable && (
            <div className="pt-2">
              <Checkbox label={tr('خالی باشد')} checked={values[`f.${f.key}.empty`] === 'true'}
                onChange={(e) => set(`f.${f.key}.empty`, e.target.checked ? 'true' : '')} />
            </div>
          )}
          <Button variant="ghost" size="sm" onClick={() => drop(f.key)} aria-label={tr('حذف فیلتر {0}', labelOf(f))}>
            <IconClose className="size-4" />
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-56">
          <Select value="" aria-label={tr('افزودن فیلتر')} onChange={(e) => e.target.value && setAdded((a) => [...a, e.target.value])}>
            <option value="">{tr('+ افزودن فیلتر…')}</option>
            {fields.filter((f) => !rows.includes(f)).map((f) => <option key={f.key} value={f.key}>{labelOf(f)}</option>)}
          </Select>
        </div>
        <div className="w-52">
          <Select value={values.sort ?? ''} aria-label={tr('مرتب‌سازی')} onChange={(e) => set('sort', e.target.value)}>
            <option value="">{tr('مرتب‌سازی: تازه‌ترین')}</option>
            {sortable.map((k) => <option key={k} value={k}>{tr('مرتب‌سازی: {0}', fieldLabel(k))}</option>)}
          </Select>
        </div>
        {values.sort && (
          <div className="w-32">
            <Select value={values.order ?? 'desc'} aria-label={tr('ترتیب')} onChange={(e) => set('order', e.target.value)}>
              <option value="desc">{tr('نزولی')}</option>
              <option value="asc">{tr('صعودی')}</option>
            </Select>
          </div>
        )}
        {(activeFilterCount(values) > 0 || values.sort) && (
          <Button variant="ghost" size="sm" onClick={() => { onChange({}); setAdded([]); }}>{tr('پاک کردن همهٔ فیلترها')}</Button>
        )}
        <SavedFilters path={path} values={values} onApply={(v) => { setAdded([]); onChange(v); }} />
      </div>
    </div>
  );
}

function FilterControl({ path, field: f, values, set, put }: {
  path: string; field: FilterFieldMeta; values: FilterValues; set: (k: string, v: string) => void; put: (v: FilterValues) => void;
}) {
  const k = `f.${f.key}`;
  switch (f.kind) {
    case 'text':
      return <TextFilter field={f} values={values} put={put} />;
    case 'enum': case 'ref':
      return <Choices path={path} field={f} value={values[k] ?? ''} onChange={(v) => set(k, v)} />;
    case 'boolean':
      return (
        <div className="w-32">
          <Select value={values[k] ?? ''} aria-label={fieldLabel(f.key)} onChange={(e) => set(k, e.target.value)}>
            <option value="">{tr('همه')}</option>
            <option value="true">{tr('بله')}</option>
            <option value="false">{tr('خیر')}</option>
          </Select>
        </div>
      );
    case 'date':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-500">{tr('از')}</span>
          <div className="w-44"><JalaliDateInput value={values[`${k}.from`] ?? ''} onChange={(v) => set(`${k}.from`, v)} label={tr('{0} — از', fieldLabel(f.key))} /></div>
          <span className="text-sm text-ink-500">{tr('تا')}</span>
          <div className="w-44"><JalaliDateInput value={values[`${k}.to`] ?? ''} onChange={(v) => set(`${k}.to`, v)} label={tr('{0} — تا', fieldLabel(f.key))} /></div>
        </div>
      );
    case 'number': {
      const money = isMoneyField(f.key);
      const box = (suffix: 'from' | 'to', word: string) => (
        <div className="w-44">
          {money
            ? <AmountInput value={values[`${k}.${suffix}`] ?? ''} onChange={(v) => set(`${k}.${suffix}`, v)} aria-label={tr('{0} — {1}', fieldLabel(f.key), word)} />
            : <CommitInput value={values[`${k}.${suffix}`] ?? ''} label={tr('{0} — {1}', fieldLabel(f.key), word)} numeric onCommit={(v) => set(`${k}.${suffix}`, v)} />}
        </div>
      );
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-500">{tr('از')}</span>{box('from', tr('از'))}
          <span className="text-sm text-ink-500">{tr('تا')}</span>{box('to', tr('تا'))}
        </div>
      );
    }
  }
}

/** Partial or exact match on a text field. */
function TextFilter({ field: f, values, put }: { field: FilterFieldMeta; values: FilterValues; put: (v: FilterValues) => void }) {
  const k = `f.${f.key}`;
  const [exact, setExact] = useState(values[`${k}.eq`] !== undefined);
  const current = values[`${k}.eq`] ?? values[k] ?? '';
  const write = (text: string, eq: boolean) => {
    const { [k]: _has, [`${k}.eq`]: _eq, ...rest } = values;
    put(text ? { ...rest, [eq ? `${k}.eq` : k]: text } : rest);
  };
  return (
    <div className="flex flex-wrap gap-2">
      <div className="w-32">
        <Select value={exact ? 'eq' : 'has'} aria-label={tr('نوع جستجو')} onChange={(e) => { setExact(e.target.value === 'eq'); write(current, e.target.value === 'eq'); }}>
          <option value="has">{tr('شامل')}</option>
          <option value="eq">{tr('دقیقاً برابر')}</option>
        </Select>
      </div>
      <CommitInput value={current} label={fieldLabel(f.key)} onCommit={(v) => write(v, exact)} />
    </div>
  );
}

/** Typed text applied on Enter or on leaving the box, not on every key. */
function CommitInput({ value, label, onCommit, numeric }: { value: string; label: string; onCommit: (v: string) => void; numeric?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => { if (text.trim() !== value) onCommit(text.trim()); };
  return (
    <div className="min-w-40 flex-1">
      <Input value={text} aria-label={label} inputMode={numeric ? 'decimal' : undefined}
        onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
    </div>
  );
}

/** Several of a list: the values the reader's own rows hold, ticked on and off. */
function Choices({ path, field: f, value, onChange }: { path: string; field: FilterFieldMeta; value: string; onChange: (v: string) => void }) {
  const [q, setQ] = useState('');
  const search = useDeferredValue(q.trim());
  const picked = value ? value.split(',') : [];
  const opts = useQuery<{ options: { value: string; label?: string }[] }>({
    queryKey: [path, 'filter-options', f.key, search],
    queryFn: () => apiGet(`${path}/filter-options`, { field: f.key, ...(search ? { q: search } : {}), ...(picked.length ? { ids: picked.join(',') } : {}) }),
    staleTime: 60_000,
  });
  const options = opts.data?.options ?? [];
  const nameOf = (o: { value: string; label?: string }) => o.label ?? choiceLabel(f.key, o.value);
  const toggle = (v: string) => onChange((picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v]).join(','));
  return (
    <div className="space-y-1">
      {f.kind === 'ref' && (options.length > 8 || search) && (
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('جستجو…')} aria-label={tr('جستجو در {0}', fieldLabel(f.via ?? f.key))} />
      )}
      <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-y-auto overflow-x-hidden">
        {opts.isLoading && <span className="text-sm text-ink-400">{tr('در حال بارگذاری…')}</span>}
        {!opts.isLoading && !options.length && <span className="text-sm text-ink-400">{tr('در این فهرست موردی برای انتخاب نیست.')}</span>}
        {options.map((o) => (
          <Checkbox key={o.value} label={nameOf(o)} checked={picked.includes(o.value)} onChange={() => toggle(o.value)} />
        ))}
      </div>
    </div>
  );
}

interface SavedRow { id: string; name: string; query: string; shared: boolean; userId: string; user: { fullName: string } }

/** Filters kept under a name: one's own, and those colleagues shared with everyone. */
function SavedFilters({ path, values, onApply }: { path: string; values: FilterValues; onApply: (v: FilterValues) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMaybeAuth()?.user?.id;
  const saved = useQuery<SavedRow[]>({ queryKey: ['/saved-filters', path], queryFn: () => apiGet('/saved-filters', { list: path }) });
  const [chosen, setChosen] = useState('');
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const query = toQuery(values);
  const mine = saved.data?.find((s) => s.id === chosen && s.userId === me);

  const save = async () => {
    setBusy(true);
    try {
      const row = await apiPost<SavedRow>('/saved-filters', { list: path, name: name.trim(), query, shared });
      await qc.invalidateQueries({ queryKey: ['/saved-filters', path] });
      setChosen(row.id); setNaming(false); setName(''); setShared(false);
      toast(tr('فیلتر «{0}» ذخیره شد.', row.name));
    } catch (e: any) {
      toast(e?.message ?? tr('ذخیره نشد.'), 'danger');
    } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!mine) return;
    try {
      await apiDelete(`/saved-filters/${mine.id}`);
      await qc.invalidateQueries({ queryKey: ['/saved-filters', path] });
      setChosen('');
      toast(tr('فیلتر «{0}» حذف شد.', mine.name));
    } catch (e: any) { toast(e?.message ?? tr('حذف نشد.'), 'danger'); }
  };

  if (naming) {
    return (
      <div className="flex flex-wrap items-center gap-2" data-testid="save-filter">
        <div className="w-48"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('نام این فیلتر')} aria-label={tr('نام این فیلتر')} autoFocus /></div>
        <Checkbox label={tr('برای همهٔ همکاران')} checked={shared} onChange={(e) => setShared(e.target.checked)} />
        <Button size="sm" variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void save()}>{tr('ذخیره')}</Button>
        <Button size="sm" variant="ghost" onClick={() => setNaming(false)}>{tr('انصراف')}</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!!saved.data?.length && (
        <div className="w-56">
          <Select value={chosen} aria-label={tr('فیلترهای ذخیره‌شده')} onChange={(e) => {
            const row = saved.data!.find((s) => s.id === e.target.value);
            setChosen(e.target.value);
            if (row) onApply(fromQuery(row.query));
          }}>
            <option value="">{tr('فیلترهای ذخیره‌شده…')}</option>
            {saved.data.map((s) => (
              <option key={s.id} value={s.id}>{s.userId === me ? s.name : tr('{0} (از {1})', s.name, s.user.fullName)}</option>
            ))}
          </Select>
        </div>
      )}
      {mine && <Button size="sm" variant="ghost" onClick={() => void remove()}>{tr('حذف این فیلتر ذخیره‌شده')}</Button>}
      {query && <Button size="sm" variant="secondary" onClick={() => setNaming(true)}>{tr('ذخیرهٔ این فیلتر')}</Button>}
    </div>
  );
}

/**
 * ADR-151 — the advanced filters for a list with its own page (invoices, metro bookings): the same button
 * and panel the standard lists have. The caller passes `values` with its list query; the server filters.
 */
export function AdvancedFilters({ path, values, onChange }: { path: string; values: FilterValues; onChange: (v: FilterValues) => void }) {
  const count = activeFilterCount(values);
  const [open, setOpen] = useState(count > 0);
  return (
    <div className="w-full">
      <Button variant={count ? 'primary' : 'ghost'} size="sm" data-testid="filters-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {count ? tr('فیلتر پیشرفته ({0})', localDigits(count)) : tr('فیلتر پیشرفته')}
      </Button>
      {open && <div className="mt-2 rounded-lg ring-1 ring-edge"><ListFilters path={path} values={values} onChange={onChange} /></div>}
    </div>
  );
}
