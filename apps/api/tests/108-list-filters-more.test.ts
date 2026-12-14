import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { closeApp, expectOk, get, login, post } from './helpers.js';
import { prisma } from '../src/db.js';
import { nextCode } from '../src/lib/codes.js';

/**
 * ADR-151: the lists with their own routes (invoices, meeting bookings, metro bookings) filter on their own
 * fields like every other list (ADR-146): the same fields and choices, within what the reader may see,
 * and their filters can be saved under a name.
 */
let finance: string;
let designer: string;
let sales: string;
let org: string;
const mark = `LF${Date.now().toString(36)}`;
const made = { invoices: [] as string[], bookings: [] as string[], metro: [] as string[] };

beforeAll(async () => {
  finance = await login('finance@hiva.local');
  designer = await login('designer@hiva.local');
  sales = await login('sales@hiva.local');
  const f = await prisma.user.findFirstOrThrow({ where: { email: 'finance@hiva.local' } });
  org = f.organizationId;
  const company = await prisma.company.findFirstOrThrow({ where: { organizationId: org } });
  for (const [n, total, state] of [[1, 2_000_000, 'DRAFT'], [2, 50_000_000, 'ISSUED'], [3, 90_000_000, 'ISSUED']] as const) {
    const inv = await prisma.invoice.create({ data: {
      organizationId: org, code: await nextCode(prisma, 'invoice'), kind: 'INVOICE', number: `${mark}-${n}`,
      issueDate: new Date(`2026-12-0${n}T08:00:00Z`), subtotal: total, total, state, createdById: f.id, companyId: company.id,
    } });
    made.invoices.push(inv.id);
  }
  const start = new Date(Date.now() + 3 * 86_400_000);
  for (const [n, kind] of [[1, 'INTERNAL'], [2, 'EXTERNAL']] as const) {
    const b = await prisma.booking.create({ data: {
      organizationId: org, code: await nextCode(prisma, 'booking'), state: 'DRAFT', title: `${mark} جلسه ${n}`, kind,
      startsAt: new Date(start.getTime() + n * 7_200_000), endsAt: new Date(start.getTime() + n * 7_200_000 + 3_600_000), organizerId: f.id,
    } });
    made.bookings.push(b.id);
  }
  for (const [n, state] of [[1, 'HOLD'], [2, 'CANCELLED']] as const) {
    const b = await prisma.metroBooking.create({ data: {
      organizationId: org, code: `${mark}-M${n}`, title: `${mark} مترو ${n}`, clientName: 'آزمون فیلتر', state,
      startDate: new Date('2027-01-01'), endDate: new Date('2027-01-31'), createdById: f.id,
    } });
    made.metro.push(b.id);
  }
});
afterAll(async () => {
  await prisma.savedFilter.deleteMany({ where: { name: { startsWith: mark } } });
  await prisma.invoice.deleteMany({ where: { id: { in: made.invoices } } });
  await prisma.booking.deleteMany({ where: { id: { in: made.bookings } } });
  await prisma.metroBooking.deleteMany({ where: { id: { in: made.metro } } });
  await closeApp();
});

describe('Filters on the lists with their own routes (ADR-151)', () => {
  it('filters invoices on their own fields: exact number, state, amount and date ranges', async () => {
    const f = expectOk(await get('/invoices/filter-fields', finance), 'fields');
    const by = Object.fromEntries((f.fields as { key: string; kind: string }[]).map((x) => [x.key, x.kind]));
    expect(by).toMatchObject({ number: 'text', state: 'enum', total: 'number', issueDate: 'date', companyId: 'ref' });
    expect(by.organizationId).toBeUndefined();
    const nums = (b: any) => (b.items as { number: string }[]).map((i) => i.number).sort();
    expect(nums(expectOk(await get('/invoices', finance, { 'f.number': mark, pageSize: '50' }), 'all'))).toEqual([`${mark}-1`, `${mark}-2`, `${mark}-3`]);
    expect(nums(expectOk(await get('/invoices', finance, { 'f.number': mark, 'f.state': 'ISSUED', 'f.total.from': '60,000,000' }), 'issued'))).toEqual([`${mark}-3`]);
    expect(nums(expectOk(await get('/invoices', finance, { 'f.number': mark, 'f.issueDate.to': '2026-12-02' }), 'dates'))).toEqual([`${mark}-1`, `${mark}-2`]);
    expect((await get('/invoices', finance, { 'f.nonsense': 'x' })).status).toBe(400);
  });

  it('keeps the filter to whoever may read the list', async () => {
    expect((await get('/invoices/filter-fields', designer)).status).toBe(403);
    expect((await get('/invoices/filter-options', designer, { field: 'state' })).status).toBe(403);
    const states = expectOk(await get('/invoices/filter-options', finance, { field: 'state' }), 'options');
    expect((states.options as { value: string }[]).map((o) => o.value)).toEqual(expect.arrayContaining(['DRAFT', 'ISSUED']));
  });

  it('filters meeting bookings inside what the reader sees', async () => {
    const titles = (b: any) => (b.items as { title: string }[]).map((i) => i.title).sort();
    expect(titles(expectOk(await get('/bookings', finance, { scope: 'mine', 'f.title': mark }), 'mine'))).toEqual([`${mark} جلسه 1`, `${mark} جلسه 2`]);
    expect(titles(expectOk(await get('/bookings', finance, { scope: 'mine', 'f.title': mark, 'f.kind': 'EXTERNAL' }), 'client'))).toEqual([`${mark} جلسه 2`]);
    // Someone else's draft stays out of sight, filtered or not.
    expect(expectOk(await get('/bookings', sales, { 'f.title': mark }), 'other').items).toEqual([]);
  });

  it('filters metro bookings on their own fields', async () => {
    const pmo = await login('pmo@hiva.local');
    const codes = (b: any) => (b.items as { code: string }[]).map((i) => i.code).sort();
    expect(codes(expectOk(await get('/metro/bookings', pmo, { 'f.code': mark }), 'all'))).toEqual([`${mark}-M1`, `${mark}-M2`]);
    expect(codes(expectOk(await get('/metro/bookings', pmo, { 'f.code': mark, 'f.state': 'HOLD' }), 'hold'))).toEqual([`${mark}-M1`]);
  });

  it('saves a filter on these lists under a name', async () => {
    const saved = expectOk(await post('/saved-filters', finance, { list: '/invoices', name: `${mark} صادرشده`, query: 'f.state=ISSUED', shared: false }), 'saved');
    expect(saved.name).toBe(`${mark} صادرشده`);
    expect((await post('/saved-filters', designer, { list: '/invoices', name: `${mark} x`, query: 'f.state=ISSUED', shared: false })).status).toBe(403);
  });
});
