import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { closeApp, expectOk, get, login, patch, post } from './helpers.js';
import { prisma } from '../src/db.js';
import { nextCode } from '../src/lib/codes.js';
import { financialYearOf, prefixFor } from '../src/invoices/numbering.js';

/**
 * ADR-145 (master brief Phase 13): invoice and proforma numbers given by the server when left empty —
 * «F-1405-119» — continuing after the numbers already used, never twice, even when asked at once.
 */
let finance: string;
let org: string;
let companyId: string;
let userId: string;
const issueDate = new Date('2026-12-13T08:00:00.000Z');
const fy = financialYearOf(issueDate);
const body = (over: Record<string, unknown> = {}) => ({
  kind: 'INVOICE', companyId, issueDate: issueDate.toISOString(),
  lines: [{ description: 'خدمات طراحی', quantity: 1, unitPrice: 1_000_000 }], ...over,
});
const seq = (n: string) => Number(n.split('-').pop());

beforeAll(async () => {
  finance = await login('finance@hiva.local');
  const user = await prisma.user.findFirstOrThrow({ where: { email: 'finance@hiva.local' } });
  org = user.organizationId;
  userId = user.id;
  companyId = (await prisma.company.findFirstOrThrow({ where: { organizationId: org, deletedAt: null } })).id;
});
afterAll(async () => { await closeApp(); });

describe('Invoice numbers (ADR-145)', () => {
  it('reads the financial year as the Jalali year in Tehran, turning at Nowruz', () => {
    expect(financialYearOf(new Date('2026-03-20T20:00:00.000Z'))).toBe(1404); // 23:30 on 29 Esfand in Tehran
    expect(financialYearOf(new Date('2026-03-20T20:31:00.000Z'))).toBe(1405); // 00:01 on 1 Farvardin
    expect(prefixFor('INVOICE', {})).toBe('F');
    expect(prefixFor('PROFORMA', null)).toBe('PF');
    expect(prefixFor('INVOICE', { invoiceNumberPrefix: { INVOICE: 'HV' } })).toBe('HV');
    expect(prefixFor('INVOICE', { invoiceNumberPrefix: { INVOICE: 'bad prefix!' } })).toBe('F');
  });

  it('gives the next number after the highest already used — a number brought in by hand is kept, not repeated', async () => {
    const before = expectOk(await post('/invoices', finance, body()), 'first');
    expect(before.number).toMatch(new RegExp(`^F-${fy}-\\d+$`));
    // An invoice brought in from elsewhere, further along the same year.
    const far = seq(before.number) + 40;
    await prisma.invoice.create({ data: {
      organizationId: org, code: await nextCode(prisma, 'invoice'), kind: 'INVOICE', number: `F-${fy}-${far}`, companyId,
      issueDate, lines: [], subtotal: 0, taxPercent: 0, taxAmount: 0, total: 0, currency: 'IRR', createdById: userId,
    } });
    const preview = expectOk(await get('/invoices/next-number', finance, { kind: 'INVOICE', issueDate: issueDate.toISOString() }), 'preview');
    expect(preview.number).toBe(`F-${fy}-${far + 1}`);
    // A preview reserves nothing.
    expect(expectOk(await get('/invoices/next-number', finance, { kind: 'INVOICE', issueDate: issueDate.toISOString() }), 'again').number).toBe(preview.number);
    const next = expectOk(await post('/invoices', finance, body({ number: '' })), 'next');
    expect(next.number).toBe(`F-${fy}-${far + 1}`);
  });

  it('numbers proformas on their own sequence', async () => {
    const pf = expectOk(await post('/invoices', finance, body({ kind: 'PROFORMA' })), 'proforma');
    expect(pf.number).toMatch(new RegExp(`^PF-${fy}-\\d+$`));
  });

  it('never gives one number twice, even to invoices issued at the same moment', async () => {
    const made = await Promise.all(Array.from({ length: 6 }, () => post('/invoices', finance, body())));
    const numbers = made.map((r) => expectOk(r, 'concurrent').number as string);
    expect(new Set(numbers).size).toBe(6);
    const sorted = numbers.map(seq).sort((a, b) => a - b);
    expect(sorted[5]! - sorted[0]!).toBe(5);
  });

  it('refuses a typed number another document of the same kind already has, on creation and on edit', async () => {
    const typed = `T-${Date.now()}`;
    const first = expectOk(await post('/invoices', finance, body({ number: typed })), 'typed');
    expect(first.number).toBe(typed);
    const again = await post('/invoices', finance, body({ number: typed }));
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVOICE_NUMBER_TAKEN');
    // The same number on a proforma is another sequence.
    expectOk(await post('/invoices', finance, body({ kind: 'PROFORMA', number: typed })), 'proforma, same number');
    // An edit cannot take it either; keeping its own number is no change.
    const other = expectOk(await post('/invoices', finance, body()), 'other');
    const edit = await patch(`/invoices/${other.id}`, finance, { number: typed });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('INVOICE_NUMBER_TAKEN');
    expectOk(await patch(`/invoices/${first.id}`, finance, { number: typed, notes: 'بدون تغییر شماره' }), 'own number kept');
  });
});
