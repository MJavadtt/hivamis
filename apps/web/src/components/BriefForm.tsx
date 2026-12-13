import { useState } from 'react';
import { BRIEF_FIELDS, BRIEF_UNITS, DEPARTMENT_LABELS, briefCompleteness, type BriefFieldDef, type DepartmentCode } from '@hiva/contracts';
import { apiPatch } from '../lib/api';
import { isEnglish, tr, trx } from '../i18n';
import { AmountInput } from './AmountInput';
import { JalaliDateInput } from './JalaliDateInput';
import { Button, Checkbox, Field, Textarea, useToast } from './ui';

/**
 * ADR-148 (master brief Phase 11) — the brief's one form. Making a brief and completing it later show the same
 * fields, from the same list the server checks (contracts brief.ts): the required ones marked, and what is
 * still empty said in words, as it is typed.
 */
export type BriefValues = Record<Exclude<BriefFieldDef['key'], 'unitsNeeded'>, string> & { unitsNeeded: DepartmentCode[] };

const str = (v: unknown) => (v == null ? '' : String(v));
export function briefValuesOf(b?: Record<string, unknown> | null): BriefValues {
  const out = { unitsNeeded: Array.isArray(b?.unitsNeeded) ? (b!.unitsNeeded as DepartmentCode[]) : [] } as BriefValues;
  for (const f of BRIEF_FIELDS) {
    if (f.key === 'unitsNeeded') continue;
    out[f.key] = f.kind === 'date' ? str(b?.[f.key]).slice(0, 10) : str(b?.[f.key]);
  }
  return out;
}

/** What the API is sent. On an edit a cleared text is sent empty, so it is cleared; a new brief leaves it out. */
export function briefPayload(v: BriefValues, edit = false): Record<string, unknown> {
  const out: Record<string, unknown> = { unitsNeeded: v.unitsNeeded };
  for (const f of BRIEF_FIELDS) {
    if (f.key === 'unitsNeeded') continue;
    const raw = v[f.key].trim();
    if (f.kind === 'money') { if (raw) out[f.key] = Number(raw); continue; }
    if (f.kind === 'date') { if (raw) out[f.key] = raw; continue; }
    if (raw || edit) out[f.key] = raw;
  }
  return out;
}

const name = (f: BriefFieldDef) => (isEnglish() ? f.en : trx(f.fa));
/** A brief field's name, by its key. */
export const briefFieldName = (key: string) => { const f = BRIEF_FIELDS.find((x) => x.key === key); return f ? name(f) : key; };
const ask = (f: BriefFieldDef) => (isEnglish() ? f.askEn : trx(f.askFa));

/** The fields, in the brief's own order; required ones carry the form's mark. */
export function BriefFields({ v, onChange }: { v: BriefValues; onChange: (v: BriefValues) => void }) {
  const set = (k: keyof BriefValues, value: unknown) => onChange({ ...v, [k]: value });
  return (
    <>
      {BRIEF_FIELDS.map((f) => {
        if (f.kind === 'units') {
          return (
            <div key={f.key} className="sm:col-span-2">
              <fieldset>
                <legend className="mb-1 text-xs font-bold text-ink-700">{name(f)} <span className="font-normal text-ink-500">— {ask(f)}</span></legend>
                <div className="flex flex-wrap gap-3">
                  {BRIEF_UNITS.map((d) => (
                    <Checkbox key={d} label={isEnglish() ? DEPARTMENT_LABELS[d].en : DEPARTMENT_LABELS[d].fa} checked={v.unitsNeeded.includes(d)}
                      onChange={(e) => set('unitsNeeded', e.target.checked ? [...v.unitsNeeded, d] : v.unitsNeeded.filter((x) => x !== d))} />
                  ))}
                </div>
              </fieldset>
            </div>
          );
        }
        const k = f.key as Exclude<BriefFieldDef['key'], 'unitsNeeded'>;
        return (
          <Field key={f.key} label={name(f)} hint={ask(f)} required={f.required}>
            {f.kind === 'money' ? <AmountInput value={v[k]} onChange={(x) => set(k, x)} aria-label={name(f)} />
              : f.kind === 'date' ? <JalaliDateInput mode="date" value={v[k] || null} onChange={(d) => set(k, d ?? '')} label={name(f)} />
              : <Textarea value={v[k]} onChange={(e) => set(k, e.target.value)} rows={2} aria-label={name(f)} />}
          </Field>
        );
      })}
    </>
  );
}

/** What is still empty, by name — the same answer the server gives and Account's approval checks. */
export function BriefMissing({ v, className }: { v: Record<string, unknown>; className?: string }) {
  const { missingKeys } = briefCompleteness(v);
  if (!missingKeys.length) {
    return <p data-testid="brief-missing" className={className ?? 'text-sm text-emerald-700'}>{tr('همهٔ بخش‌های لازم بریف پر شده است.')}</p>;
  }
  const names = missingKeys.map((k) => name(BRIEF_FIELDS.find((f) => f.key === k)!));
  return (
    <p data-testid="brief-missing" className={className ?? 'text-sm text-amber-800'}>
      {tr('برای تأیید اکانت هنوز این‌ها لازم است: {0}', names.join(tr('، ')))}
    </p>
  );
}

/** Completing a saved brief on its own page: the same fields, saved in place. */
export function EditBrief({ brief, onDone, onCancel }: { brief: Record<string, unknown> & { id: string }; onDone: () => void; onCancel: () => void }) {
  const [v, setV] = useState(() => briefValuesOf(brief));
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    try {
      await apiPatch(`/briefs/${brief.id}`, briefPayload(v, true));
      toast(tr('بریف ذخیره شد.'));
      onDone();
    } catch (e: any) { toast(e?.message ?? tr('ذخیره ناموفق بود.'), 'danger'); } finally { setBusy(false); }
  };
  return (
    <div data-testid="edit-brief" className="grid gap-3 p-4 sm:grid-cols-2">
      <BriefFields v={v} onChange={setV} />
      <div className="sm:col-span-2"><BriefMissing v={briefPayload(v)} /></div>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button variant="ghost" onClick={onCancel}>{tr('انصراف')}</Button>
        <Button variant="primary" loading={busy} onClick={() => void save()}>{tr('ذخیرهٔ بریف')}</Button>
      </div>
    </div>
  );
}
