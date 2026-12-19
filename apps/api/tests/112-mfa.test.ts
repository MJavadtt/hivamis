import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app, call, closeApp, DEV_PASSWORD, expectOk, login } from './helpers.js';
import { prisma } from '../src/db.js';
import { base32Decode, codeAt, generateSecret, open, seal, stepOf, verifyCode } from '../src/auth/totp.js';
import { resetChallengesForTests } from '../src/auth/mfa.js';

/**
 * Two-step sign-in (security mission 2026-12-19): RFC 6238 codes, a secret sealed at rest, codes that
 * work once, recovery codes spent on use, and a second step no way in can go round.
 */
const EMAIL = 'designer@hiva.local';

async function passwordLogin(remoteAddress = '192.0.2.50') {
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAIL, password: DEV_PASSWORD }, remoteAddress });
  return { status: res.statusCode, body: JSON.parse(res.body), cookie: res.headers['set-cookie'] };
}
async function verify(mfaToken: string, code: string, remoteAddress = '192.0.2.50') {
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/v1/auth/mfa/verify', payload: { mfaToken, code }, remoteAddress });
  return { status: res.statusCode, body: JSON.parse(res.body), cookie: res.headers['set-cookie'] };
}

describe('two-step sign-in', () => {
  let token: string;
  let userId: string;
  let secret = '';
  let recovery: string[] = [];
  beforeAll(async () => {
    await app();
    token = await login(EMAIL);
    userId = (await prisma.user.findFirstOrThrow({ where: { email: EMAIL } })).id;
    await prisma.userMfa.deleteMany({ where: { userId } });
    await prisma.signInFailure.deleteMany({});
  });
  afterAll(async () => {
    await prisma.userMfa.deleteMany({ where: { userId } });
    await prisma.signInFailure.deleteMany({});
    resetChallengesForTests();
    await closeApp();
  });

  it('computes the RFC 6238 test vector', () => {
    // RFC 6238 appendix B, SHA-1, T = 59 s → 94287082 (eight digits); its last six are 287082.
    const rfcSecret = Buffer.from('12345678901234567890').toString('base64');
    expect(rfcSecret).toBeTruthy();
    const b32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890" in base32
    expect(base32Decode(b32).toString()).toBe('12345678901234567890');
    expect(codeAt(b32, 1)).toBe('287082');
  });

  it('refuses a code from a step already used, and a code too far from now', () => {
    const s = generateSecret();
    const now = Date.now();
    const step = stepOf(now);
    expect(verifyCode(s, codeAt(s, step), 0, now)).toBe(step);
    expect(verifyCode(s, codeAt(s, step), step, now)).toBeNull();
    expect(verifyCode(s, codeAt(s, step + 3), 0, now)).toBeNull();
  });

  it('seals the secret so the database alone does not give it away, and notices tampering', () => {
    const sealed = seal('JBSWY3DPEHPK3PXP');
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(open(sealed)).toBe('JBSWY3DPEHPK3PXP');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => open(parts.join('.'))).toThrow();
  });

  it('is turned on only once a code from the new secret is typed back', async () => {
    const status = expectOk(await call('GET', '/auth/mfa', { token }), 'status');
    expect(status.enabled).toBe(false);
    const setup = expectOk(await call('POST', '/auth/mfa/setup', { token }), 'setup');
    expect(setup.uri).toMatch(/^otpauth:\/\/totp\/Hivamis:designer%40hiva\.local\?secret=/);
    secret = setup.secret;
    const stored = await prisma.userMfa.findUniqueOrThrow({ where: { userId } });
    expect(stored.pendingSealed).not.toContain(secret);
    expect((await call('POST', '/auth/mfa/enable', { token, payload: { code: '000000' } })).body.error.code).toBe('MFA_CODE_WRONG');
    const on = expectOk(await call('POST', '/auth/mfa/enable', { token, payload: { code: codeAt(secret, stepOf()) } }), 'enable');
    recovery = on.recoveryCodes;
    expect(recovery).toHaveLength(10);
    const row = await prisma.userMfa.findUniqueOrThrow({ where: { userId } });
    expect(JSON.stringify(row.recoveryHashes)).not.toContain(recovery[0]!);
    expect(await prisma.auditEvent.count({ where: { action: 'MFA_ENABLED', entityId: userId } })).toBeGreaterThan(0);
  });

  it('gives no session for the password alone, then one for the code', async () => {
    const first = await passwordLogin();
    expect(first.status).toBe(200);
    expect(first.body.mfaRequired).toBe(true);
    expect(first.body.accessToken).toBeUndefined();
    expect(first.cookie).toBeUndefined();

    expect((await verify(first.body.mfaToken, '123456')).status).toBe(401);
    const ok = await verify(first.body.mfaToken, codeAt(secret, stepOf() + 1));
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
    expect(String(ok.cookie)).toContain('hiva_refresh=');
    const audited = await prisma.auditEvent.findFirst({ where: { action: 'LOGIN', actorId: userId }, orderBy: { createdAt: 'desc' } });
    expect(audited?.reason).toBe('password+totp');
    // The token is spent with its session.
    expect((await verify(first.body.mfaToken, codeAt(secret, stepOf() + 1))).status).toBe(401);
  });

  it('will not take the same code twice', async () => {
    const a = await passwordLogin();
    const b = await passwordLogin();
    // The step used above is spent; the one before it is older still.
    expect((await verify(a.body.mfaToken, codeAt(secret, stepOf() + 1))).status).toBe(401);
    expect((await verify(b.body.mfaToken, codeAt(secret, stepOf()))).status).toBe(401);
  });

  it('takes a recovery code once', async () => {
    const a = await passwordLogin();
    expect((await verify(a.body.mfaToken, recovery[0]!.toUpperCase())).status).toBe(200);
    const b = await passwordLogin();
    expect((await verify(b.body.mfaToken, recovery[0]!)).status).toBe(401);
    expect(expectOk(await call('GET', '/auth/mfa', { token }), 'status').recoveryLeft).toBe(9);
  });

  it('ends a challenge after five wrong tries', async () => {
    await prisma.signInFailure.deleteMany({});
    const a = await passwordLogin('192.0.2.77');
    for (let i = 0; i < 5; i++) await verify(a.body.mfaToken, '111111', '192.0.2.77');
    await prisma.signInFailure.deleteMany({});
    expect((await verify(a.body.mfaToken, recovery[1]!, '192.0.2.77')).status).toBe(401);
  });

  it('is turned off only with the password and a code; an administrator can reset it with a reason', async () => {
    await prisma.signInFailure.deleteMany({});
    expect((await call('POST', '/auth/mfa/disable', { token, payload: { code: recovery[2], password: 'wrong' } })).body.error.code).toBe('MFA_PROOF_WRONG');
    expectOk(await call('POST', '/auth/mfa/disable', { token, payload: { code: recovery[2], password: DEV_PASSWORD } }), 'disable');
    expect((await passwordLogin()).body.accessToken).toBeTruthy();

    // On again, then reset by an administrator.
    const setup = expectOk(await call('POST', '/auth/mfa/setup', { token }), 'setup');
    expectOk(await call('POST', '/auth/mfa/enable', { token, payload: { code: codeAt(setup.secret, stepOf()) } }), 'enable');
    const admin = await login('admin@hiva.local');
    expect((await call('POST', `/users/${userId}/mfa/reset`, { token, payload: { reason: 'گوشی گم شد' } })).status).toBe(403);
    expect((await call('POST', `/users/${userId}/mfa/reset`, { token: admin, payload: { reason: 'ک' } })).status).toBe(400);
    expectOk(await call('POST', `/users/${userId}/mfa/reset`, { token: admin, payload: { reason: 'گوشی همکار گم شد' } }), 'reset');
    expect(await prisma.auditEvent.count({ where: { action: 'MFA_RESET', entityId: userId } })).toBe(1);
    expect((await passwordLogin()).body.accessToken).toBeTruthy();
  });
});
