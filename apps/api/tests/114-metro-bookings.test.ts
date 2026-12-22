import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app, closeApp, get, login, expectOk } from './helpers.js';
import { prisma } from '../src/db.js';
import { importMetroKatibeh } from '../src/onboarding/metro-katibeh.js';
import { importMetroBookings } from '../src/onboarding/metro-bookings.js';

/**
 * The owner (2026-12-22; ADR-161): «برگهٔ معشوری درست است، طبق آن رزرو بساز» — each brand the sheet names
 * becomes a booking of its katibehs, refused where a katibeh is taken, and never made twice.
 */
let T: Record<string, string>;
let admin: { id: string; organizationId: string };

const katibeh = (code: string, isActive = true) => ({ code, label: `${code} — افقی 128.5×25.5 سانتی‌متر`, notes: '', isActive });
const booking = (clientName: string, codes: string[], over: Partial<{ startDate: string; endDate: string }> = {}) => ({
  clientName, title: `کتیبهٔ مترو — ${clientName}`, startDate: '2026-12-22', endDate: '2027-01-20', state: 'CONFIRMED' as const,
  notes: 'از برگهٔ «معشوری». تاریخ‌ها موقت‌اند.', codes, ...over,
});
const file = (bookings: unknown[]) => ({ format: 'metro-bookings/1', source: 'برگهٔ «معشوری»', bookings });

beforeAll(async () => {
  await app();
  T = { pmo: await login('pmo@hiva.local') };
  await get('/metro/lines', T.pmo);
  admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@hiva.local' }, select: { id: true, organizationId: true } });
  await importMetroKatibeh(admin, {
    format: 'metro-katibeh/1', source: 'test.xlsx', sourceDate: '۱۴۰۵/۱۰/۰۱',
    trains: [{ line: 2, code: 'DC981', notes: '', isActive: true, wagons: [
      { number: 1, spaces: [katibeh('981101'), katibeh('981102'), katibeh('981103')] },
      { number: 2, spaces: [katibeh('981201'), katibeh('981202', false)] },
    ] }],
  }, { commit: true });
});
afterAll(closeApp);

describe('Metro bookings from the sheet (ADR-161)', () => {
  it('a dry run says what it would make and writes nothing', async () => {
    const r = await importMetroBookings(admin, file([booking('برند الف', ['981101', '981102']), booking('برند ب', ['981201'])]), { commit: false });
    expect(r.made.map((m) => [m.client, m.katibeh, m.code])).toEqual([['برند الف', 2, null], ['برند ب', 1, null]]);
    expect(await prisma.metroBooking.count({ where: { clientName: { in: ['برند الف', 'برند ب'] } } })).toBe(0);
  });

  it('with --commit: one confirmed booking per brand, its katibehs taken, on the record', async () => {
    const r = await importMetroBookings(admin, file([booking('برند الف', ['981101', '981102']), booking('برند ب', ['981201'])]), { commit: true });
    expect(r.made).toHaveLength(2);
    const made = await prisma.metroBooking.findFirstOrThrow({ where: { clientName: 'برند الف' }, select: { id: true } });
    const a = expectOk(await get(`/metro/bookings/${made.id}`, T.pmo), 'booking');
    expect(a.state).toBe('CONFIRMED');
    expect(a.startDate).toBe('2026-12-22');
    const items = await prisma.metroBookingItem.findMany({ where: { booking: { clientName: 'برند الف' } }, select: { space: { select: { label: true } } } });
    expect(items.map((i) => i.space.label!.slice(0, 6)).sort()).toEqual(['981101', '981102']);
    const ev = await prisma.auditEvent.findFirst({ where: { action: 'CREATE', entityType: 'metroBooking', entityId: a.id } });
    expect((ev!.after as any).items).toBe(2);
  });

  it('run again: kept, not made twice', async () => {
    const r = await importMetroBookings(admin, file([booking('برند الف', ['981101', '981102'])]), { commit: true });
    expect(r.made).toHaveLength(0);
    expect(r.kept).toHaveLength(1);
    expect(await prisma.metroBooking.count({ where: { clientName: 'برند الف' } })).toBe(1);
  });

  it('a katibeh already taken on those days, or out of service, is refused', async () => {
    await expect(importMetroBookings(admin, file([booking('برند ج', ['981102'], { startDate: '2027-01-01', endDate: '2027-02-01' })]), { commit: true }))
      .rejects.toMatchObject({ code: 'SPACE_TAKEN' });
    await expect(importMetroBookings(admin, file([booking('برند د', ['981202'])]), { commit: true })).rejects.toMatchObject({ code: 'SPACE_INACTIVE' });
    expect(await prisma.metroBooking.count({ where: { clientName: { in: ['برند ج', 'برند د'] } } })).toBe(0);
  });

  it('an unknown katibeh code or a malformed file is refused', async () => {
    await expect(importMetroBookings(admin, file([booking('برند ه', ['981999'])]), { commit: false })).rejects.toMatchObject({ code: 'UNKNOWN_KATIBEH' });
    await expect(importMetroBookings(admin, { format: 'metro-bookings/1', bookings: [] }, { commit: false })).rejects.toThrow();
  });
});
