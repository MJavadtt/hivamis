import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, call, closeApp, expectOk, login } from './helpers.js';
import { prisma } from '../src/db.js';
import { env } from '../src/env.js';
import {
  SHIELD, activeBlock, blockLengthMs, isAllowed, resetShieldForTests, shieldSettled, signatureOf,
} from '../src/security/shield.js';

/**
 * The shield (security mission 2026-12-19): hostile anonymous traffic from one address ends in a
 * temporary block, with its evidence, an alert and a way to lift it; signed-in people are never
 * locked out by it, and loopback and the allow list are never blocked at all.
 */
const ATTACKER = '203.0.113.7';
const OFFICE = '198.51.100.20';
const mutable = env as { SHIELD_MODE?: string; SECURITY_ALLOWLIST?: string };

async function from(ip: string, url: string, token?: string) {
  const a = await app();
  const res = await a.inject({
    method: 'GET', url, remoteAddress: ip,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}

describe('the shield', () => {
  let admin: string;
  let designer: string;
  beforeAll(async () => {
    await app();
    admin = await login('admin@hiva.local');
    designer = await login('designer@hiva.local');
  });
  beforeEach(async () => {
    await shieldSettled();
    resetShieldForTests();
    mutable.SHIELD_MODE = 'enforce';
    mutable.SECURITY_ALLOWLIST = '';
    await prisma.ipBlock.deleteMany({ where: { ipAddress: { in: [ATTACKER, OFFICE] } } });
  });
  afterAll(async () => {
    await shieldSettled();
    mutable.SHIELD_MODE = undefined;
    mutable.SECURITY_ALLOWLIST = undefined;
    await prisma.ipBlock.deleteMany({ where: { ipAddress: { in: [ATTACKER, OFFICE] } } });
    await closeApp();
  });

  it('knows attack signatures, including double-encoded ones, and leaves ordinary addresses alone', () => {
    expect(signatureOf('/api/v1/documents/..%2F..%2Fetc%2Fpasswd')).toBe('PATH_TRAVERSAL');
    expect(signatureOf('/api/v1/search?q=%253Cscript%253Ealert(1)')).toBe('SCRIPT_INJECTION');
    expect(signatureOf("/api/v1/clients?q=' OR '1'='1")).toBe('SQL_INJECTION');
    expect(signatureOf('/.env')).toBe('PROBE');
    expect(signatureOf('/wp-login.php')).not.toBeNull();
    expect(signatureOf('/api/v1/clients?q=%D9%87%DB%8C%D9%88%D8%A7&page=2')).toBeNull();
    expect(signatureOf('/api/v1/projects/7d3d4d9/tasks?status=OPEN')).toBeNull();
  });

  it('doubles a repeat block, and never past a day', () => {
    expect(blockLengthMs(1)).toBe(SHIELD.baseBlockMs);
    expect(blockLengthMs(2)).toBe(2 * SHIELD.baseBlockMs);
    expect(blockLengthMs(20)).toBe(SHIELD.maxBlockMs);
  });

  it('never blocks loopback or the allow list', () => {
    mutable.SECURITY_ALLOWLIST = '198.51.100.0/24, 10.0.0.5';
    expect(isAllowed('127.0.0.1')).toBe(true);
    expect(isAllowed('::1')).toBe(true);
    expect(isAllowed(OFFICE)).toBe(true);
    expect(isAllowed('10.0.0.5')).toBe(true);
    expect(isAllowed(ATTACKER)).toBe(false);
  });

  it('blocks an address walking the API with attack strings, then lets a signed-in colleague through it', async () => {
    const before = await prisma.securityAlert.count({ where: { kind: 'AUTO_BLOCK' } });
    let last = 0;
    for (let i = 0; i < 20 && last !== 403; i++) {
      last = (await from(ATTACKER, `/api/v1/files/..%2F..%2Fetc%2Fpasswd?i=${i}`)).status;
    }
    const blocked = await from(ATTACKER, '/api/v1/health-of-nothing');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('ADDRESS_BLOCKED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(activeBlock(ATTACKER)).not.toBeNull();

    await shieldSettled();
    const row = await prisma.ipBlock.findFirstOrThrow({ where: { ipAddress: ATTACKER } });
    expect(row.reason).toBe('ATTACK_SIGNATURES');
    expect((row.evidence as { sample: string[] }).sample.length).toBeGreaterThan(0);
    expect(row.until.getTime() - row.blockedAt.getTime()).toBeLessThanOrEqual(SHIELD.baseBlockMs + 1000);
    expect(await prisma.securityAlert.count({ where: { kind: 'AUTO_BLOCK' } })).toBe(before + 1);
    expect(await prisma.auditEvent.count({ where: { action: 'SECURITY_AUTO_RESPONSE', ipAddress: ATTACKER } })).toBeGreaterThan(0);

    // A colleague behind the same address, signed in, is not refused.
    expect((await from(ATTACKER, '/api/v1/auth/me', designer)).status).toBe(200);
    // A made-up token buys nothing.
    expect((await from(ATTACKER, '/api/v1/auth/me', 'not-a-token')).status).toBe(403);
  });

  it('blocks a flood of anonymous probing for missing paths', async () => {
    let last = 0;
    for (let i = 0; i < SHIELD.threshold + 5 && last !== 403; i++) {
      last = (await from(ATTACKER, `/api/v1/does-not-exist-${i}`)).status;
    }
    expect(last).toBe(403);
    await shieldSettled();
    const row = await prisma.ipBlock.findFirstOrThrow({ where: { ipAddress: ATTACKER } });
    expect(row.reason).toBe('SCANNING');
  });

  it('only watches in monitor mode: records once, never blocks', async () => {
    mutable.SHIELD_MODE = 'monitor';
    for (let i = 0; i < 30; i++) await from(ATTACKER, `/api/v1/x?q=%3Cscript%3E${i}`);
    expect((await from(ATTACKER, '/api/v1/does-not-exist')).status).toBe(404);
    expect(activeBlock(ATTACKER)).toBeNull();
    await shieldSettled();
    expect(await prisma.ipBlock.count({ where: { ipAddress: ATTACKER } })).toBe(1);
  });

  it('does not score a signed-in person, and alerts about one who sends attack strings', async () => {
    for (let i = 0; i < SHIELD.threshold + 5; i++) await from(OFFICE, `/api/v1/does-not-exist-${i}`, designer);
    expect(activeBlock(OFFICE)).toBeNull();
    await from(OFFICE, "/api/v1/clients?q=' OR 1=1 --", designer);
    expect(activeBlock(OFFICE)).toBeNull();
    await shieldSettled();
    const alert = await prisma.securityAlert.findFirst({ where: { kind: 'SUSPICIOUS_INPUT', ipAddress: OFFICE }, orderBy: { createdAt: 'desc' } });
    expect(alert).not.toBeNull();
  });

  it('is listed and lifted by those who read the audit trail, with a reason', async () => {
    for (let i = 0; i < 20; i++) await from(ATTACKER, `/.env?i=${i}`);
    expect(activeBlock(ATTACKER)).not.toBeNull();
    await shieldSettled();
    expect((await call('GET', '/security/blocks', { token: designer })).status).toBe(403);
    const list = expectOk(await call('GET', '/security/blocks', { token: admin }), 'blocks');
    const block = list.blocks.find((b: { ipAddress: string }) => b.ipAddress === ATTACKER);
    expect(block.active).toBe(true);
    expect(list.mode).toBe('enforce');
    expect((await call('POST', `/security/blocks/${block.id}/lift`, { token: admin, payload: {} })).body.error.code).toBe('REASON_REQUIRED');
    expectOk(await call('POST', `/security/blocks/${block.id}/lift`, { token: admin, payload: { note: 'دستگاه آزمون داخلی بود' } }), 'lift');
    expect(activeBlock(ATTACKER)).toBeNull();
    expect((await from(ATTACKER, '/api/v1/does-not-exist')).status).toBe(404);
    const lifted = await prisma.ipBlock.findUniqueOrThrow({ where: { id: block.id } });
    expect(lifted.liftNote).toBe('دستگاه آزمون داخلی بود');
    expect(await prisma.auditEvent.count({ where: { action: 'SECURITY_BLOCK_LIFTED', entityId: block.id } })).toBe(1);
  });
});
