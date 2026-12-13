import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../src/lib/auth';
import { markSignedIn, setAccessToken } from '../src/lib/api';
import { ToastProvider } from '../src/components/ui';
import { DailySummary, updateSentence, type ProjectUpdate } from '../src/pages/ProjectUpdates';

/** Phase 15 (ADR-147): the day's project summary, shown once after signing in, recorded on the server. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const me = { id: 'u1', email: 'am@hiva.local', fullName: 'رضا شریفی', roles: ['ACCOUNT_MANAGER'], permissions: ['project.read'], locale: 'fa' };
const update = (over: Partial<ProjectUpdate>): ProjectUpdate => ({
  id: 'e1', at: new Date().toISOString(), kind: 'OTHER', projectId: 'p1', project: 'PRJ-000040 — کمپین آرمان',
  entityType: 'project', entityId: 'p1', action: 'UPDATE', ...over,
});
let sent: { method: string; path: string; body: any }[] = [];

function mount(summary: Record<string, unknown>) {
  sent = [];
  setAccessToken('t'); markSignedIn(true);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const p = url.pathname.replace('/api/v1', '');
    const method = init?.method ?? 'GET';
    sent.push({ method, path: p, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (p === '/auth/me') return json(me);
    if (p === '/me/daily-summary' && method === 'GET') return json(summary);
    if (p === '/me/daily-summary/seen') return json({ day: '2026-12-13', shownAt: new Date().toISOString() });
    return json({});
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider><ToastProvider><MemoryRouter><DailySummary /></MemoryRouter></ToastProvider></AuthProvider>
    </QueryClientProvider>,
  );
}

const counts = { NEW_PROJECT: 0, PROJECT_UPDATED: 0, WORKFLOW: 0, TASK_ASSIGNED: 1, DOCUMENT: 0, VERSION: 0, COMMENT: 0, DEADLINE: 1, OTHER: 0 };

describe('The daily project summary (ADR-147)', () => {
  beforeEach(() => { sent = []; });

  it('shows the day\'s summary once and records on the server that it was shown', async () => {
    mount({
      day: '2026-12-13', due: true, enabled: true, total: 2, counts, since: '2026-12-12T08:00:00.000Z',
      items: [
        update({ id: 'e1', kind: 'DEADLINE', fields: ['plannedEnd'], from: '2026-12-20T00:00:00.000Z', to: '2026-12-30T00:00:00.000Z', actor: 'لیلا موسوی' }),
        update({ id: 'e2', kind: 'TASK_ASSIGNED', entityType: 'task', entityId: 't1', entity: 'TSK-000012 — پوستر', assignee: 'بهراد مهرنیا' }),
      ],
    });
    expect(await screen.findByTestId('daily-summary')).toBeTruthy();
    expect(screen.getAllByTestId('update-row')).toHaveLength(2);
    expect(screen.getByText(/وظیفه TSK-000012 — پوستر به بهراد مهرنیا سپرده شد/)).toBeTruthy();
    await waitFor(() => expect(sent.find((s) => s.path === '/me/daily-summary/seen')?.body).toEqual({ total: 2 }));
  });

  it('shows nothing when today\'s summary was already shown or is turned off', async () => {
    mount({ day: '2026-12-13', due: false, enabled: true, total: 2, counts, items: [] });
    await waitFor(() => expect(sent.some((s) => s.path === '/me/daily-summary')).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('daily-summary')).toBeNull();
    expect(sent.some((s) => s.path === '/me/daily-summary/seen')).toBe(false);
  });

  it('tells each kind of update as a sentence, never as codes', () => {
    expect(updateSentence(update({ kind: 'WORKFLOW', entityType: 'task', entity: 'TSK-1 — پوستر', from: 'IN_PROGRESS', to: 'SUBMITTED' }))).not.toMatch(/IN_PROGRESS|SUBMITTED/);
    expect(updateSentence(update({ kind: 'PROJECT_UPDATED', fields: ['name'] }))).not.toContain('name');
    expect(updateSentence(update({ kind: 'VERSION', entityType: 'document', fileName: 'طرح.pdf', version: 3 }))).toContain('طرح.pdf');
  });
});
