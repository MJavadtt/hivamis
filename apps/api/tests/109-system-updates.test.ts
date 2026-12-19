import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RELEASES, releaseFor } from '@hiva/contracts';
import { closeApp, expectOk, get, login, post, put } from './helpers.js';
import { prisma } from '../src/db.js';
import { beginRelease, confirmRelease } from '../src/setup/releases.js';
import { dayOf } from '../src/routes/project-updates.js';

/** ADR-152: releases really installed, and the daily window that tells of them once per person per day. */
let admin: string; let am: string; let designer: string; let amId: string;
const clear = () => prisma.dailySummary.deleteMany({ where: { userId: amId } });

beforeAll(async () => {
  [admin, am, designer] = await Promise.all(['admin@hiva.local', 'account.manager@hiva.local', 'designer@hiva.local'].map((u) => login(u)));
  amId = (await prisma.user.findFirstOrThrow({ where: { email: 'account.manager@hiva.local' } })).id;
  await prisma.releaseDeployment.deleteMany({});
  await clear();
});
afterAll(async () => {
  await prisma.releaseDeployment.deleteMany({});
  await clear();
  await prisma.userPreference.deleteMany({ where: { userId: amId } });
  await closeApp();
});

describe('System updates (ADR-152)', () => {
  it('shows nothing until a release has really been put in service', async () => {
    expect(expectOk(await get('/system-updates', am), 'empty').items).toEqual([]);
    expect(expectOk(await get('/me/system-notice', am), 'notice').due).toBe(false);
    // Started but not yet answering: still not a deployed release.
    await beginRelease();
    expect(expectOk(await get('/system-updates', am), 'started').items).toEqual([]);
    await confirmRelease();
    const out = expectOk(await get('/system-updates', am), 'confirmed');
    expect(out.items.map((r: { version: string }) => r.version)).toEqual([RELEASES[0]!.version]);
    expect(Math.abs(new Date(out.items[0].deployedAt).getTime() - Date.now())).toBeLessThan(60_000);
  });

  it('lists releases newest first, with three as the latest, and keeps from a reader what they may not use', async () => {
    let at = Date.now() - 86_400_000;
    for (const r of RELEASES.slice(1, 5)) {
      await prisma.releaseDeployment.create({ data: { releaseVersion: r.version, build: `t-${r.version}`, status: 'SUCCEEDED', source: 'HISTORY', startedAt: new Date(at), deployedAt: new Date(at) } });
      at -= 86_400_000;
    }
    const full = expectOk(await get('/system-updates', admin), 'admin');
    expect(full.latest).toBe(3);
    expect(full.items.map((r: { version: string }) => r.version)).toEqual(RELEASES.slice(0, 5).map((r) => r.version));
    const limited = releaseFor(RELEASES[0]!, []);
    const told = limited ? [...limited.features, ...limited.improvements, ...limited.fixes] : [];
    expect(told.every((i) => !i.permission)).toBe(true);
    expect((await get('/system-updates', designer)).status).toBe(403);
    expect(expectOk(await get('/me/system-notice', designer), 'designer').due).toBe(false);
  });

  it('is due once a calendar day: not on a refresh, not on a second sign-in', async () => {
    const first = expectOk(await get('/me/system-notice', am), 'first');
    expect(first).toMatchObject({ due: true, day: dayOf(new Date()) });
    expect(first.items).toHaveLength(3);
    expectOk(await post('/me/system-notice/seen', am, {}), 'seen');
    expectOk(await post('/me/system-notice/seen', am, {}), 'seen twice');
    expect(expectOk(await get('/me/system-notice', await login('account.manager@hiva.local')), 'again').due).toBe(false);
    expect(await prisma.dailySummary.count({ where: { userId: amId } })).toBe(1);
    // Yesterday's does not count for today, and what was installed since is marked as new.
    await prisma.dailySummary.updateMany({ where: { userId: amId }, data: { day: dayOf(new Date(Date.now() - 86_400_000)), shownAt: new Date(Date.now() - 3_600_000) } });
    const next = expectOk(await get('/me/system-notice', am), 'next day');
    expect(next.due).toBe(true);
    expect(next.items.map((r: { isNew: boolean }) => r.isNew)).toEqual([true, false, false]);
  });

  it('can be turned off by the person', async () => {
    expectOk(await put('/me/preferences/system-notice', am, { enabled: false }), 'off');
    expect(expectOk(await get('/me/system-notice', am), 'off').due).toBe(false);
    expectOk(await put('/me/preferences/system-notice', am, { enabled: true }), 'on');
    expect(expectOk(await get('/me/system-notice', am), 'on').due).toBe(true);
  });
});
