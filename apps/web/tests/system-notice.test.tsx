import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../src/lib/auth';
import { markSignedIn, setAccessToken } from '../src/lib/api';
import { ToastProvider } from '../src/components/ui';
import SystemUpdates, { SystemNotice, type SystemRelease } from '../src/pages/SystemUpdates';

/** ADR-152: the system's own news — a window once a day after signing in, and a page with the whole notes. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const release = (version: string, over: Partial<SystemRelease> = {}): SystemRelease => ({
  version, build: 'abc1234', title: `نسخهٔ ${version}`, description: 'شرح', deployedAt: '2026-12-16T08:00:00.000Z', status: 'SUCCEEDED',
  features: [{ text: 'امکان یک' }, { text: 'امکان دو' }, { text: 'امکان سه' }, { text: 'امکان چهار' }], improvements: [{ text: 'بهبود یک' }], fixes: [{ text: 'رفع یک' }], modules: ['وظایف'], ...over,
});
const three = [release('2026.12.16', { isNew: true }), release('2026.12.14'), release('2026.12.13')];
let sent: string[] = [];

function mount(notice: unknown, permissions = ['system.updates'], at = '/') {
  sent = [];
  setAccessToken('t'); markSignedIn(true);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://localhost').pathname.replace('/api/v1', '');
    sent.push(`${init?.method ?? 'GET'} ${p}`);
    if (p === '/auth/me') return json({ id: 'u1', email: 'a@hiva.local', fullName: 'رضا شریفی', roles: ['ACCOUNT_MANAGER'], permissions, locale: 'fa' });
    if (p === '/me/system-notice') return json(notice);
    if (p === '/system-updates') return json({ items: [...three, release('2026.11.18')], latest: 3 });
    return json({});
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider><ToastProvider><MemoryRouter initialEntries={[at]}>
        <Routes><Route path="/system-updates" element={<SystemUpdates />} /><Route path="*" element={<p>صفحهٔ دیگر</p>} /></Routes>
        <SystemNotice />
      </MemoryRouter></ToastProvider></AuthProvider>
    </QueryClientProvider>,
  );
}
const settle = () => new Promise((r) => setTimeout(r, 40));

describe('The daily window of the system\'s news (ADR-152)', () => {
  it('shows the three latest releases together, what was added, improved and fixed kept apart, and records it', async () => {
    mount({ day: '2026-12-16', due: true, enabled: true, items: three });
    const box = await screen.findByTestId('system-notice');
    expect(within(box).getAllByTestId('release-features')).toHaveLength(3);
    expect(within(box).getAllByTestId('release-improvements')).toHaveLength(3);
    expect(within(box).getAllByTestId('release-fixes')).toHaveLength(3);
    // A window, not the whole notes: three of each, and how many more.
    expect(within(box).queryByText('امکان چهار')).toBeNull();
    expect(within(box).getAllByText('و ۱ مورد دیگر')).toHaveLength(3);
    await waitFor(() => expect(sent.filter((s) => s === 'POST /me/system-notice/seen')).toHaveLength(1));
  });

  it('closes, and opens the whole notes', async () => {
    mount({ day: '2026-12-16', due: true, enabled: true, items: three });
    await screen.findByTestId('system-notice');
    fireEvent.click(screen.getByText('دیدن شرح کامل'));
    await waitFor(() => expect(screen.queryByTestId('system-notice')).toBeNull());
    expect(await screen.findAllByTestId('release')).toHaveLength(3);
    expect(screen.getAllByText('امکان چهار').length).toBeGreaterThanOrEqual(3);
  });

  it('does not show again the same day', async () => {
    mount({ day: '2026-12-16', due: false, enabled: true, items: three });
    await waitFor(() => expect(sent).toContain('GET /me/system-notice'));
    await settle();
    expect(screen.queryByTestId('system-notice')).toBeNull();
    expect(sent).not.toContain('POST /me/system-notice/seen');
  });

  it('does not even ask for someone who may not see it', async () => {
    mount({ due: true, items: three }, ['task.read']);
    await waitFor(() => expect(sent).toContain('GET /auth/me'));
    await settle();
    expect(sent).not.toContain('GET /me/system-notice');
    expect(screen.queryByTestId('system-notice')).toBeNull();
  });
});
