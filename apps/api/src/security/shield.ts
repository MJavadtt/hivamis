/**
 * The shield (security mission, 2026-12-19): the automatic part of the response to hostile traffic.
 *
 * The anomaly detectors (security/anomalies.ts) read the audit trail every quarter-hour and only ever
 * inform a person. That is right for what people do with their own accounts; it is too slow for a
 * machine that is walking the API for holes — a scanner sends thousands of requests in those fifteen
 * minutes. The shield watches responses as they leave and scores each network address by what its
 * anonymous traffic looks like:
 *
 *   - a request whose address or query carries an attack signature (path traversal, script or SQL
 *     injection, a hunt for .env, wp-admin and their kin)              10 points
 *   - a refused permission                                               2 points
 *   - a 401 or a 404 from the API                                        1 point
 *
 * Past the threshold within the window, the address is blocked for a while: fifteen minutes for the
 * first strike in a day, doubling with each strike, never more than a day. Never for good.
 *
 * What it never does:
 *   - block a request that carries a valid sign-in. An office reaches the server from one address;
 *     one misbehaving machine on it must not lock everyone out. Signed-in people are limited one by
 *     one already (the rate limiter), and what they do is the detectors' to read.
 *   - score signed-in traffic at all, apart from attack signatures, which raise an alert about the
 *     person instead (a person with a valid account sending injection strings is a case for a human).
 *   - block the addresses in SECURITY_ALLOWLIST, or loopback.
 *
 * Every block is a row in ip_blocks with its evidence, an audit event and an alert to the people who
 * read the audit trail, and can be lifted by them. SHIELD_MODE=monitor records and alerts without
 * blocking; off does nothing.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isIP } from 'node:net';
import { prisma } from '../db.js';
import { env } from '../env.js';
import { verifyAccessToken } from '../auth/tokens.js';
import { notify } from '../mail/notify.js';

export const SHIELD = {
  windowMs: 5 * 60_000,
  threshold: 120,
  baseBlockMs: 15 * 60_000,
  maxBlockMs: 24 * 60 * 60_000,
  strikeMemoryMs: 24 * 60 * 60_000,
  points: { signature: 10, forbidden: 2, unauthorized: 1, notFound: 1 },
  /** At most this many addresses are tracked at once; the oldest are forgotten first. */
  maxTracked: 50_000,
} as const;

/** Patterns no person's ordinary use of this application produces. Tested on the decoded address and query. */
export const SIGNATURES: Array<[string, RegExp]> = [
  ['PATH_TRAVERSAL', /(\.\.[/\\])|(%2e%2e)|(%252e)/i],
  ['SYSTEM_FILE', /\/etc\/(passwd|shadow|hosts)|\/proc\/self|win\.ini|boot\.ini/i],
  ['SCRIPT_INJECTION', /<\s*script|javascript:|\bon(error|load)\s*=|<\s*svg[^>]*\bon\w+\s*=/i],
  ['SQL_INJECTION', /\bunion\b[\s\S]{0,40}\bselect\b|\bpg_sleep\s*\(|\bsleep\s*\(\s*\d|\bbenchmark\s*\(|information_schema|'\s*or\s*'?1'?\s*=\s*'?1|\bor\s+1\s*=\s*1\b/i],
  ['TEMPLATE_INJECTION', /\$\{jndi:|\{\{\s*7\s*\*\s*7\s*\}\}|\$\{\s*7\s*\*\s*7\s*\}/i],
  ['PROBE', /\/(wp-admin|wp-login|xmlrpc\.php|phpmyadmin|\.env\b|\.git\/|\.aws\/|actuator\b|cgi-bin|server-status|\.ds_store)/i],
  ['FOREIGN_STACK', /\.(php|aspx?|jsp|cgi)(\?|$)/i],
];

export type ShieldMode = 'enforce' | 'monitor' | 'off';

interface Tally {
  first: number;
  score: number;
  counts: Record<string, number>;
  sample: string[];
}

const tallies = new Map<string, Tally>();
/** Active blocks by address: until when, and the row that says why. */
const blocks = new Map<string, { until: number; id: string }>();
/** Strikes in the last day, by address: how long the next block lasts. */
const strikes = new Map<string, { count: number; last: number }>();
let loaded = false;

export function shieldMode(): ShieldMode {
  const m = env.SHIELD_MODE ?? (env.NODE_ENV === 'production' ? 'enforce' : 'monitor');
  return m;
}

/** Decodes once, twice if the first pass still holds escapes (double encoding is itself a tell). */
function decoded(url: string): string {
  let s = url;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(s.replace(/\+/g, ' '));
      if (next === s) break;
      s = next;
    } catch { break; }
  }
  return `${url}\n${s}`;
}

export function signatureOf(url: string): string | null {
  const text = decoded(url);
  for (const [name, re] of SIGNATURES) if (re.test(text)) return name;
  return null;
}

// --- the allow list -------------------------------------------------------------------------------

function v4ToInt(ip: string): number | null {
  const m = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

function parseAllow(list: string): Array<(ip: string) => boolean> {
  return list.split(',').map((x) => x.trim()).filter(Boolean).map((entry) => {
    const [base, bitsText] = entry.split('/');
    const baseInt = v4ToInt(base ?? '');
    if (baseInt !== null) {
      const bits = bitsText === undefined ? 32 : Math.max(0, Math.min(32, Number(bitsText)));
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (ip: string) => { const n = v4ToInt(ip); return n !== null && ((n & mask) >>> 0) === ((baseInt & mask) >>> 0); };
    }
    const exact = entry.toLowerCase();
    return (ip: string) => ip.toLowerCase() === exact;
  });
}

let allowCache: { raw: string; tests: Array<(ip: string) => boolean> } | null = null;
export function isAllowed(ip: string): boolean {
  if (!ip || ip === '::1' || /^(::ffff:)?127\./.test(ip)) return true;
  const raw = env.SECURITY_ALLOWLIST ?? '';
  if (!allowCache || allowCache.raw !== raw) allowCache = { raw, tests: parseAllow(raw) };
  return allowCache.tests.some((t) => t(ip));
}

// --- blocks ---------------------------------------------------------------------------------------

/** Loads the blocks still running, so a restart does not forget them. */
export async function loadBlocks(): Promise<void> {
  const now = new Date();
  const rows = await prisma.ipBlock.findMany({ where: { until: { gt: now }, liftedAt: null }, take: 10_000 });
  for (const r of rows) blocks.set(r.ipAddress, { until: r.until.getTime(), id: r.id });
  const recent = await prisma.ipBlock.groupBy({
    by: ['ipAddress'], where: { blockedAt: { gt: new Date(Date.now() - SHIELD.strikeMemoryMs) } },
    _count: { _all: true }, _max: { blockedAt: true },
  });
  for (const r of recent) strikes.set(r.ipAddress, { count: r._count._all, last: r._max.blockedAt?.getTime() ?? Date.now() });
  loaded = true;
}

export function activeBlock(ip: string, now = Date.now()): { until: number; id: string } | null {
  const b = blocks.get(ip);
  if (!b) return null;
  if (b.until <= now) { blocks.delete(ip); return null; }
  return b;
}

export function blockLengthMs(strike: number): number {
  return Math.min(SHIELD.baseBlockMs * 2 ** Math.max(0, strike - 1), SHIELD.maxBlockMs);
}

const pending = new Set<Promise<unknown>>();
/** Resolves once every block and alert raised so far is written (for tests and orderly shutdown). */
export async function shieldSettled(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}
function track<T>(p: Promise<T>): void {
  pending.add(p);
  void p.finally(() => pending.delete(p));
}

/**
 * Decided at once, in memory — the very next request from the address is already refused — and then
 * written down with its evidence, its audit row and its alert.
 */
function raiseBlock(ip: string, tally: Tally, reason: string, mode: ShieldMode, log: (err: unknown) => void): void {
  const now = Date.now();
  const prior = strikes.get(ip);
  // Watching only: one record an hour for an address is enough to show what enforcing would do.
  if (mode !== 'enforce' && prior && now - prior.last < 60 * 60_000) return;
  const strike = prior && now - prior.last < SHIELD.strikeMemoryMs ? prior.count + 1 : 1;
  const ms = blockLengthMs(strike);
  const until = mode === 'enforce' ? now + ms : now;
  strikes.set(ip, { count: strike, last: now });
  const entry = { until, id: '' };
  if (mode === 'enforce') blocks.set(ip, entry);
  const evidence = { score: tally.score, counts: tally.counts, sample: tally.sample, windowStart: new Date(tally.first).toISOString(), mode };
  const minutes = Math.round(ms / 60_000);
  track((async () => {
    const row = await prisma.ipBlock.create({ data: { ipAddress: ip, reason, evidence, strike, until: new Date(until) } });
    entry.id = row.id;
    const message = mode === 'enforce'
      ? `نشانی ${ip} به دلیل ترافیک مهاجم (${reasonFa(reason)}) به مدت ${minutes} دقیقه مسدود شد؛ درخواست‌های دارای ورود معتبر از این نشانی همچنان پذیرفته می‌شوند. امتیاز ${tally.score} در ${Math.round((now - tally.first) / 1000)} ثانیه.`
      : `نشانی ${ip} ترافیک مهاجم (${reasonFa(reason)}) فرستاد؛ حالت پایش است و مسدود نشد. امتیاز ${tally.score}.`;
    await alertEveryOrganization({
      kind: 'AUTO_BLOCK', severity: 'HIGH', actorId: null, ipAddress: ip,
      windowStart: new Date(tally.first), windowEnd: new Date(now),
      evidence: { ...evidence, blockId: row.id, strike, minutes },
      messageFa: message, fingerprint: `AUTO_BLOCK:${ip}:${row.id}`,
    });
  })().catch(log));
}

export function reasonFa(reason: string): string {
  return ({ SCANNING: 'پویش نشانی‌ها', ATTACK_SIGNATURES: 'الگوهای حمله', AUTH_FLOOD: 'هجوم ورود ناموفق' } as Record<string, string>)[reason] ?? reason;
}

interface AlertInput {
  kind: string; severity: string; actorId: string | null; ipAddress: string | null;
  windowStart: Date; windowEnd: Date; evidence: Record<string, unknown>; messageFa: string; fingerprint: string;
}

/** An address is not an organisation's: every organisation's reviewers hear of it (one, in a single-tenant install). */
async function alertEveryOrganization(a: AlertInput, onlyOrg?: string): Promise<void> {
  const orgs = onlyOrg ? [{ id: onlyOrg }] : await prisma.organization.findMany({ select: { id: true } });
  for (const { id: organizationId } of orgs) {
    const exists = await prisma.securityAlert.findUnique({ where: { organizationId_fingerprint: { organizationId, fingerprint: a.fingerprint } }, select: { id: true } });
    if (exists) continue;
    const alert = await prisma.securityAlert.create({ data: { organizationId, ...a, evidence: a.evidence as object } });
    await prisma.auditEvent.create({
      data: {
        organizationId, actorId: null, action: 'SECURITY_AUTO_RESPONSE', entityType: 'securityAlert', entityId: alert.id,
        after: { kind: a.kind, ipAddress: a.ipAddress, evidence: a.evidence } as object, ipAddress: a.ipAddress,
      },
    }).catch(() => undefined);
    const reviewers = await prisma.user.findMany({
      where: { organizationId, isActive: true, deletedAt: null, roles: { some: { role: { permissions: { some: { permission: { code: 'admin.audit' } } } } } } },
      select: { id: true },
    });
    for (const r of reviewers) {
      if (r.id === a.actorId) continue;
      await notify({
        userId: r.id, kind: 'SECURITY_ALERT', severity: 'WARNING',
        title: a.kind === 'AUTO_BLOCK' ? 'هشدار امنیتی — مسدودسازی خودکار' : 'هشدار امنیتی — ورودی مشکوک',
        body: a.messageFa, entityType: 'securityAlert', entityId: alert.id,
      });
    }
  }
}

/** Lifted by a person: the block ends now, and the address starts the day with a clean slate. */
export async function liftBlock(id: string, actorId: string, note: string): Promise<boolean> {
  const row = await prisma.ipBlock.findUnique({ where: { id } });
  if (!row || row.liftedAt) return false;
  await prisma.ipBlock.update({ where: { id }, data: { liftedAt: new Date(), liftedById: actorId, liftNote: note } });
  const current = blocks.get(row.ipAddress);
  if (current && (current.id === id || current.id === '')) blocks.delete(row.ipAddress);
  strikes.delete(row.ipAddress);
  tallies.delete(row.ipAddress);
  return true;
}

// --- scoring --------------------------------------------------------------------------------------

function tally(ip: string, now: number): Tally {
  let t = tallies.get(ip);
  if (!t || now - t.first > SHIELD.windowMs) {
    t = { first: now, score: 0, counts: {}, sample: [] };
    tallies.delete(ip);
    if (tallies.size >= SHIELD.maxTracked) {
      const oldest = tallies.keys().next().value;
      if (oldest !== undefined) tallies.delete(oldest);
    }
    tallies.set(ip, t);
  }
  return t;
}

/** Scores one finished anonymous request; returns the reason when it tips the address over. */
export function score(ip: string, kind: keyof typeof SHIELD.points | `sig:${string}`, line: string, now = Date.now()): string | null {
  const t = tally(ip, now);
  const isSig = kind.startsWith('sig:');
  t.score += isSig ? SHIELD.points.signature : SHIELD.points[kind as keyof typeof SHIELD.points];
  t.counts[kind] = (t.counts[kind] ?? 0) + 1;
  if (t.sample.length < 12) t.sample.push(line.slice(0, 200));
  if (t.score < SHIELD.threshold) return null;
  const sigs = Object.entries(t.counts).filter(([k]) => k.startsWith('sig:')).reduce((n, [, v]) => n + v, 0);
  const reason = sigs * SHIELD.points.signature >= t.score / 2 ? 'ATTACK_SIGNATURES'
    : (t.counts.unauthorized ?? 0) > (t.counts.notFound ?? 0) ? 'AUTH_FLOOD' : 'SCANNING';
  return reason;
}

export function resetShieldForTests(): void {
  pending.clear(); tallies.clear(); blocks.clear(); strikes.clear(); allowCache = null; loaded = false;
}

async function hasValidSignIn(req: FastifyRequest): Promise<string | null> {
  const bearer = req.headers.authorization;
  if (!bearer?.startsWith('Bearer ')) return null;
  const claims = await verifyAccessToken(bearer.slice(7)).catch(() => null);
  return claims?.sub ?? null;
}

const flagged = new WeakMap<FastifyRequest, string>();

/** Wires the shield into the app: a block check before anything else, scoring after the response. */
export async function registerShield(app: FastifyInstance): Promise<void> {
  if (shieldMode() === 'off') return;
  await loadBlocks().catch((err) => app.log.warn({ err }, 'shield: could not load blocks'));

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const ip = req.ip;
    const sig = signatureOf(req.url);
    if (sig) flagged.set(req, sig);
    if (shieldMode() !== 'enforce' || isAllowed(ip)) return;
    const block = activeBlock(ip);
    if (!block) return;
    if (await hasValidSignIn(req)) return;
    const seconds = Math.max(1, Math.ceil((block.until - Date.now()) / 1000));
    reply.header('Retry-After', String(seconds));
    return reply.code(403).send({
      error: {
        code: 'ADDRESS_BLOCKED',
        message: 'این نشانی به دلیل ترافیک مشکوک موقتاً مسدود است. اگر همکار سامانه هستید وارد شوید یا با مدیر سامانه تماس بگیرید.',
        retryAfterSeconds: seconds, requestId: req.id,
      },
    });
  });

  app.addHook('onResponse', async (req: FastifyRequest, reply: FastifyReply) => {
    const ip = req.ip;
    if (isAllowed(ip)) return;
    const code = reply.statusCode;
    if (code === 403 && (reply.getHeader('Retry-After') !== undefined) && activeBlock(ip)) return; // the shield's own refusal
    const sig = flagged.get(req);
    // Signed in: as the route found it, or — on a path no route serves — as the token says.
    const claims = (req as { user?: { sub?: string; organizationId?: string } }).user;
    let userId = claims?.sub;
    let organizationId = claims?.organizationId;
    if (!userId && req.headers.authorization?.startsWith('Bearer ')) {
      const c = await verifyAccessToken(req.headers.authorization.slice(7)).catch(() => null);
      userId = c?.sub; organizationId = c?.organizationId;
    }
    const line = `${req.method} ${req.url} → ${code}`;
    if (userId) {
      if (sig) {
        // A signed-in person sending attack strings: a case for a human, never an address block.
        track(alertEveryOrganization({
          kind: 'SUSPICIOUS_INPUT', severity: 'MEDIUM', actorId: userId, ipAddress: ip,
          windowStart: new Date(), windowEnd: new Date(), evidence: { signature: sig, request: line },
          messageFa: `درخواستی با الگوی حمله (${sig}) از حساب یک همکار فرستاده شد. ممکن است حساب در دست کس دیگری باشد.`,
          fingerprint: `SUSPICIOUS_INPUT:${userId}:${new Date().toISOString().slice(0, 13)}`,
        }, organizationId).catch((err) => req.log.error({ err }, 'shield: could not record an alert')));
      }
      return;
    }
    let kind: Parameters<typeof score>[1] | null = null;
    if (sig) kind = `sig:${sig}`;
    else if (code === 403) kind = 'forbidden';
    else if (code === 401) kind = 'unauthorized';
    else if (code === 404 && req.url.startsWith('/api/')) kind = 'notFound';
    if (!kind) return;
    const reason = score(ip, kind, line);
    if (!reason || activeBlock(ip)) return;
    const evidence = tallies.get(ip)!;
    tallies.delete(ip);
    raiseBlock(ip, evidence, reason, shieldMode(), (err) => req.log.error({ err }, 'shield: could not record a block'));
  });
}

export const shieldLoaded = () => loaded;
export const isIpLike = (s: string) => isIP(s.replace(/^::ffff:/, '')) !== 0;
