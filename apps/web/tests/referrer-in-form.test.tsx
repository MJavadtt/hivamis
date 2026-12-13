import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../src/components/ui';
import { EntitySelect } from '../src/pages/Forms';

/** Phase 14 (ADR-143): the lead registration form adds a partner company or marketer where it is picked. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mount(entity: 'marketer' | 'partner', may: { canManageMarketers: boolean; canAddPartners: boolean }) {
  const sent: { method: string; path: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const p = url.pathname.replace('/api/v1', '');
    const method = init?.method ?? 'GET';
    sent.push({ method, path: p, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (p === '/leads/source-options') return json({ kinds: [], channels: [], salesTeam: [], staff: [], marketers: [], partners: [], ...may });
    if (p === '/lead-referrers' && method === 'POST') return json({ id: 'r-new' }, 201);
    if (p === '/lead-referrers') return json({ items: [], total: 0 });
    return json({});
  }));
  const picked: string[] = [];
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><MemoryRouter><EntitySelect entity={entity} value="" onChange={(v) => picked.push(v)} /></MemoryRouter></ToastProvider>
    </QueryClientProvider>,
  );
  return { sent, picked };
}

describe('A marketer or partner added inside the lead form', () => {
  it('adds a partner company by its name and picks it', async () => {
    const { sent, picked } = mount('partner', { canManageMarketers: false, canAddPartners: true });
    fireEvent.click(await screen.findByTestId('quick-add-PARTNER'));
    fireEvent.change(screen.getByLabelText(/نام شرکت همکار/), { target: { value: 'آژانس رویداد کیش' } });
    fireEvent.click(screen.getByRole('button', { name: 'افزودن و انتخاب' }));
    await waitFor(() => expect(picked).toEqual(['r-new']));
    expect(sent.find((x) => x.method === 'POST')?.body).toEqual({ kind: 'PARTNER', name: 'آژانس رویداد کیش' });
  });

  it('offers no marketer to someone who does not keep that list', async () => {
    mount('marketer', { canManageMarketers: false, canAddPartners: true });
    await waitFor(() => expect(screen.getByRole('combobox')).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('quick-add-MARKETER')).toBeNull();
  });
});
