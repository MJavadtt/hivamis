import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../src/lib/auth';
import { markSignedIn, setAccessToken } from '../src/lib/api';
import { ToastProvider } from '../src/components/ui';
import MyHistory from '../src/pages/MyHistory';

/** Phase 8 (ADR-150): one's own record of work, and what is out of reach listed only by its date. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const me = { id: 'u1', email: 'designer@hiva.local', fullName: 'بهراد مهرنیا', roles: ['DESIGNER'], permissions: ['task.read'], locale: 'fa' };
const now = new Date().toISOString();

describe('My history (ADR-150)', () => {
  it('shows the counts, a task one has, a task handed on out of reach, and the steps one took', async () => {
    setAccessToken('t'); markSignedIn(true);
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname.replace('/api/v1', '');
      asked.push(`${path}${url.search}`);
      if (path === '/auth/me') return json(me);
      if (path === '/me/history') return json({ person: { id: 'u1', fullName: 'بهراد مهرنیا' }, self: true, counts: { tasks: 6, tasksOpen: 1, tasksDone: 3, tasksPast: 1, projects: 2, notes: 4, files: 0, changes: 9, steps: 6 } });
      if (path === '/me/history/tasks') return json({ total: 2, page: 1, pageSize: 25, items: [
        { id: 't1', code: 'TSK-1', title: 'پوستر نوروز', state: 'IN_PROGRESS', dueDate: now, closedAt: null, updatedAt: now, project: { id: 'p1', code: 'PRJ-1', name: 'کمپین آرمان' }, assignee: { id: 'u1', fullName: 'بهراد مهرنیا' }, role: 'ASSIGNEE', handedAt: null, hidden: false },
        { id: null, code: null, title: null, state: null, dueDate: null, closedAt: null, updatedAt: now, project: null, assignee: null, role: 'PAST', handedAt: now, hidden: true },
      ] });
      if (path === '/me/history/changes') return json({ total: 1, page: 1, pageSize: 25, items: [
        { id: 'a1', at: now, action: 'STATE_TRANSITION', entityType: 'task', entityId: 't1', name: 'TSK-1 — پوستر نوروز', fields: [], from: 'ACCEPTED', to: 'IN_PROGRESS', reason: null, hidden: false },
      ] });
      return json({});
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthProvider><ToastProvider><MemoryRouter initialEntries={['/my-history']}><MyHistory /></MemoryRouter></ToastProvider></AuthProvider>
      </QueryClientProvider>,
    );
    const counts = await screen.findByTestId('history-counts');
    expect(counts.textContent).toContain('سپرده‌شده به دیگران');
    const list = await screen.findByTestId('history-list');
    expect(within(list).getByText('پوستر نوروز')).toBeTruthy();
    // The one out of reach: by its date, without a title or a link.
    expect(within(list).getByText('روی رکوردی که دیگر در دسترس شما نیست')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /تغییرها و مراحل/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'فقط مرحله‌ها' }));
    await waitFor(() => expect(asked.some((a) => a.startsWith('/me/history/changes') && a.includes('which=steps'))).toBe(true));
    expect(await screen.findByText('TSK-1 — پوستر نوروز')).toBeTruthy();
  });
});
