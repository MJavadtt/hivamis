import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ESCALATION_TARGETS, ESCALATION_TARGET_LABELS, type EscalationTarget, type TaskNoticeRuleDef } from '@hiva/contracts';
import { apiGet, apiPut } from '../lib/api';
import { tr, trx } from '../i18n';
import { Button, Card, Checkbox, ErrorBlock, Field, Input, LoadingBlock, Select, useToast } from './ui';

/** ADR-153: when the system speaks up about a task, how often, and whom it tells next. */
type Rule = TaskNoticeRuleDef & { changed: boolean };

export function TaskNoticeRules() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery<{ items: Rule[] }>({ queryKey: ['/task-notice-rules'], queryFn: () => apiGet('/task-notice-rules') });
  const [rules, setRules] = useState<Rule[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (q.data) setRules(q.data.items); }, [q.data]);
  if (q.isLoading) return <LoadingBlock />;
  if (q.error) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const change = (code: string, part: Partial<Rule>) => setRules((rs) => rs.map((r) => (r.code === code ? { ...r, ...part } : r)));
  const hours = (r: Rule, key: 'afterHours' | 'repeatHours' | 'maxTimes', label: string) => (
    <Field label={label}><Input draft={false} type="number" min={0} step={key === 'maxTimes' ? 1 : 0.5} value={r[key]} onChange={(e) => change(r.code, { [key]: Number(e.target.value) })} /></Field>
  );
  const save = async () => {
    setSaving(true);
    try {
      await apiPut('/task-notice-rules', { rules: rules.map(({ code, enabled, afterHours, repeatHours, maxTimes, escalateAfterHours, escalateTo }) => ({ code, enabled, afterHours, repeatHours, maxTimes, escalateAfterHours, escalateTo })) });
      await qc.invalidateQueries({ queryKey: ['/task-notice-rules'] });
      toast(tr('قواعد اعلان وظایف ذخیره شد.'));
    } catch (e: any) { toast(e?.message ?? tr('ذخیره نشد.'), 'danger'); }
    finally { setSaving(false); }
  };
  return (
    <Card title={tr('قواعد اعلان وظایف')} subtitle={tr('همهٔ ساعت‌ها ساعت کاری‌اند و اعلان فقط در ساعت کاری فرستاده می‌شود. هر یادآوری برای هر نفر یک بار فرستاده می‌شود.')}
      action={<Button size="sm" variant="primary" loading={saving} onClick={() => void save()}>{tr('ذخیره')}</Button>}>
      <div className="divide-y divide-ink-100" data-testid="task-notice-rules">
        {rules.map((r) => (
          <section key={r.code} aria-label={trx(r.labelFa)} className="space-y-3 p-4">
            <Checkbox draft={false} label={<><b>{trx(r.labelFa)}</b><span className="block text-xs text-ink-500">{trx(r.hintFa)}</span></>} checked={r.enabled} onChange={(e) => change(r.code, { enabled: e.target.checked })} />
            {r.enabled && r.kind === 'TIMED' && (
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {r.code !== 'OVERDUE' && hours(r, 'afterHours', r.code === 'DEADLINE_NEAR' ? tr('چند ساعت پیش از مهلت') : tr('پس از چند ساعت'))}
                {r.code !== 'OVERDUE' && r.code !== 'DEADLINE_NEAR' && <>{hours(r, 'repeatHours', tr('تکرار هر چند ساعت (۰: بی‌تکرار)'))}{hours(r, 'maxTimes', tr('حداکثر چند یادآوری'))}</>}
                {r.code !== 'DEADLINE_NEAR' && (
                  <>
                    <Field label={tr('خبر به سرپرست پس از (ساعت)')}>
                      <Input draft={false} type="number" min={0} step={0.5} value={r.escalateAfterHours ?? ''} placeholder={tr('هرگز')} onChange={(e) => change(r.code, { escalateAfterHours: e.target.value === '' ? null : Number(e.target.value) })} />
                    </Field>
                    <Field label={tr('به چه کسی')}>
                      <Select draft={false} value={r.escalateTo} onChange={(e) => change(r.code, { escalateTo: e.target.value as EscalationTarget })}>
                        {ESCALATION_TARGETS.map((t) => <option key={t} value={t}>{trx(ESCALATION_TARGET_LABELS[t])}</option>)}
                      </Select>
                    </Field>
                  </>
                )}
              </div>
            )}
          </section>
        ))}
      </div>
    </Card>
  );
}
