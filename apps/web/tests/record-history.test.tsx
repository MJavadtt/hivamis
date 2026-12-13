import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecordHistory } from '../src/components/RecordHistory';
import { AuthProvider } from '../src/lib/auth';
import { markSignedIn, setAccessToken } from '../src/lib/api';

/**
 * The history panel renders the audit trail as evidence: each change with its actor, field by
 * field, states by their Persian label, and withheld figures as withheld rather than blank.
 */
const history = {
  withheld: ['cost'],
  names: { '11111111-2222-4333-8444-555555555555': 'مریم احمدی' },
  events: [
    { id: 'e1', at: '2026-09-05T05:30:00.000Z', action: 'CREATE', reason: null, actorName: 'سارا کریمی', changes: [], details: null },
    { id: 'e0', at: '2026-09-05T06:00:00.000Z', action: 'EXPORT', reason: null, actorName: 'سارا کریمی', changes: [], details: { format: 'pdf', included: [{ kind: 'lead' }] } },
    {
      id: 'e2', at: '2026-09-06T06:00:00.000Z', action: 'UPDATE', reason: null, actorName: 'سارا کریمی', details: null,
      changes: [
        { field: 'estimatedValue', before: '1000000', after: '2500000' },
        { field: 'totalCost', withheld: 'cost' },
        { field: 'accountOwnerId', before: null, after: '11111111-2222-4333-8444-555555555555' },
        { field: 'salesOwnerId', before: '99999999-2222-4333-8444-555555555555', after: null },
        { field: 'updatedAt', before: '2026-09-05T05:30:00.000Z', after: '2026-09-06T06:00:00.000Z' },
        { field: 'members', before: [], after: ['11111111-2222-4333-8444-555555555555'] },
      ],
    },
    {
      id: 'e4', at: '2026-09-06T07:00:00.000Z', action: 'TRANSITION_BLOCKED', reason: null, actorName: 'سارا کریمی', changes: [],
      details: { action: 'qualify', guard: 'lead.contactRecorded', messageFa: 'شمارهٔ تماس ثبت نشده است.' },
    },
    {
      id: 'e3', at: '2026-09-07T07:00:00.000Z', action: 'STATE_TRANSITION', reason: 'تماس گرفته شد', actorName: 'رضا شریفی', details: null,
      changes: [{ field: 'state', before: 'NEW', after: 'CONTACTED' }],
    },
  ],
};

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function mount() {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    return json(history);
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <RecordHistory entityType="lead" entityId="lead-1" />
    </QueryClientProvider>,
  );
  return urls;
}

describe('Record history panel', () => {
  it('fetches nothing until opened, then asks for the record’s history', async () => {
    const urls = mount();
    expect(urls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'تاریخچه' }));
    await screen.findByTestId('history-timeline');
    expect(urls.some((u) => u.includes('/history/lead/lead-1'))).toBe(true);
  });

  it('shows changes newest first, with actor, action and the before → after of each field', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'تاریخچه' }));
    const list = await screen.findByTestId('history-timeline');
    const items = [...list.querySelectorAll(':scope > li')];
    expect(items).toHaveLength(5);
    expect(items[0]!.textContent).toContain('تغییر وضعیت');
    expect(items[0]!.textContent).toContain('رضا شریفی');
    expect(items[0]!.textContent).toContain('تماس گرفته شد');
    // States by their label, not their code.
    expect(items[0]!.textContent).toContain('جدید');
    expect(items[0]!.textContent).not.toContain('CONTACTED');
    // Amounts in Persian digits, grouped as everywhere else (ADR-142).
    expect(items[2]!.textContent).toContain('۱,۰۰۰,۰۰۰');
    expect(items[2]!.textContent).toContain('۲,۵۰۰,۰۰۰');
    expect(items[4]!.textContent).toContain('ایجاد');
  });

  it('shows an event about the record as details, not as changed fields', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'تاریخچه' }));
    await screen.findByTestId('history-timeline');
    const details = screen.getAllByTestId('history-details').find((d) => d.textContent!.includes('pdf'))!;
    expect(details.textContent).toContain('قالب: pdf');
    expect(details.textContent).not.toContain('format');
    expect(details.textContent).not.toContain('included');   // nested metadata is not a field
    expect(details.closest('li')!.querySelector('ul')).toBeNull();
  });

  it('shows a withheld figure as withheld, never as an empty change', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'تاریخچه' }));
    const list = await screen.findByTestId('history-timeline');
    expect(list.textContent).toContain('بهای تمام‌شده');
    expect(list.textContent).toContain('خارج از سطح دسترسی');
  });

  it('ADR-142: names fields and people as people read them — no key, id or plumbing', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'تاریخچه' }));
    const list = await screen.findByTestId('history-timeline');
    const text = list.textContent!;
    expect(text).toContain('مالک اکانت');
    expect(text).toContain('مریم احمدی');
    expect(text).toContain('همکاران');
    // An id that names nothing in this organisation is said so, never printed.
    expect(text).toContain('مورد حذف‌شده یا نامشخص');
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    for (const key of ['accountOwnerId', 'salesOwnerId', 'estimatedValue', 'totalCost', 'updatedAt', 'members']) expect(text).not.toContain(key);
    // The record's plumbing (updatedAt) is not shown at all.
    expect(text).not.toContain('زمان به‌روزرسانی');
    // Every event and workflow step by its name: a blocked step reads «گذار متوقف‌شده», «واجد شرایط».
    expect(text).toContain('گذار متوقف‌شده');
    expect(text).toContain('اقدام: واجد شرایط');
    for (const code of ['TRANSITION_BLOCKED', 'qualify', 'lead.contactRecorded', 'guard']) expect(text).not.toContain(code);
    // No technical view for someone without the audit permission.
    expect(screen.queryByTestId('history-technical')).toBeNull();
  });

  it('asks for the record as of the chosen instant', async () => {
    const urls = mount();
    fireEvent.click(screen.getByRole('button', { name: 'تاریخچه' }));
    await screen.findByTestId('history-timeline');
    const input = document.getElementById('history-as-of') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '۱۴۰۵/۰۶/۱۵ ۱۰:۳۰' } });
    fireEvent.blur(input);
    await waitFor(() => expect(urls.some((u) => u.includes('/history/lead/lead-1/at?'))).toBe(true));
    const at = urls.find((u) => u.includes('/at?'))!;
    expect(at).toMatch(/ts=2026-09-06T/);
  });

  it('ADR-142: the audit role can still see the stored keys and ids, in a technical view it chooses', async () => {
    setAccessToken('t'); markSignedIn(true);
    const me = { id: 'u-aud', email: 'a@hiva.local', fullName: 'حسابرس', roles: ['AUDITOR'], permissions: ['admin.audit', 'crm.lead.read'], locale: 'fa' };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/auth/refresh')) return json({ accessToken: 't', refreshToken: 'r' });
      if (url.includes('/auth/me')) return json(me);
      return json(history);
    }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AuthProvider><RecordHistory entityType="lead" entityId="lead-1" /></AuthProvider></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'تاریخچه' }));
    const list = await screen.findByTestId('history-timeline');
    expect(list.textContent).toContain('مالک اکانت');
    fireEvent.click(await screen.findByTestId('history-technical'));
    await waitFor(() => expect(list.textContent).toContain('accountOwnerId'));
    expect(list.textContent).toContain('11111111-2222-4333-8444-555555555555');
    expect(list.textContent).toContain('updatedAt');
  });
});
