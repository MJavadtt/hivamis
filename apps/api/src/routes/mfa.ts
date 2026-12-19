import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { env } from '../env.js';
import { actorFrom, parse } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { badRequest, notFound, unauthorized } from '../lib/errors.js';
import { verifyPassword } from '../auth/password.js';
import { assertMayTry, clearFailures, recordFailure } from '../auth/throttle.js';
import { issueSession } from '../auth/session.js';
import { hasPassword } from './identity.js';
import { endChallenge, takeTry } from '../auth/mfa.js';
import {
  generateRecoveryCodes, generateSecret, hashRecovery, open, otpauthUri, seal, verifyCode,
} from '../auth/totp.js';

/**
 * Two-step sign-in (security mission 2026-12-19): turned on by each person for themselves, from their
 * own page; answered at sign-in; turned off by them with their password and a code, or reset by an
 * administrator for someone who lost their phone — every one of those in the audit trail.
 */
const codeSchema = z.object({ code: z.string().trim().min(6).max(20) });
const verifySchema = z.object({ mfaToken: z.string().min(20).max(100), code: z.string().trim().min(6).max(20) });
const disableSchema = z.object({ code: z.string().trim().min(6).max(20), password: z.string().max(200).optional() });
const resetSchema = z.object({ reason: z.string().trim().min(5).max(500) });

const RATE = { rateLimit: { max: env.LOGIN_RATE_LIMIT_MAX, timeWindow: '1 minute' } };

/** Roles whose accounts open the whole system: two-step sign-in is pressed on them. */
const PRIVILEGED = ['admin.users', 'admin.settings', 'admin.roles', 'admin.audit'];

/** A code from the app, or a recovery code (spent on use). Returns what answered, or null. */
async function answer(userId: string, code: string): Promise<'totp' | 'recovery' | null> {
  const row = await prisma.userMfa.findUnique({ where: { userId } });
  if (!row?.enabledAt || !row.secretSealed) return null;
  const step = verifyCode(open(row.secretSealed), code, row.lastStep);
  if (step !== null) {
    // Conditional on the step not having moved: two requests with the same code, only one wins.
    const won = await prisma.userMfa.updateMany({ where: { userId, lastStep: { lt: step } }, data: { lastStep: step } });
    return won.count ? 'totp' : null;
  }
  const hashes = (row.recoveryHashes as string[]) ?? [];
  const h = hashRecovery(code);
  if (!hashes.includes(h)) return null;
  const spent = await prisma.userMfa.updateMany({
    where: { userId, updatedAt: row.updatedAt },
    data: { recoveryHashes: hashes.filter((x) => x !== h) },
  });
  return spent.count ? 'recovery' : null;
}

const mfaRoutes: FastifyPluginAsync = async (app) => {
  app.get('/auth/mfa', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const row = await prisma.userMfa.findUnique({ where: { userId: actor.id } });
    return {
      enabled: !!row?.enabledAt,
      enabledAt: row?.enabledAt ?? null,
      recoveryLeft: row?.enabledAt ? ((row.recoveryHashes as string[]) ?? []).length : 0,
      recommended: actor.permissions.some((p) => PRIVILEGED.includes(p)),
    };
  });

  /** A fresh secret, not yet in force: it counts only once a code from it is typed back. */
  app.post('/auth/mfa/setup', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const existing = await prisma.userMfa.findUnique({ where: { userId: actor.id } });
    if (existing?.enabledAt) throw badRequest('MFA_ALREADY_ON', 'ورود دومرحله‌ای پیش‌تر روشن است');
    const user = await prisma.user.findUniqueOrThrow({ where: { id: actor.id }, select: { email: true } });
    const secret = generateSecret();
    await prisma.userMfa.upsert({
      where: { userId: actor.id },
      create: { userId: actor.id, pendingSealed: seal(secret) },
      update: { pendingSealed: seal(secret) },
    });
    return { secret, uri: otpauthUri(secret, user.email) };
  });

  app.post('/auth/mfa/enable', { preHandler: [app.authenticate], config: RATE }, async (req) => {
    const actor = actorFrom(req);
    const { code } = parse(codeSchema, req.body);
    await assertMayTry(`mfa:${actor.id}`, req.ip);
    const row = await prisma.userMfa.findUnique({ where: { userId: actor.id } });
    if (row?.enabledAt) throw badRequest('MFA_ALREADY_ON', 'ورود دومرحله‌ای پیش‌تر روشن است');
    if (!row?.pendingSealed) throw badRequest('MFA_NOT_SET_UP', 'نخست کد راه‌اندازی را بگیرید');
    const secret = open(row.pendingSealed);
    const step = verifyCode(secret, code, 0);
    if (step === null) {
      await recordFailure(`mfa:${actor.id}`, req.ip);
      throw badRequest('MFA_CODE_WRONG', 'کد نادرست است؛ کد تازهٔ برنامه را وارد کنید');
    }
    await clearFailures(`mfa:${actor.id}`, req.ip);
    const codes = generateRecoveryCodes();
    await prisma.userMfa.update({
      where: { userId: actor.id },
      data: { secretSealed: row.pendingSealed, pendingSealed: null, enabledAt: new Date(), lastStep: step, recoveryHashes: codes.map(hashRecovery) },
    });
    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'MFA_ENABLED', entityType: 'user', entityId: actor.id,
      ipAddress: actor.ipAddress, userAgent: actor.userAgent, requestId: actor.requestId,
    });
    // Shown once, here; only their hashes are kept.
    return { enabled: true, recoveryCodes: codes };
  });

  app.post('/auth/mfa/disable', { preHandler: [app.authenticate], config: RATE }, async (req) => {
    const actor = actorFrom(req);
    const { code, password } = parse(disableSchema, req.body);
    await assertMayTry(`mfa:${actor.id}`, req.ip);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: actor.id }, select: { passwordHash: true } });
    const passwordOk = !hasPassword(user.passwordHash) || (password ? await verifyPassword(user.passwordHash, password) : false);
    const answered = passwordOk ? await answer(actor.id, code) : null;
    if (!answered) {
      await recordFailure(`mfa:${actor.id}`, req.ip);
      throw badRequest('MFA_PROOF_WRONG', 'رمز عبور یا کد نادرست است');
    }
    await clearFailures(`mfa:${actor.id}`, req.ip);
    await prisma.userMfa.delete({ where: { userId: actor.id } });
    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'MFA_DISABLED', entityType: 'user', entityId: actor.id,
      ipAddress: actor.ipAddress, userAgent: actor.userAgent, requestId: actor.requestId,
    });
    return { enabled: false };
  });

  /** The second step: a code answers the challenge the first step returned, and the session follows. */
  app.post('/auth/mfa/verify', { config: RATE }, async (req, reply) => {
    const { mfaToken, code } = parse(verifySchema, req.body);
    const challenge = takeTry(mfaToken);
    if (!challenge) throw unauthorized('مهلت ورود دومرحله‌ای تمام شده است؛ دوباره وارد شوید.');
    const key = `mfa:${challenge.userId}`;
    await assertMayTry(key, req.ip);
    const answered = await answer(challenge.userId, code);
    if (!answered) {
      await recordFailure(key, req.ip);
      const user = await prisma.user.findUnique({ where: { id: challenge.userId }, select: { organizationId: true } });
      if (user) {
        await audit({
          organizationId: user.organizationId, actorId: challenge.userId, action: 'LOGIN_FAILED', entityType: 'user', entityId: challenge.userId,
          reason: 'mfa-code-wrong', ipAddress: req.ip, userAgent: req.headers['user-agent'] ?? null,
        }).catch(() => undefined);
      }
      throw unauthorized('کد نادرست است');
    }
    endChallenge(mfaToken);
    await clearFailures(key, req.ip);
    return issueSession(challenge.userId, req, reply, challenge.method, { secondStep: answered });
  });

  /** For someone who lost their phone and their recovery codes: an administrator turns it off, with a reason. */
  app.post('/users/:id/mfa/reset', {
    preHandler: [app.authenticate, app.requirePermissions('admin.users')],
  }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const { reason } = parse(resetSchema, req.body);
    const target = await prisma.user.findFirst({ where: { id, organizationId: actor.organizationId }, select: { id: true } });
    if (!target) throw notFound('کاربر');
    if (target.id === actor.id) throw badRequest('SELF_RESET', 'ورود دومرحله‌ای خودتان را از صفحهٔ خودتان خاموش کنید');
    const removed = await prisma.userMfa.deleteMany({ where: { userId: id } });
    if (!removed.count) throw badRequest('MFA_NOT_ON', 'ورود دومرحله‌ای این کاربر روشن نیست');
    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'MFA_RESET', entityType: 'user', entityId: id,
      reason, ipAddress: actor.ipAddress, userAgent: actor.userAgent, requestId: actor.requestId,
    });
    return { reset: true };
  });
};

export default mfaRoutes;
