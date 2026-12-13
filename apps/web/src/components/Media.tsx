import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MEDIA_CHANNELS, MEDIA_CHANNEL_LABELS, type MediaChannel } from '@hiva/contracts';
import { apiGet, apiPost } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Code, WorkflowActions } from './common';
import { CurrencySelect, FxPreview, money } from './Fx';
import { JalaliDateInput } from './JalaliDateInput';
import { AttachButton, onRecord } from './RecordFiles';
import { Badge, Button, Card, EmptyState, Field, Input, Modal, Select, StateBadge, StatTile, Table, Td, Th, Tr, useToast } from './ui';
import { formatCurrency, formatDate, localDateOnly, localDigits } from '../lib/format';
import { loc, tr, trx } from '../i18n';
import { AmountInput } from './AmountInput';

/* Roadmap #31 — media bought on a client's behalf: the vendor's net passes through, the commission is the agency's. */

export const channelFa = (c: string) => trx(MEDIA_CHANNEL_LABELS[c as MediaChannel] ?? c);
const MEDIA_UNITS = ['ME', 'A', 'M'];

interface MediaOrder {
  id: string; code: string; state: string; channel: string; placement: string; flightStart: string; flightEnd: string;
  pricingModel: 'COMMISSION' | 'MARKUP'; commissionPercent: string; currency: string;
  clientAmount: string; netAmount: string; agencyRevenue: string; originalClientAmount: string | null; originalNetAmount: string | null;
  vendorInvoiceAmount: string | null; vendorInvoiceNumber: string | null; discrepancyNote: string | null; proofNote: string | null;
  supplier: { id: string; name: string }; clientInvoice: { id: string; number: string } | null;
  availableTransitions: any[];
}

/** Commission under COMMISSION, markup under MARKUP — named as the deal names it. */
const pctLabel = (o: Pick<MediaOrder, 'pricingModel' | 'commissionPercent'>) =>
  tr('{0} {1}٪', o.pricingModel === 'COMMISSION' ? tr('کمیسیون') : tr('کارمزد'), localDigits(Number(o.commissionPercent)));

export function ProjectMedia({ projectId }: { projectId: string }) {
  const { can, user } = useAuth();
  const qc = useQueryClient();
  const { data } = useQuery<{ items: MediaOrder[] }>({ queryKey: ['/media-orders', projectId], queryFn: () => apiGet('/media-orders', { projectId, pageSize: 100 }) });
  const [creating, setCreating] = useState(false);
  const [invoicing, setInvoicing] = useState<MediaOrder | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['/media-orders', projectId] });
  const orders = data?.items ?? [];
  const live = orders.filter((o) => o.state !== 'CANCELLED');
  const total = (k: 'clientAmount' | 'netAmount' | 'agencyRevenue') => live.reduce((s, o) => s + Number(o[k]), 0);
  const billable = orders.filter((o) => ['BOOKED', 'AIRED', 'RECONCILED'].includes(o.state) && !o.clientInvoice);
  const mayBuy = can('media.buy') && (can('pricing.set_price') || MEDIA_UNITS.includes(user?.department?.code ?? ''));
  const [billing, setBilling] = useState(false);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-3">
        <StatTile label={tr('صورت‌حساب مشتری بابت رسانه')} value={formatCurrency(total('clientAmount'))} />
        <StatTile label={tr('عبوری به رسانه‌ها')} value={formatCurrency(total('netAmount'))} hint={tr('درآمد آژانس نیست')} />
        <StatTile label={tr('سهم آژانس')} value={formatCurrency(total('agencyRevenue'))} tone="success" hint={tr('هنگام پخش شناسایی می‌شود')} />
      </div>
      <Card title={tr('سفارش‌های خرید رسانه')}
        action={<div className="flex gap-2">
          {can('finance.invoice') && selected.length > 0 && <Button size="sm" variant="secondary" onClick={() => setBilling(true)}>{tr('صورت‌حساب {0} سفارش', localDigits(selected.length))}</Button>}
          {mayBuy && <Button size="sm" variant="primary" onClick={() => setCreating(true)}>{tr('سفارش رسانهٔ تازه')}</Button>}
        </div>}>
        {!orders.length ? <EmptyState title={tr('سفارش رسانه‌ای ثبت نشده')} /> : (
          <Table>
            <thead className="bg-ink-50/60"><tr><Th /><Th>{tr('سفارش')}</Th><Th>{tr('رسانه')}</Th><Th>{tr('پخش')}</Th><Th>{tr('مشتری / عبوری / آژانس')}</Th><Th>{tr('صورت‌حساب')}</Th><Th>{tr('وضعیت')}</Th><Th /></tr></thead>
            <tbody data-testid="media-orders">
              {orders.map((o) => (
                <Tr key={o.id}>
                  <Td>{can('finance.invoice') && billable.includes(o) && (
                    <input type="checkbox" aria-label={tr('انتخاب {0}', o.code)} checked={selected.includes(o.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, o.id] : selected.filter((x) => x !== o.id))} />
                  )}</Td>
                  <Td className="text-xs"><Code>{o.code}</Code><p className="mt-0.5 text-ink-700">{channelFa(o.channel)} — {o.placement}</p></Td>
                  <Td className="text-xs">{o.supplier.name}<p className="text-[12px] text-ink-400">{pctLabel(o)}</p></Td>
                  <Td className="text-xs">{tr('{0} تا {1}', formatDate(o.flightStart), formatDate(o.flightEnd))}</Td>
                  <Td className="text-xs">
                    {money(o.originalClientAmount ?? o.clientAmount, o.currency)}
                    <p className="text-[12px] text-ink-400">{tr('عبوری {0} · آژانس {1}', money(o.originalNetAmount ?? o.netAmount, o.currency), formatCurrency(o.agencyRevenue))}</p>
                  </Td>
                  <Td className="text-xs">{o.clientInvoice ? <span className="ltr whitespace-nowrap">{o.clientInvoice.number}</span> : <span className="text-ink-400">—</span>}
                    {o.vendorInvoiceAmount != null && <p className="text-[12px] text-ink-500">{tr('رسانه: {0}', money(o.vendorInvoiceAmount, o.currency))}</p>}
                  </Td>
                  <Td><StateBadge state={o.state} /></Td>
                  <Td>
                    <div className="flex flex-wrap items-center gap-1">
                      <AttachButton target={onRecord('mediaOrder', o.id)} title={o.code} />
                      {can('finance.payment') && ['BOOKED', 'AIRED'].includes(o.state) && <Button size="sm" variant="ghost" onClick={() => setInvoicing(o)}>{tr('صورت‌حساب رسانه')}</Button>}
                      <WorkflowActions entity="mediaOrder" id={o.id} transitions={o.availableTransitions} onDone={() => void refresh()} />
                    </div>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {creating && <NewMediaOrder projectId={projectId} onClose={() => setCreating(false)} />}
      {invoicing && <VendorInvoice order={invoicing} onClose={() => setInvoicing(null)} />}
      {billing && <BillMedia projectId={projectId} orders={orders.filter((o) => selected.includes(o.id))} onClose={(done) => { setBilling(false); if (done) setSelected([]); }} />}
    </div>
  );
}

/** The intermediary invoice: the client billed for the chosen orders, pass-through and commission apart. */
function BillMedia({ projectId, orders, onClose }: { projectId: string; orders: MediaOrder[]; onClose: (done: boolean) => void }) {
  const [v, setV] = useState({ number: '', issueDate: localDateOnly(new Date()), taxPercent: '0' });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const currency = orders[0]?.currency ?? 'IRR';
  const net = orders.reduce((s, o) => s + Number(o.originalNetAmount ?? o.netAmount), 0);
  const client = orders.reduce((s, o) => s + Number(o.originalClientAmount ?? o.clientAmount), 0);
  // ADR-145: left empty, the server gives the next invoice number of the year.
  const nextNumber = useQuery<{ number: string }>({
    queryKey: ['/invoices/next-number', 'INVOICE', v.issueDate],
    queryFn: () => apiGet('/invoices/next-number', { kind: 'INVOICE', issueDate: v.issueDate || undefined }), staleTime: 15_000,
  }).data?.number;
  const save = async () => {
    setBusy(true);
    try {
      await apiPost(`/projects/${projectId}/media-billing`, { orderIds: orders.map((o) => o.id), number: v.number.trim() || undefined, issueDate: v.issueDate, taxPercent: Number(v.taxPercent || 0) });
      toast(tr('صورت‌حساب رسانه صادر شد: هزینهٔ عبوری و کمیسیون در ردیف‌های جدا.'));
      await qc.invalidateQueries(); onClose(true);
    } catch (e: any) {
      toast([e?.message, ...((e?.body?.details?.problems as string[]) ?? [])].filter(Boolean).join(' — '), 'danger');
    } finally { setBusy(false); }
  };
  return (
    <Modal open title={tr('صورت‌حساب رسانه به مشتری')} onClose={() => onClose(false)}
      footer={<><Button variant="ghost" onClick={() => onClose(false)}>{tr('انصراف')}</Button><Button variant="primary" loading={busy} onClick={() => void save()}>{tr('صدور')}</Button></>}>
      <div className="grid gap-3">
        <p className="rounded-lg bg-ink-50 px-3 py-2 text-xs text-ink-700" data-testid="media-bill-split">{tr('{0} سفارش: هزینهٔ عبوری رسانه {1} + {2} آژانس {3} =', localDigits(orders.length), money(net, currency), orders[0]?.pricingModel === 'MARKUP' ? tr('کارمزد') : tr('کمیسیون'), money(client - net, currency))}{' '}<strong>{money(client, currency)}</strong>
        </p>
        <Field label={tr('شمارهٔ صورت‌حساب')} hint={nextNumber ? tr('خالی بگذارید تا «{0}» داده شود.', nextNumber) : undefined}>
          <Input value={v.number} onChange={(e) => setV({ ...v, number: e.target.value })} className="ltr" aria-label={tr('شمارهٔ صورت‌حساب')} placeholder={nextNumber ?? tr('خودکار')} />
        </Field>
        <Field label={tr('تاریخ صدور')}><JalaliDateInput mode="date" value={v.issueDate} onChange={(d) => setV({ ...v, issueDate: d || v.issueDate })} /></Field>
        <Field label={tr('مالیات (٪)')}><Input type="number" value={v.taxPercent} onChange={(e) => setV({ ...v, taxPercent: e.target.value })} className="ltr" aria-label={tr('مالیات')} /></Field>
      </div>
    </Modal>
  );
}

function NewMediaOrder({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const today = localDateOnly(new Date());
  const [v, setV] = useState({ supplierId: '', channel: 'TV', placement: '', flightStart: today, flightEnd: today, pricingModel: 'COMMISSION', amount: '', commissionPercent: '15', currency: 'IRR' });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const { data: suppliers } = useQuery<{ items: { id: string; name: string; departmentCode: string | null }[] }>({ queryKey: ['/suppliers', 'media'], queryFn: () => apiGet('/suppliers', { pageSize: 200 }) });
  const amount = Number(v.amount || 0), pct = Number(v.commissionPercent || 0) / 100;
  const client = v.pricingModel === 'COMMISSION' ? amount : amount * (1 + pct);
  const net = v.pricingModel === 'COMMISSION' ? amount * (1 - pct) : amount;
  const save = async () => {
    setBusy(true);
    try {
      await apiPost('/media-orders', { projectId, ...v, amount, commissionPercent: Number(v.commissionPercent) });
      toast(tr('سفارش رسانه ثبت شد (پیش‌نویس).')); await qc.invalidateQueries(); onClose();
    } catch (e: any) { toast(e?.message ?? tr('ثبت ناموفق بود.'), 'danger'); } finally { setBusy(false); }
  };
  return (
    <Modal open wide title={tr('سفارش خرید رسانه')} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{tr('انصراف')}</Button><Button variant="primary" loading={busy} disabled={!v.supplierId || v.placement.trim().length < 3 || !(amount > 0)} onClick={() => void save()}>{tr('ثبت')}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr('رسانه (تأمین‌کننده)')} required>
          <Select value={v.supplierId} onChange={(e) => setV({ ...v, supplierId: e.target.value })} aria-label={tr('رسانه')}>
            <option value="">—</option>
            {(suppliers?.items ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label={tr('نوع رسانه')}>
          <Select value={v.channel} onChange={(e) => setV({ ...v, channel: e.target.value })} aria-label={tr('نوع رسانه')}>
            {MEDIA_CHANNELS.map((c) => <option key={c} value={c}>{channelFa(c)}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2"><Field label={tr('جایگاه و شرح')} required><Input value={v.placement} onChange={(e) => setV({ ...v, placement: e.target.value })} aria-label={tr('جایگاه')} placeholder={tr('مثلاً: تیزر ۳۰ ثانیه، پیش از اخبار ۲۱، ۲۰ نوبت')} /></Field></div>
        <Field label={tr('آغاز پخش')}><JalaliDateInput mode="date" value={v.flightStart} onChange={(d) => setV({ ...v, flightStart: d || v.flightStart })} /></Field>
        <Field label={tr('پایان پخش')}><JalaliDateInput mode="date" value={v.flightEnd} onChange={(d) => setV({ ...v, flightEnd: d || v.flightEnd })} /></Field>
        <Field label={tr('مدل قیمت')} hint={v.pricingModel === 'COMMISSION' ? tr('مشتری ناخالص را می‌پردازد؛ رسانه کمیسیون آژانس را کسر می‌کند') : tr('رسانه خالص را می‌گیرد؛ مشتری خالص به‌علاوهٔ کارمزد آژانس را می‌پردازد')}>
          <Select value={v.pricingModel} onChange={(e) => setV({ ...v, pricingModel: e.target.value })} aria-label={tr('مدل قیمت')}>
            <option value="COMMISSION">{tr('کمیسیون از ناخالص')}</option><option value="MARKUP">{tr('کارمزد روی خالص')}</option>
          </Select>
        </Field>
        <Field label={v.pricingModel === 'COMMISSION' ? tr('درصد کمیسیون') : tr('درصد کارمزد')}><Input type="number" value={v.commissionPercent} onChange={(e) => setV({ ...v, commissionPercent: e.target.value })} className="ltr" aria-label={tr('درصد')} /></Field>
        <Field label={v.pricingModel === 'COMMISSION' ? tr('مبلغ ناخالص رسانه') : tr('مبلغ خالص رسانه')} required><AmountInput value={v.amount} onChange={(x) => setV({ ...v, amount: x })} aria-label={tr('مبلغ رسانه')} /></Field>
        <Field label={tr('ارز')}><CurrencySelect value={v.currency} onChange={(c) => setV({ ...v, currency: c })} /></Field>
      </div>
      {amount > 0 && (
        <p className="mt-3 rounded-lg bg-ink-50 px-3 py-2 text-xs text-ink-700" data-testid="media-split">{tr('مشتری:')}{' '}<strong>{money(client, v.currency)}</strong>{' '}{tr('· عبوری به رسانه: {0} · سهم آژانس:', money(net, v.currency))}{' '}<strong>{money(client - net, v.currency)}</strong>
        </p>
      )}
      <div className="mt-2"><FxPreview currency={v.currency} amount={client} on={null} /></div>
    </Modal>
  );
}

function VendorInvoice({ order, onClose }: { order: MediaOrder; onClose: () => void }) {
  const expected = Number(order.originalNetAmount ?? order.netAmount);
  const [v, setV] = useState({ number: order.vendorInvoiceNumber ?? '', amount: order.vendorInvoiceAmount ?? String(expected), invoiceDate: localDateOnly(new Date()), discrepancyNote: order.discrepancyNote ?? '' });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const diff = Number(v.amount || 0) - expected;
  const off = Math.abs(diff) > Math.max(1, expected * 0.005);
  const save = async () => {
    setBusy(true);
    try {
      await apiPost(`/media-orders/${order.id}/vendor-invoice`, { ...v, amount: Number(v.amount), discrepancyNote: v.discrepancyNote || undefined });
      toast(tr('صورت‌حساب رسانه ثبت شد.')); await qc.invalidateQueries(); onClose();
    } catch (e: any) { toast(e?.message ?? tr('ثبت ناموفق بود.'), 'danger'); } finally { setBusy(false); }
  };
  return (
    <Modal open title={tr('صورت‌حساب رسانه — {0}', order.code)} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{tr('انصراف')}</Button><Button variant="primary" loading={busy} disabled={!v.number.trim() || !(Number(v.amount) > 0)} onClick={() => void save()}>{tr('ثبت')}</Button></>}>
      <div className="grid gap-3">
        <p className="text-xs text-ink-600">{tr('خالص رزروشده:')}{' '}<strong>{money(expected, order.currency)}</strong></p>
        <Field label={tr('شمارهٔ صورت‌حساب رسانه')} required><Input value={v.number} onChange={(e) => setV({ ...v, number: e.target.value })} className="ltr" aria-label={tr('شماره')} /></Field>
        <Field label={tr('مبلغ ({0})', order.currency)} required><AmountInput value={v.amount} onChange={(x) => setV({ ...v, amount: x })} aria-label={tr('مبلغ صورت‌حساب')} /></Field>
        <Field label={tr('تاریخ')}><JalaliDateInput mode="date" value={v.invoiceDate} onChange={(d) => setV({ ...v, invoiceDate: d || v.invoiceDate })} /></Field>
        {off && (
          <>
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="media-discrepancy">{tr('اختلاف با رزرو: {0} — برای تطبیق، دلیل آن را بنویسید.', money(diff, order.currency))}</p>
            <Field label={tr('دلیل اختلاف')}><Input value={v.discrepancyNote} onChange={(e) => setV({ ...v, discrepancyNote: e.target.value })} aria-label={tr('دلیل اختلاف')} /></Field>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ── The organisation's media ──────────────────────────────────────────── */

export function MediaReport() {
  const { data } = useQuery<any>({ queryKey: ['/reports/media'], queryFn: () => apiGet('/reports/media') });
  if (!data) return null;
  if (!data.totals.orders) return <Card title={tr('رسانه')}><EmptyState title={tr('سفارش رسانه‌ای ثبت نشده')} /></Card>;
  const exc = data.exceptions;
  const Exception = ({ title, rows, hint }: { title: string; rows: any[]; hint: string }) => (
    <Card title={`${title} (${localDigits(rows.length)})`} subtitle={hint}>
      {!rows.length ? <p className="px-4 py-3 text-xs text-emerald-700">{tr('موردی نیست.')}</p> : (
        <ul className="divide-y divide-ink-100 text-xs">
          {rows.map((o) => <li key={o.id} className="px-4 py-2"><Code>{o.code}</Code> {o.placement} — {o.supplier.name} — {o.project.name} — {money(o.clientAmount)}{o.discrepancyNote ? <span className="text-ink-500"> — {o.discrepancyNote}</span> : null}</li>)}
        </ul>
      )}
    </Card>
  );
  return (
    <div className="space-y-5" data-testid="media-report">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={tr('صورت‌حساب رسانه به مشتریان')} value={formatCurrency(data.totals.billings)} />
        <StatTile label={tr('عبوری به رسانه‌ها')} value={formatCurrency(data.totals.passThrough)} hint={tr('درآمد آژانس نیست')} />
        <StatTile label={tr('درآمد آژانس از رسانه')} value={formatCurrency(data.totals.revenue)} tone="success" />
        <StatTile label={tr('نرخ مؤثر')} value={data.totals.effectivePercent == null ? '—' : tr('{0}٪', localDigits(data.totals.effectivePercent))} />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        {[[tr('به تفکیک نوع رسانه'), data.byChannel], [tr('به تفکیک رسانه'), data.byVendor]].map(([title, rows]) => (
          <Card key={title as string} title={title as string}>
            <Table>
              <thead className="bg-ink-50/60"><tr><Th /><Th>{tr('صورت‌حساب')}</Th><Th>{tr('عبوری')}</Th><Th>{tr('آژانس')}</Th><Th>{tr('٪')}</Th></tr></thead>
              <tbody>
                {(rows as any[]).map((r) => (
                  <Tr key={r.key}><Td className="text-xs">{loc(r, 'label')}</Td><Td className="text-xs">{formatCurrency(r.billings)}</Td><Td className="text-xs">{formatCurrency(r.passThrough)}</Td><Td className="text-xs">{formatCurrency(r.revenue)}</Td><Td className="text-xs">{r.effectivePercent == null ? '—' : localDigits(r.effectivePercent)}</Td></Tr>
                ))}
              </tbody>
            </Table>
          </Card>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Exception title={tr('پخش‌شده، صورت‌حساب‌نشده')} rows={exc.unbilled} hint={tr('آژانس رسانهٔ مشتری را از جیب خود تأمین می‌کند')} />
        <Exception title={tr('پایان پخش، بی‌گواهی')} rows={exc.unproven} hint={tr('دورهٔ پخش تمام شده و گواهی پخش ثبت نشده')} />
        <Exception title={tr('در انتظار صورت‌حساب رسانه')} rows={exc.awaitingVendorInvoice} hint={tr('بدهی‌ای که هنوز کسی ندیده')} />
        <Exception title={tr('اختلاف با صورت‌حساب رسانه')} rows={exc.discrepancies} hint={tr('رسانه چیزی جز رزرو صورت‌حساب کرده است')} />
      </div>
      <p className="text-[12.5px] text-ink-400"><Badge tone="neutral">{tr('{0} سفارش', localDigits(data.totals.orders))}</Badge>{' '}{tr('— عبوری در درآمد و حاشیهٔ پروژه‌ها شمرده نمی‌شود؛ کمیسیون هنگام پخش شناسایی می‌شود.')}</p>
    </div>
  );
}
