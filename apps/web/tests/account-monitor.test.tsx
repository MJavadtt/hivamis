import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../src/lib/auth';
import { markSignedIn, setAccessToken } from '../src/lib/api';
import { ToastProvider } from '../src/components/ui';
import AccountMonitor, { type Monitor } from '../src/pages/AccountMonitor';

/** Phase 9 (ADR-149): the account team's watch over the work, and a word to the person on a task. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const me = { id: 'am', email: 'am@hiva.local', fullName: 'رضا شریفی', roles: ['ACCOUNT_MANAGER'], permissions: ['project.read', 'task.assign', 'task.read'], locale: 'fa' };
const now = new Date().toISOString();
const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
const task = (over: Partial<Monitor['tasks'][number]>) => ({
  id: 't1', code: 'TSK-1', title: 'طرح بیلبورد', state: 'IN_PROGRESS', priority: 'NORMAL', dueDate: old,
  project: { id: 'p1', code: 'PRJ-1', name: 'کمپین آرمان' }, assignee: { id: 'u1', fullName: 'بهراد مهرنیا' },
  overdue: true, issue: false, waitingReview: false, quiet: true, lastActivityAt: old, request: null, availableTransitions: [], ...over,
});
const monitor: Monitor = {
  at: now,
  totals: { projects: 1, open: 2, overdue: 1, issues: 1, waitingReview: 0, quiet: 1, unanswered: 1, unassigned: 0 },
  projects: [{ id: 'p1', code: 'PRJ-1', name: 'کمپین آرمان', state: 'IN_PROGRESS', plannedEnd: now, owner: { id: 'am', fullName: 'رضا شریفی' }, progress: { done: 1, total: 3, percent: 33 }, open: 2, overdue: 1, issues: 1, late: false, lastActivityAt: now }],
  tasks: [
    task({}),
    task({ id: 't2', code: 'TSK-2', title: 'متن رادیو', state: 'BLOCKED', overdue: false, issue: true, quiet: false, lastActivityAt: now, dueDate: null, assignee: { id: 'u2', fullName: 'نگار کاظمی' }, request: { id: 'r1', at: now, by: 'رضا شریفی', message: null } }),
  ],
  people: [{ id: 'u1', fullName: 'بهراد مهرنیا', open: 1, overdue: 1, issues: 0, quiet: 1, waiting: 0 }, { id: 'u2', fullName: 'نگار کاظمی', open: 1, overdue: 0, issues: 1, quiet: 0, waiting: 1 }],
} as Monitor;

describe('Account monitoring (ADR-149)', () => {
  it('lists the open work, filters to what is late, and asks the person on a task for news', async () => {
    setAccessToken('t'); markSignedIn(true);
    const sent: { method: string; path: string; body: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname.replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      if (method !== 'GET') sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path === '/auth/me') return json(me);
      if (path === '/account-monitor') return json(monitor);
      if (path.endsWith('/request-update')) return json({ id: 'r2' }, 201);
      return json({});
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthProvider><ToastProvider><MemoryRouter><AccountMonitor /></MemoryRouter></ToastProvider></AuthProvider>
      </QueryClientProvider>,
    );
    const rows = await screen.findByTestId('monitor-tasks');
    expect(within(rows).getAllByRole('row')).toHaveLength(2);
    // The one already asked shows it is waiting; the other offers to ask.
    expect(within(rows).getByText(/منتظر پاسخ از/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /دیرکرد/ }));
    expect(within(screen.getByTestId('monitor-tasks')).getAllByRole('row')).toHaveLength(1);

    fireEvent.click(within(screen.getByTestId('monitor-tasks')).getByRole('button', { name: 'درخواست به‌روزرسانی' }));
    fireEvent.change(screen.getByLabelText('پیام'), { target: { value: 'تا فردا آماده است؟' } });
    fireEvent.click(screen.getByRole('button', { name: 'فرستادن' }));
    await waitFor(() => expect(sent.find((s) => s.path === '/tasks/t1/request-update')?.body).toEqual({ message: 'تا فردا آماده است؟' }));
  });
});
