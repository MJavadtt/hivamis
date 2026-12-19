import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, apiPut } from '../lib/api';
import { useMaybeAuth } from '../lib/auth';
import { formatDateTime, localDigits } from '../lib/format';
import { tr, trx } from '../i18n';
import { PageBody, PageHeader } from '../components/Shell';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorBlock, LoadingBlock, Modal, useToast, type Tone } from '../components/ui';

/**
 * ADR-152 — what is new in the system itself: the latest releases, each with what it added, what it made better
 * and what it fixed, and the window that tells of them once a day after signing in. Only releases the server
 * recorded as installed and running are here, dated by that record.
 */
interface Item { text: string }
export interface SystemRelease {
  version: string; build: string; title: string; description: string; deployedAt: string; status: string;
  features: Item[]; improvements: Item[]; fixes: Item[]; modules: string[]; isNew?: boolean;
}

const PARTS: { key: 'features' | 'improvements' | 'fixes'; label: string; tone: Tone }[] = [
  { key: 'features', label: tr('امکانات تازه'), tone: 'success' },
  { key: 'improvements', label: tr('بهبودها'), tone: 'info' },
  { key: 'fixes', label: tr('رفع ایراد'), tone: 'warning' },
];

function ReleaseNotes({ r, limit }: { r: SystemRelease; limit?: number }) {
  return (
    <div className="space-y-3">
      {PARTS.map(({ key, label, tone }) => r[key].length > 0 && (
        <section key={key} data-testid={`release-${key}`}>
          <Badge tone={tone}>{label}</Badge>
          <ul className="mt-1.5 list-disc space-y-1 ps-5 text-sm leading-6 text-ink-700">
            {r[key].slice(0, limit).map((x) => <li key={x.text}>{trx(x.text)}</li>)}
          </ul>
          {limit !== undefined && r[key].length > limit && <p className="ps-5 text-xs text-ink-500">{tr('و {0} مورد دیگر', localDigits(r[key].length - limit))}</p>}
        </section>
      ))}
    </div>
  );
}

const About = ({ r }: { r: SystemRelease }) => (
  <p className="text-xs text-ink-500">{tr('نسخهٔ {0}', localDigits(r.version))} · {tr('نصب: {0}', formatDateTime(r.deployedAt))}</p>
);

export default function SystemUpdates() {
  const q = useQuery<{ items: SystemRelease[]; latest: number }>({ queryKey: ['/system-updates'], queryFn: () => apiGet('/system-updates') });
  const latest = q.data?.items.slice(0, q.data.latest) ?? [];
  const earlier = q.data?.items.slice(q.data.latest) ?? [];
  return (
    <>
      <PageHeader title={tr('به‌روزرسانی‌های سامانه')} subtitle={tr('آنچه در نسخه‌های تازهٔ هیوامیس افزوده، بهتر یا درست شده است')}
        actions={<Link to="/me#system-notice" className="text-sm text-brand-700 underline">{tr('تنظیم پنجرهٔ روزانه')}</Link>} />
      <PageBody className="space-y-5">
        {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorBlock error={q.error} onRetry={() => void q.refetch()} /> : !latest.length ? (
          <Card><EmptyState title={tr('هنوز نسخه‌ای ثبت نشده است')} description={tr('با نصب نسخهٔ بعدی، شرح آن همین‌جا می‌آید.')} /></Card>
        ) : (
          <>
            <div data-testid="latest-releases" data-tour="system-releases" className="grid items-start gap-5 lg:grid-cols-3">
              {latest.map((r) => (
                <Card key={r.version} title={trx(r.title)} action={<Badge tone="success">{tr('نصب‌شده')}</Badge>}>
                  <div className="space-y-3 p-4" data-testid="release">
                    <About r={r} />
                    <p className="text-sm leading-6 text-ink-700">{trx(r.description)}</p>
                    <ReleaseNotes r={r} />
                    {r.modules.length > 0 && (
                      <div>
                        <p className="text-xs font-semibold text-ink-500">{tr('بخش‌های تغییرکرده')}</p>
                        <div className="mt-1 flex flex-wrap gap-1.5">{r.modules.map((m) => <Badge key={m}>{trx(m)}</Badge>)}</div>
                      </div>
                    )}
                  </div>
                </Card>
              ))}
            </div>
            {earlier.length > 0 && (
              <Card title={tr('نسخه‌های پیشین')}>
                <div className="divide-y divide-ink-100">
                  {earlier.map((r) => (
                    <details key={r.version} className="px-4 py-3">
                      <summary className="cursor-pointer text-sm font-semibold text-ink-800">{trx(r.title)}<span className="ms-2 inline-block font-normal"><About r={r} /></span></summary>
                      <div className="mt-3 space-y-3"><p className="text-sm leading-6 text-ink-700">{trx(r.description)}</p><ReleaseNotes r={r} /></div>
                    </details>
                  ))}
                </div>
              </Card>
            )}
          </>
        )}
      </PageBody>
    </>
  );
}

interface Notice { day: string; due: boolean; enabled: boolean; items: SystemRelease[] }

/** What is new, once a calendar day, right after signing in; that it was shown is recorded on the server. */
export function SystemNotice() {
  const auth = useMaybeAuth();
  const may = !!auth?.user && auth.can('system.updates');
  const navigate = useNavigate();
  const { data } = useQuery<Notice>({
    queryKey: ['/me/system-notice'], queryFn: () => apiGet('/me/system-notice'), enabled: may,
    staleTime: Infinity, refetchOnWindowFocus: false, retry: false,
  });
  const [open, setOpen] = useState(false);
  const recorded = useRef(false);
  useEffect(() => {
    if (!data?.due || recorded.current) return;
    recorded.current = true;
    setOpen(true);
    // Recorded as soon as it is on the screen: a refresh, another page or another device does not show it again today.
    void apiPost('/me/system-notice/seen', {}).catch(() => undefined);
  }, [data]);
  if (!open || !data) return null;
  return (
    <Modal open wide title={tr('تازه‌های سامانه')} onClose={() => setOpen(false)}
      footer={<>
        <Button variant="ghost" onClick={() => setOpen(false)}>{tr('بستن')}</Button>
        <Button variant="primary" onClick={() => { setOpen(false); navigate('/system-updates'); }}>{tr('دیدن شرح کامل')}</Button>
      </>}>
      <div data-testid="system-notice" className="space-y-4">
        {data.items.map((r) => (
          <section key={r.version} className="space-y-2 rounded-xl p-4 ring-1 ring-inset ring-ink-200">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-ink-900">{trx(r.title)}</h3>
              {r.isNew && <Badge tone="success">{tr('تازه')}</Badge>}
            </div>
            <About r={r} />
            <ReleaseNotes r={r} limit={3} />
          </section>
        ))}
        <p className="text-xs text-ink-500">
          {tr('این پنجره روزی یک بار نشان داده می‌شود.')} <Link to="/me#system-notice" onClick={() => setOpen(false)} className="text-brand-700 underline">{tr('تنظیم پنجرهٔ روزانه')}</Link>
        </p>
      </div>
    </Modal>
  );
}

/** The person's choice: the daily window, or only the page. */
export function SystemNoticeSettings() {
  const auth = useMaybeAuth();
  const may = !!auth?.user && auth.can('system.updates');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery<{ enabled: boolean }>({ queryKey: ['/me/preferences/system-notice'], queryFn: () => apiGet('/me/preferences/system-notice'), enabled: may });
  if (!may) return null;
  const save = async (enabled: boolean) => {
    try {
      await apiPut('/me/preferences/system-notice', { enabled });
      await qc.invalidateQueries({ queryKey: ['/me/preferences/system-notice'] });
      toast(tr('تنظیم پنجرهٔ روزانه ذخیره شد.'));
    } catch (e: any) { toast(e?.message ?? tr('ذخیره نشد.'), 'danger'); }
  };
  return (
    <Card title={tr('تازه‌های سامانه')} subtitle={tr('پس از ورود، روزی یک بار')}>
      <div id="system-notice" data-testid="system-notice-settings" className="p-5">
        {!q.data ? <LoadingBlock /> : (
          <Checkbox label={tr('تازه‌های سامانه پس از ورود نشان داده شود')} checked={q.data.enabled ?? true} onChange={(e) => void save(e.target.checked)} />
        )}
      </div>
    </Card>
  );
}
