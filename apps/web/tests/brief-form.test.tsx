import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setAccessToken } from '../src/lib/api';
import { ToastProvider } from '../src/components/ui';
import { EditBrief, briefPayload, briefValuesOf } from '../src/components/BriefForm';

/** Phase 11 (ADR-148): the brief is completed on one form, which says what is still missing. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const brief = {
  id: 'b1', businessObjective: 'معرفی محصول', targetAudience: null, scope: 'کمپین', expectedDeliverables: 'بیلبورد',
  budgetRange: '500000000.00', desiredDeadline: '2027-01-20T00:00:00.000Z', unitsNeeded: ['ME'], competitorContext: null, constraints: null, successCriteria: null,
};

describe('The brief form (ADR-148)', () => {
  it('shows every field of the brief, says what is missing, and saves the whole brief in place', async () => {
    setAccessToken('t');
    const sent: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') sent.push({ url: String(input), body: JSON.parse(String(init.body)) });
      return json({ ...brief, ...(sent.at(-1)?.body ?? {}) });
    }));
    const done = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><ToastProvider><EditBrief brief={brief} onDone={done} onCancel={() => undefined} /></ToastProvider></QueryClientProvider>);

    // All ten parts are on this one form, the optional ones too.
    for (const label of ['هدف کسب‌وکار', 'مخاطب هدف', 'Scope درخواستی', 'خروجی‌های مورد انتظار', 'رقبا و سابقه', 'محدودیت‌ها', 'معیار موفقیت']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByTestId('brief-missing').textContent).toContain('مخاطب هدف');

    fireEvent.change(screen.getByLabelText('مخاطب هدف'), { target: { value: 'جوانان شهری' } });
    fireEvent.change(screen.getByLabelText('معیار موفقیت'), { target: { value: 'فروش ۲۰٪ بیشتر' } });
    expect(screen.getByTestId('brief-missing').textContent).toContain('همهٔ بخش‌های لازم بریف پر شده است');

    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ بریف' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(sent[0].url).toContain('/briefs/b1');
    expect(sent[0].body).toMatchObject({
      targetAudience: 'جوانان شهری', successCriteria: 'فروش ۲۰٪ بیشتر', businessObjective: 'معرفی محصول',
      budgetRange: 500000000, desiredDeadline: '2027-01-20', unitsNeeded: ['ME'],
    });
  });

  it('sends a new brief only what was filled', () => {
    const v = { ...briefValuesOf(null), businessObjective: ' هدف ', budgetRange: '' };
    expect(briefPayload(v)).toEqual({ businessObjective: 'هدف', unitsNeeded: [] });
  });
});
