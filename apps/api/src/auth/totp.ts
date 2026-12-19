/**
 * Two-step sign-in with an authenticator app (security mission 2026-12-19): time-based one-time
 * codes as RFC 6238 defines them (HMAC-SHA1, 30-second steps, six digits), which every authenticator
 * app reads — Google Authenticator, Microsoft Authenticator, Aegis, 1Password and the rest.
 *
 * Nothing here invents cryptography: the code is an HMAC from node:crypto, the stored secret is sealed
 * with AES-256-GCM from node:crypto, and the sealing key is derived with HKDF. The key is MFA_KEY when
 * set (32 bytes, base64), otherwise derived from JWT_SECRET — so a copy of the database alone does not
 * give away anyone's second factor.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../env.js';

export const STEP_SECONDS = 30;
export const DIGITS = 6;
/** One step either side: a phone clock half a minute out still works, and no further. */
export const DRIFT_STEPS = 1;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let value = 0; const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('not base32');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** 160 random bits, as RFC 4226 recommends, in the base32 the apps expect. */
export const generateSecret = (): string => base32Encode(randomBytes(20));

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

export const stepOf = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);

/**
 * The step the code belongs to, or null. A step at or before `lastStep` is refused even when the code is
 * right: a code works once (RFC 6238 §5.2), so one read over a shoulder cannot be replayed.
 */
export function verifyCode(secret: string, code: string, lastStep: number, now = Date.now()): number | null {
  const typed = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(typed)) return null;
  const current = stepOf(now);
  for (let d = -DRIFT_STEPS; d <= DRIFT_STEPS; d++) {
    const step = current + d;
    if (step <= lastStep) continue;
    const expected = Buffer.from(codeAt(secret, step));
    if (timingSafeEqual(expected, Buffer.from(typed))) return step;
  }
  return null;
}

/** The link an authenticator app reads (as a QR code, or typed): otpauth://totp/Issuer:account?… */
export function otpauthUri(secret: string, account: string, issuer = 'Hivamis'): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

// --- the stored secret, sealed ------------------------------------------------------------------

function sealingKey(): Buffer {
  if (env.MFA_KEY) {
    const key = Buffer.from(env.MFA_KEY, 'base64');
    if (key.length !== 32) throw new Error('MFA_KEY must be 32 bytes, base64-encoded');
    return key;
  }
  return Buffer.from(hkdfSync('sha256', env.JWT_SECRET, 'hivamis', 'mfa-secret-v1', 32));
}

/** v1.<iv>.<tag>.<ciphertext>, each base64url: AES-256-GCM, so a tampered value fails to open. */
export function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealingKey(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

export function open(sealed: string): string {
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !body) throw new Error('unknown sealed format');
  const decipher = createDecipheriv('aes-256-gcm', sealingKey(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
}

// --- recovery codes -----------------------------------------------------------------------------

/** Ten single-use codes for a lost phone: 50 random bits each, shown once, kept only as hashes. */
export function generateRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    const s = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

/** High-entropy random codes need no slow hash; SHA-256 keeps them unreadable in a copy of the database. */
export const hashRecovery = (code: string): string =>
  createHash('sha256').update(code.toLowerCase().replace(/[\s-]/g, '')).digest('hex');
