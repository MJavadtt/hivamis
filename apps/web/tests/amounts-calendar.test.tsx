import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AmountInput, amountValue, groupThousands } from '../src/components/AmountInput';
import { JalaliDateInput } from '../src/components/JalaliDateInput';
import { Modal } from '../src/components/ui';
import { FormField } from '../src/pages/Forms';
import { LocaleProvider } from '../src/lib/locale';

/**
 * The owner's 2026-11-21 list: every amount parted by «,» as it is typed, and a calendar that is never
 * drawn under another part of the page. And (2026-12-12) a person picked in a table field from a list,
 * not typed into a bare box.
 */
describe('Amounts as they are typed', () => {
  it('groups the thousands with «,», takes Persian digits and a pasted «٬», and hands back the plain figure', () => {
    expect(groupThousands('12500000')).toBe('12,500,000');
    expect(groupThousands('-1500.5')).toBe('-1,500.5');
    expect(amountValue('۱۲٬۵۰۰٬۰۰۰')).toBe('12500000');
    expect(amountValue('1,250,000٫75')).toBe('1250000.75');
    expect(amountValue('-300')).toBe('300');
    expect(amountValue('-300', true)).toBe('-300');
    expect(amountValue('12.3456')).toBe('12.34');

    const seen: string[] = [];
    function Host() {
      const [v, setV] = useState('');
      return <AmountInput aria-label="مبلغ" value={v} onChange={(x) => { seen.push(x); setV(x); }} />;
    }
    render(<Host />);
    const field = screen.getByLabelText('مبلغ') as HTMLInputElement;
    fireEvent.change(field, { target: { value: '۴۴۰۰۰۰۰' } });
    expect(field.value).toBe('۴,۴۰۰,۰۰۰');
    expect(seen.at(-1)).toBe('4400000');
    // Typing on after the commas the field put in still means the number, not the text.
    fireEvent.change(field, { target: { value: '۴,۴۰۰,۰۰۰۱' } });
    expect(field.value).toBe('۴۴,۰۰۰,۰۰۱');
    expect(seen.at(-1)).toBe('44000001');
  });
});

describe('The calendar', () => {
  it('opens on the page’s top layer, above the dialog it was opened from, and choosing a day keeps the dialog open', async () => {
    const picked: string[] = [];
    const closed = vi.fn();
    render(
      <Modal open onClose={closed} title="فرم">
        <div style={{ overflow: 'hidden', height: 40 }}>
          <JalaliDateInput label="مهلت" value="" onChange={(v) => picked.push(v)} />
        </div>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog', { name: 'فرم' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'انتخاب از تقویم' }));
    const calendar = await waitFor(() => {
      const el = document.querySelector('[data-floating-layer]') as HTMLElement | null;
      expect(el).toBeTruthy();
      return el!;
    });
    // Outside the dialog and its clipping box, on the body, and stacked above the dialog (z-70).
    expect(dialog.contains(calendar)).toBe(false);
    expect(calendar.parentElement).toBe(document.body);
    expect(calendar.className).toMatch(/fixed/);
    expect(calendar.className).toMatch(/z-\[75\]/);

    const day = within(calendar).getAllByRole('button').find((b) => /^[۰-۹]+$/.test(b.textContent?.trim() ?? ''))!;
    fireEvent.mouseDown(day);
    fireEvent.click(day);
    expect(picked).toHaveLength(1);
    expect(closed).not.toHaveBeenCalled();
    expect(document.querySelector('[data-floating-layer]')).toBeNull();
  });

  it('closes on Escape without closing the dialog around it', async () => {
    const closed = vi.fn();
    render(
      <Modal open onClose={closed} title="فرم">
        <JalaliDateInput label="مهلت" value="" onChange={() => undefined} />
      </Modal>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'انتخاب از تقویم' }));
    await waitFor(() => expect(document.querySelector('[data-floating-layer]')).toBeTruthy());
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(document.querySelector('[data-floating-layer]')).toBeNull();
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('A table field’s columns', () => {
  it('picks a person from the staff list, groups an amount, and offers only active people', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.includes('/users')) return json({ items: [{ id: 'u1', fullName: 'نگار امینی', department: { nameFa: 'خلاقیت' } }], total: 1, page: 1, pageSize: 200, pageCount: 1 });
      return json([]);
    }));
    const field = {
      key: 'tasks', labelFa: 'وظایف', labelEn: 'Tasks', type: 'table' as const,
      columns: [
        { key: 'assignee', labelFa: 'مسئول', labelEn: 'Assignee', type: 'user' as const },
        { key: 'cost', labelFa: 'هزینه', labelEn: 'Cost', type: 'currency' as const },
      ],
    };
    let value: Record<string, unknown>[] = [{}];
    const { rerender } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LocaleProvider><FormField field={field as any} value={value} onChange={(v) => { value = v as typeof value; }} /></LocaleProvider>
      </QueryClientProvider>,
    );
    const person = await screen.findByRole('option', { name: /نگار امینی/ });
    fireEvent.change(person.closest('select')!, { target: { value: 'u1' } });
    expect(value[0]).toMatchObject({ assignee: 'u1' });
    expect(asked.some((u) => u.includes('/users') && u.includes('active=true'))).toBe(true);

    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LocaleProvider><FormField field={field as any} value={value} onChange={(v) => { value = v as typeof value; }} /></LocaleProvider>
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText('هزینه'), { target: { value: '25000000' } });
    expect(value[0]).toMatchObject({ assignee: 'u1', cost: '25000000' });
    vi.unstubAllGlobals();
  });
});
