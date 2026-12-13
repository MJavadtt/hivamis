import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { BRIEF_FIELDS, FORMS_A_F, FORMS_G_N } from '@hiva/contracts';
import { closeApp, expectOk, get, login, patch, post } from './helpers.js';
import { prisma } from '../src/db.js';

/**
 * ADR-148 (master brief Phase 11): a brief is completed on one form. Every form that makes a brief asks for
 * all of it; the score and what is missing are worked out on every save; it is completed on its own page.
 */
let sales: string;
let account: string;
let opportunityId: string;
const made: string[] = [];
const soon = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

beforeAll(async () => {
  sales = await login('sales@hiva.local');
  account = await login('account@hiva.local');
  const opps = expectOk(await get('/opportunities', sales, { pageSize: '5' }), 'opportunities');
  opportunityId = opps.items[0].id;
});
afterAll(async () => {
  await prisma.brief.updateMany({ where: { id: { in: made } }, data: { deletedAt: new Date() } });
  await closeApp();
});

describe('The brief, completed on one form (ADR-148)', () => {
  it('has every brief form ask for every field of the brief, required as the completeness rule requires', () => {
    const forms = [...FORMS_A_F, ...FORMS_G_N].filter((f) => f.binding === 'brief');
    expect(forms.map((f) => f.code).sort()).toEqual(['A04_SALES_BRIEF', 'N129_NEW_PROJECT_BRIEF']);
    for (const form of forms) {
      for (const b of BRIEF_FIELDS) {
        const field = form.fields.find((x) => x.key === b.key);
        expect(field, `${form.code} asks for ${b.key}`).toBeTruthy();
        expect(!!field!.required, `${form.code}.${b.key} required`).toBe(b.required);
      }
    }
  });

  it('scores a brief when it is made, and again on every edit — no separate recalculation', async () => {
    const brief = expectOk(await post('/briefs', sales, { opportunityId, title: 'بریف آزمون یک‌فرمی', businessObjective: 'معرفی محصول', targetAudience: 'جوانان' }), 'create');
    made.push(brief.id);
    expect(brief.completenessScore).toBe(33);
    expect(brief.missingItems).toEqual(['Scope درخواستی', 'خروجی‌های مورد انتظار', 'بودجه تقریبی', 'زمان مورد انتظار']);

    const edited = expectOk(await patch(`/briefs/${brief.id}`, sales, {
      scope: 'کمپین محیطی', expectedDeliverables: 'بیلبورد و تیزر', budgetRange: 500_000_000, desiredDeadline: soon(30), successCriteria: 'افزایش فروش',
    }), 'complete');
    expect(edited.completenessScore).toBe(100);
    expect(edited.missingItems).toEqual([]);
    expect(edited.successCriteria).toBe('افزایش فروش');

    // Emptying a required field makes it incomplete again, said by name.
    const emptied = expectOk(await patch(`/briefs/${brief.id}`, sales, { targetAudience: '  ' }), 'empty');
    expect(emptied.completenessScore).toBe(83);
    expect(emptied.missingItems).toEqual(['مخاطب هدف']);
    // The other fields stayed as they were entered.
    expect(emptied.businessObjective).toBe('معرفی محصول');
  });

  it('leaves an approved brief to those who may edit any record', async () => {
    const brief = expectOk(await post('/briefs', sales, {
      opportunityId, title: 'بریف تأییدشده', businessObjective: 'الف', targetAudience: 'ب', scope: 'پ', expectedDeliverables: 'ت', budgetRange: 1, desiredDeadline: soon(10),
    }), 'create');
    made.push(brief.id);
    await prisma.brief.update({ where: { id: brief.id }, data: { state: 'APPROVED' } });
    const locked = await patch(`/briefs/${brief.id}`, sales, { scope: 'تغییر پس از تأیید' });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('BRIEF_LOCKED');
    const byAccount = expectOk(await patch(`/briefs/${brief.id}`, account, { scope: 'اصلاح اکانت' }), 'account edits');
    expect(byAccount.scope).toBe('اصلاح اکانت');
    expect(byAccount.completenessScore).toBe(100);
  });
});
