import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../src/components/ui';
import { AuthProvider } from '../src/lib/auth';
import { LocaleProvider } from '../src/lib/locale';
import { markSignedIn, setAccessToken } from '../src/lib/api';
import { TaskMembers } from '../src/components/TaskMembers';

/** ADR-138: people who share a task beside its one assignee — added and removed by whoever assigns tasks. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const me = (permissions: string[]) => ({ id: 'u1', email: 'a@hiva.local', fullName: 'مدیر اکانت', jobTitle: null, locale: 'fa', mustChangePassword: false, department: null, organization: { id: 'o', name: 'o', currency: 'IRR' }, roles: ['ACCOUNT_MANAGER'], permissions });

beforeEach(() => localStorage.clear());

function mount(permissions: string[], members: unknown[]) {
  setAccessToken('t'); markSignedIn(true);
  const sent: { method: string; path: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const p = url.pathname.replace('/api/v1', '');
    const method = init?.method ?? 'GET';
    sent.push({ method, path: p + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (p === '/auth/refresh') return json({ accessToken: 't' });
    if (p === '/auth/me') return json(me(permissions));
    if (p === '/tasks/t1/members' && method === 'GET') return json(members);
    if (p === '/tasks/t1/members' && method === 'POST') return json({ id: 'm2' }, 201);
    if (p === '/users') return json({ items: [{ id: 'u-main', fullName: 'مسئول اصلی' }, { id: 'u-shared', fullName: 'همکار فعلی' }, { id: 'u-new', fullName: 'نگار امینی' }], total: 3, page: 1, pageSize: 200 });
    return json({});
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><LocaleProvider><AuthProvider><MemoryRouter>
        <TaskMembers taskId="t1" assigneeId="u-main" finished={false} />
      </MemoryRouter></AuthProvider></LocaleProvider></ToastProvider>
    </QueryClientProvider>,
  );
  return sent;
}

describe('Co-assignees on a task', () => {
  it('offers only people not already on it, from the active list, and adds the one chosen', async () => {
    const sent = mount(['task.read', 'task.assign'], [{ id: 'm1', user: { id: 'u-shared', fullName: 'همکار فعلی', jobTitle: null }, addedBy: null }]);
    expect(await screen.findByText('همکار فعلی')).toBeTruthy();
    const select = await screen.findByLabelText('همکار تازه');
    await waitFor(() => expect(screen.getByRole('option', { name: 'نگار امینی' })).toBeTruthy());
    expect(screen.queryByRole('option', { name: 'مسئول اصلی' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'همکار فعلی' })).toBeNull();
    expect(sent.some((x) => x.path.startsWith('/users') && x.path.includes('active=true'))).toBe(true);

    fireEvent.change(select, { target: { value: 'u-new' } });
    fireEvent.click(screen.getByRole('button', { name: 'افزودن' }));
    await waitFor(() => expect(sent.find((x) => x.method === 'POST' && x.path === '/tasks/t1/members')?.body).toEqual({ userId: 'u-new' }));
  });

  it('shows who shares the task, without the controls, to someone who cannot assign', async () => {
    mount(['task.read'], [{ id: 'm1', user: { id: 'u-shared', fullName: 'همکار فعلی', jobTitle: 'طراح' }, addedBy: null }]);
    expect(await screen.findByText('همکار فعلی')).toBeTruthy();
    expect(screen.queryByLabelText('همکار تازه')).toBeNull();
    expect(screen.queryByText('برداشتن')).toBeNull();
  });
});
