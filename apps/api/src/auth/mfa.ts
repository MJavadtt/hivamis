/**
 * The second step of a sign-in (security mission 2026-12-19). A person who has turned two-step sign-in
 * on is not given a session when their first step succeeds: they get a challenge — a random token that
 * lives five minutes, allows five tries and names the way they came in — and the session only once a
 * code from their authenticator app, or one of their recovery codes, answers it.
 */
import { randomBytes } from 'node:crypto';
import { prisma } from '../db.js';
import type { SignInMethod } from './session.js';

export const CHALLENGE_MS = 5 * 60_000;
export const CHALLENGE_TRIES = 5;

interface Challenge { userId: string; method: SignInMethod; expires: number; tries: number }
const challenges = new Map<string, Challenge>();

function prune(now = Date.now()) {
  for (const [k, c] of challenges) if (c.expires <= now) challenges.delete(k);
}

export async function mfaEnabled(userId: string): Promise<boolean> {
  const row = await prisma.userMfa.findUnique({ where: { userId }, select: { enabledAt: true, secretSealed: true } });
  return !!(row?.enabledAt && row.secretSealed);
}

/** The challenge to answer, or null when the person has not turned two-step sign-in on. */
export async function mfaChallengeFor(userId: string, method: SignInMethod) {
  if (!(await mfaEnabled(userId))) return null;
  prune();
  const token = randomBytes(32).toString('base64url');
  challenges.set(token, { userId, method, expires: Date.now() + CHALLENGE_MS, tries: 0 });
  return { mfaRequired: true as const, mfaToken: token, expiresInSeconds: CHALLENGE_MS / 1000 };
}

/** The challenge behind a token, counting the try; undefined when it is unknown, used up or expired. */
export function takeTry(token: string): Challenge | undefined {
  prune();
  const c = challenges.get(token);
  if (!c) return undefined;
  c.tries += 1;
  if (c.tries > CHALLENGE_TRIES) { challenges.delete(token); return undefined; }
  return c;
}

export const endChallenge = (token: string) => challenges.delete(token);
export const resetChallengesForTests = () => challenges.clear();
