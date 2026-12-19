import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TASK_NOTICE_RULES } from '@hiva/contracts';
import { AuthProvider } from '../src/lib/auth';
import { markSignedIn, setAccessToken } from '../src/lib/api';
import { ToastProvider } from '../src/components/ui';
import TaskAccountability from '../src/pages/TaskAccountability';
import { TaskTimeline, duration } from '../src/components/TaskTimeline';
import { TaskNoticeRules } from '../src/components/TaskNoticeRules';

/** ADR-153: who saw, took on and did each task — the page, a task's own timeline, and the reminder rules. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let sent: { method: string; url: URL; body: any }[] = [];
const metrics = {
  stage: 'ACCEPTED', acceptance: 'ACCEPTED', assignedAt: '2026-12-14T06:00:00.000Z', deliveredAt: '2026-12-14T06:00:00.000Z', firstViewedAt: '2026-12-14T06:30:00.000Z', viewKnown: true,
  acceptedAt: '2026-12-14T07:30:00.000Z', startedAt: null, submittedAt: null, reviewStartedAt: null, approvedAt: null, completedAt: null,
  returns: 0, reassignments: 0, waitingMinutes: 90, progressMinutes: 0, reviewMinutes: 0, completionMinutes: null, delayMinutes: null, overdue: false,
  assignedBy: 'لیلا موسوی', firstViewedBy: 'بهراد مهرنیا',
};
const event = (over: object) => ({ id: Math.random().toString(), kind: 'ASSIGNED', source: 'USER', at: '2026-12-14T06:00:00.000Z', actor: 'لیلا موسوی', assignee: 'بهراد مهرنیا', previousAssignee: null, note: null, backfilled: false, ...over });

function Where() { const l = useLocation(); return <output data-testid="where">{l.search}</output>; }
function mount(ui: React.ReactNode, at = '/') {
  sent = [];
  setAccessToken('t'); markSignedIn(true);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const p = url.pathname.replace('/api/v1', ''); const method = init?.method ?? 'GET';
    sent.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (p === '/auth/me') return json({ id: 'u1', email: 'a@hiva.local', fullName: 'بهراد مهرنیا', roles: [], permissions: ['task.read', 'task.monitor'], locale: 'fa' });
    if (p === '/tasks/t1/timeline') return json({ metrics, events: [event({}), event({ kind: 'VIEWED', actor: 'بهراد مهرنیا' }), event({ kind: 'DELIVERED', source: 'SYSTEM', actor: null })] });
    if (p === '/tasks/t1/viewed') return json({ recorded: true });
    if (p === '/task-notice-rules') return json({ items: TASK_NOTICE_RULES.map((r) => ({ ...r, changed: false })) });
    if (p === '/task-accountability/options') return json({ people: [{ id: 'u1', fullName: 'بهراد مهرنیا' }], projects: [], departments: [], companies: [], sources: [] });
    if (p === '/task-accountability') return json({ items: [], total: 0, page: 1, pageCount: 1, limited: false, people: [], totals: { tasks: 7, notViewed: 3, notAccepted: 2, inProgress: 1, review: 0, done: 1, overdue: 1 } });
    return json({});
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider><ToastProvider><MemoryRouter initialEntries={[at]}>{ui}<Where /></MemoryRouter></ToastProvider></AuthProvider>
    </QueryClientProvider>,
  );
}
const posts = (path: string) => sent.filter((s) => s.method === 'POST' && s.url.pathname.endsWith(path));

describe('A task\'s timeline (ADR-153)', () => {
  it('tells who did what and when, the system\'s own events apart from people\'s', async () => {
    mount(<TaskTimeline task={{ id: 't1', assigneeId: 'u1', state: 'ACCEPTED' }} />);
    const box = await screen.findByTestId('task-timeline');
    expect(within(box).getAllByTestId('task-event')).toHaveLength(3);
    expect(within(box).getByText('۱ ساعت و ۳۰ دقیقه')).toBeTruthy();
    expect(within(box).getByText(/^سامانه · /)).toBeTruthy();
  });

  it('says it was seen once, a moment after it is in front of the reader, and accepts nothing', async () => {
    mount(<TaskTimeline task={{ id: 't1', assigneeId: 'u1', state: 'ASSIGNED' }} />);
    await screen.findByTestId('task-timeline');
    expect(posts('/tasks/t1/viewed')).toHaveLength(0); // loading the page is not seeing it
    await waitFor(() => expect(posts('/tasks/t1/viewed')).toHaveLength(1), { timeout: 3000 });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(posts('/tasks/t1/viewed')).toHaveLength(1);
    expect(sent.some((s) => /transitions|accept/.test(s.url.pathname))).toBe(false);
  });

  it('says a length of time as people do', () => {
    expect([duration(null), duration(5), duration(60), duration(1500)]).toEqual(['—', '۵ دقیقه', '۱ ساعت', '۱ روز و ۱ ساعت']);
  });
});

describe('The accountability page (ADR-153)', () => {
  it('asks the server with the filters in the address, and a count narrows the list', async () => {
    mount(<TaskAccountability />, '/?userId=u1');
    fireEvent.click(await screen.findByRole('button', { name: /دیده‌نشده/ }));
    await waitFor(() => expect(sent.some((s) => s.url.pathname.endsWith('/task-accountability') && s.url.searchParams.get('acceptance') === 'NOT_VIEWED' && s.url.searchParams.get('userId') === 'u1')).toBe(true));
    expect(screen.getByTestId('where').textContent).toContain('acceptance=NOT_VIEWED');
    fireEvent.click(screen.getByText('پاک کردن صافی‌ها'));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(''));
  });
});

describe('The reminder rules (ADR-153)', () => {
  it('saves every rule with what was changed', async () => {
    mount(<TaskNoticeRules />);
    const box = await screen.findByTestId('task-notice-rules');
    fireEvent.click(within(box).getAllByRole('checkbox')[0]!);
    fireEvent.click(screen.getByText('ذخیره'));
    await waitFor(() => expect(sent.some((s) => s.method === 'PUT')).toBe(true));
    const body = sent.find((s) => s.method === 'PUT')!.body as { rules: { code: string; enabled: boolean }[] };
    expect(body.rules).toHaveLength(TASK_NOTICE_RULES.length);
    expect(body.rules[0]!.enabled).toBe(!TASK_NOTICE_RULES[0]!.enabled);
  });
});
