import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app, closeApp, get, login, expectOk } from './helpers.js';
import { prisma } from '../src/db.js';
import { importMetroKatibeh } from '../src/onboarding/metro-katibeh.js';

/**
 * The owner (2026-12-22; ADR-160): the katibeh inventory from the spreadsheet «کتیبه جدید اصلی همشهری»
 * into the metro module — every train, wagon and katibeh, each katibeh with its own code; a dry run
 * first, nothing made twice, nothing deleted.
 */
let T: Record<string, string>;
let admin: { id: string; organizationId: string };

const katibeh = (code: string, notes = 'در فایل: خالی', isActive = true) => ({ code, label: `${code} — افقی 145.5×16 سانتی‌متر`, notes, isActive });
const sample = (over: { notes?: string; trainActive?: boolean } = {}) => ({
  format: 'metro-katibeh/1', source: 'test.xlsx', sourceDate: '۱۴۰۵/۱۰/۰۱',
  trains: [
    { line: 3, code: 'AC990', notes: 'از فایل', isActive: over.trainActive ?? true, wagons: [
      { number: 1, spaces: [katibeh('990101'), katibeh('990102', over.notes ?? 'در فایل: محتوای فرهنگی')] },
      { number: 2, spaces: [katibeh('990201'), katibeh('990202', 'در فایل: از رده خارج', false)] },
    ] },
    { line: 7, code: 'DC991', notes: 'بدون فریم', isActive: true, wagons: [{ number: 1, spaces: [katibeh('991101')] }] },
  ],
});

beforeAll(async () => {
  await app();
  T = { pmo: await login('pmo@hiva.local') };
  await get('/metro/lines', T.pmo); // the catalogue's lines exist
  const u = await prisma.user.findFirstOrThrow({ where: { email: 'admin@hiva.local' }, select: { id: true, organizationId: true } });
  admin = u;
});
afterAll(closeApp);

describe('Metro katibeh import (ADR-160)', () => {
  it('a dry run says what it would make and writes nothing', async () => {
    const r = await importMetroKatibeh(admin, sample(), { commit: false });
    expect(r.trains.made).toBe(2);
    expect(r.wagons.made).toBe(3);
    expect(r.katibeh.made).toBe(5);
    expect(await prisma.metroTrain.count({ where: { code: { in: ['AC990', 'DC991'] } } })).toBe(0);
  });

  it('with --commit: trains, wagons and one space per katibeh, retired ones inactive, on the record', async () => {
    const r = await importMetroKatibeh(admin, sample(), { commit: true });
    expect(r.katibeh.made).toBe(5);
    const line = (expectOk(await get('/metro/lines', T.pmo), 'lines') as { id: string; number: number }[]).find((l) => l.number === 3)!;
    const detail = expectOk(await get(`/metro/lines/${line.id}`, T.pmo), 'line 3');
    const train = detail.trains.find((t: any) => t.code === 'AC990');
    expect(train.wagons.map((w: any) => w.number)).toEqual([1, 2]);
    const spaces = train.wagons.flatMap((w: any) => w.spaces);
    expect(spaces.every((s: any) => s.kind === 'KATIBEH' && s.quantity === 1)).toBe(true);
    expect(spaces.find((s: any) => s.label.startsWith('990202 ')).isActive).toBe(false);
    expect(spaces.find((s: any) => s.label.startsWith('990102 ')).notes).toContain('فرهنگی');
    const ev = await prisma.auditEvent.findFirst({ where: { action: 'BULK_IMPORT', entityType: 'metroLine' }, orderBy: { createdAt: 'desc' } });
    expect((ev!.after as any).katibeh.made).toBe(5);
  });

  it('run again: nothing twice; a changed note or a train taken out of use is updated', async () => {
    const same = await importMetroKatibeh(admin, sample(), { commit: true });
    expect(same.katibeh).toEqual({ made: 0, updated: 0, kept: 5 });
    expect(same.trains).toEqual({ made: 0, updated: 0, kept: 2 });
    const changed = await importMetroKatibeh(admin, sample({ notes: 'در فایل: خالی', trainActive: false }), { commit: true });
    expect(changed.katibeh.updated).toBe(1);
    expect(changed.trains.updated).toBe(1);
    expect(await prisma.metroAdSpace.count({ where: { label: { startsWith: '9901' } } })).toBe(2);
    expect((await prisma.metroTrain.findFirstOrThrow({ where: { code: 'AC990' } })).isActive).toBe(false);
  });

  it('a katibeh the file no longer names is reported, never deleted', async () => {
    const less = sample();
    less.trains[1]!.wagons[0]!.spaces = [];
    const r = await importMetroKatibeh(admin, less, { commit: true });
    expect(r.notInFile).toBeGreaterThanOrEqual(1);
    expect(await prisma.metroAdSpace.count({ where: { label: { startsWith: '991101 ' } } })).toBe(1);
  });

  it('refuses a malformed file and a line the system does not have', async () => {
    await expect(importMetroKatibeh(admin, { format: 'other' }, { commit: false })).rejects.toThrow();
    const bad = sample(); bad.trains[0]!.line = 19;
    await expect(importMetroKatibeh(admin, bad, { commit: false })).rejects.toThrow(/۱۹|19/);
  });
});
