import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../src/components/ui';
import { AdvancedFilters, ListFilters, activeFilterCount, useListFilters, type FilterValues } from '../src/components/ListFilters';

/** Phase 12 (ADR-146): a list's advanced filters — picked here, filtered on the server, kept and saved. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let sent: { method: string; path: string; search: string; body: any }[] = [];

beforeEach(() => {
  sent = [];
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const p = url.pathname.replace('/api/v1', '');
    const method = init?.method ?? 'GET';
    sent.push({ method, path: p, search: url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (p === '/leads/filter-fields') return json({
      fields: [
        { key: 'name', kind: 'text', nullable: false }, { key: 'state', kind: 'enum', nullable: false },
        { key: 'ownerId', kind: 'ref', nullable: true, target: 'user' }, { key: 'estimatedValue', kind: 'number', nullable: true },
        { key: 'authVersion', kind: 'number', nullable: false },
      ],
      sortable: ['createdAt', 'estimatedValue'],
    });
    if (p === '/leads/filter-options' && url.searchParams.get('field') === 'state') return json({ options: [{ value: 'NEW' }, { value: 'QUALIFIED' }] });
    if (p === '/leads/filter-options') return json({ options: [{ value: 'u1', label: 'الهام کریمی' }] });
    if (p === '/saved-filters' && method === 'POST') return json({ id: 's1', name: 'لیدهای تازه', query: 'f.state=NEW', shared: true, userId: 'me', user: { fullName: 'من' } }, 201);
    if (p === '/saved-filters') return json([]);
    return json({});
  }));
});

function Harness() {
  const [values, setValues] = useListFilters('/leads');
  return (
    <>
      <ListFilters path="/leads" values={values} onChange={setValues} />
      <output data-testid="values">{JSON.stringify(values)}</output>
      <output data-testid="count">{activeFilterCount(values)}</output>
    </>
  );
}
const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><Harness /></ToastProvider></QueryClientProvider>,
);
const values = (): FilterValues => JSON.parse(screen.getByTestId('values').textContent!);

describe('Advanced list filters (ADR-146)', () => {
  it('offers the list\'s readable fields only, and picks several states and a person from the reader\'s own rows', async () => {
    mount();
    const add = await screen.findByLabelText('افزودن فیلتر');
    await waitFor(() => expect(screen.getByRole('option', { name: 'وضعیت' })).toBeTruthy());
    // A technical field is never offered.
    expect(screen.queryByRole('option', { name: /authVersion/ })).toBeNull();
    fireEvent.change(add, { target: { value: 'state' } });
    fireEvent.click(await screen.findByLabelText('جدید'));
    fireEvent.click(screen.getByLabelText('واجد شرایط'));
    await waitFor(() => expect(values()['f.state']).toBe('NEW,QUALIFIED'));
    fireEvent.change(screen.getByLabelText('افزودن فیلتر'), { target: { value: 'ownerId' } });
    fireEvent.click(await screen.findByLabelText('الهام کریمی'));
    await waitFor(() => expect(values()['f.ownerId']).toBe('u1'));
    // A field that may be blank can be asked for blank.
    expect(screen.getByTestId('filter-ownerId').textContent).toContain('خالی باشد');
    expect(screen.getByTestId('count').textContent).toBe('2');
    expect(sent.some((s) => s.path === '/leads/filter-options' && s.search.includes('field=ownerId'))).toBe(true);
  });

  it('keeps the filters while the person moves around, and clears them in one go', async () => {
    sessionStorage.setItem('hiva.filters:/leads', JSON.stringify({ 'f.state': 'NEW', sort: 'estimatedValue' }));
    mount();
    expect(values()).toEqual({ 'f.state': 'NEW', sort: 'estimatedValue' });
    expect(await screen.findByTestId('filter-state')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'پاک کردن همهٔ فیلترها' }));
    await waitFor(() => expect(values()).toEqual({}));
    expect(JSON.parse(sessionStorage.getItem('hiva.filters:/leads')!)).toEqual({});
  });

  it('saves the filter under a name, shared with colleagues', async () => {
    sessionStorage.setItem('hiva.filters:/leads', JSON.stringify({ 'f.state': 'NEW' }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'ذخیرهٔ این فیلتر' }));
    fireEvent.change(screen.getByLabelText('نام این فیلتر'), { target: { value: 'لیدهای تازه' } });
    fireEvent.click(screen.getByLabelText('برای همهٔ همکاران'));
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect(sent.find((s) => s.method === 'POST')?.body).toEqual({ list: '/leads', name: 'لیدهای تازه', query: 'f.state=NEW', shared: true }));
  });

  it('gives a list with its own page the same button and panel, opened by itself when filters are set (ADR-151)', async () => {
    function Own() {
      const [values, setValues] = useListFilters('/leads');
      return <AdvancedFilters path="/leads" values={values} onChange={setValues} />;
    }
    const wrap = (el: JSX.Element) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>{el}</ToastProvider></QueryClientProvider>);
    const first = wrap(<Own />);
    const toggle = screen.getByTestId('filters-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toBe('فیلتر پیشرفته');
    fireEvent.click(toggle);
    expect(await screen.findByLabelText('افزودن فیلتر')).toBeTruthy();
    first.unmount();
    sessionStorage.setItem('hiva.filters:/leads', JSON.stringify({ 'f.state': 'NEW' }));
    wrap(<Own />);
    expect(screen.getByTestId('filters-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('filters-toggle').textContent).toContain('فیلتر پیشرفته (');
    expect(await screen.findByTestId('filter-state')).toBeTruthy();
  });
});
