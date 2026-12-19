import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { requestContext } from '../lib/request-context.js';
import { actorFrom, parse } from '../lib/http.js';
import { badRequest } from '../lib/errors.js';
import { hasPermission } from '../auth/plugin.js';
import { deployedReleases } from '../setup/releases.js';
import { UPDATE_KINDS, projectUpdates, type UpdateKind } from '../projects/updates.js';

/**
 * ADR-147 — the latest updates in the reader's projects; ADR-152 — the system's own updates, and the daily
 * window that tells of them. (The owner, 2026-12-16: the page of project updates stays; the window after
 * signing in tells what changed in the system itself.)
 */
const DAY = 24 * 60 * 60 * 1000;
/** How many releases are «the latest». */
const LATEST = 3;
const prefsSchema = z.object({ enabled: z.boolean() });

/** Today's date on the organisation's own clock. */
async function dayFor(organizationId: string, now = new Date()): Promise<string> {
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true } });
  return dayOf(now, org?.timezone ?? undefined);
}
export const dayOf = (d: Date, timeZone = 'Asia/Tehran') =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

const wantsNotice = async (userId: string) =>
  (await prisma.userPreference.findUnique({ where: { userId }, select: { dailySummary: true } }))?.dailySummary ?? true;

export default async function projectUpdateRoutes(app: FastifyInstance): Promise<void> {
  app.get('/project-updates', { preHandler: [app.authenticate, app.requirePermissions('project.read')] }, async (req) => {
    const actor = actorFrom(req);
    const q = req.query as { days?: string; kind?: string; projectId?: string; mine?: string };
    const days = Math.min(Math.max(Number(q.days ?? 7) || 7, 1), 90);
    const kinds = (q.kind ?? '').split(',').filter(Boolean);
    if (kinds.some((k) => !(UPDATE_KINDS as readonly string[]).includes(k))) throw badRequest('UPDATE_KIND', 'نوع به‌روزرسانی شناخته نیست.', { kind: q.kind });
    const since = new Date(Date.now() - days * DAY);
    const out = await projectUpdates(actor, { since, kinds: kinds as UpdateKind[], projectId: q.projectId, includeOwn: q.mine === 'include', limit: 300 });
    return { ...out, since, days };
  });

  /* ── The system's own updates (ADR-152) ─────────────────────────────── */

  /** Every release deployed here, newest first: the page shows the last three open and the rest below. */
  app.get('/system-updates', { preHandler: [app.authenticate, app.requirePermissions('system.updates')] }, async (req) => {
    const items = await deployedReleases(actorFrom(req).permissions);
    return { items, latest: LATEST };
  });

  /**
   * The daily window after signing in: the last three releases, once per person per calendar day of the
   * organisation's clock. That it was shown is kept here, so a refresh, another page, another device or a
   * second sign-in that day does not bring it back.
   */
  app.get('/me/system-notice', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const day = await dayFor(actor.organizationId);
    const enabled = await wantsNotice(actor.id);
    if (!hasPermission(req, 'system.updates')) return { day, due: false, enabled, items: [] };
    const [today, last] = await Promise.all([
      prisma.dailySummary.findUnique({ where: { userId_day: { userId: actor.id, day } } }),
      prisma.dailySummary.findFirst({ where: { userId: actor.id, day: { not: day } }, orderBy: { shownAt: 'desc' }, select: { shownAt: true } }),
    ]);
    const items = (await deployedReleases(actor.permissions)).slice(0, LATEST);
    return {
      day, enabled, shownAt: today?.shownAt ?? null, due: enabled && !today && items.length > 0,
      // New to this person: deployed since the window was last in front of them.
      items: items.map((r) => ({ ...r, isNew: !last || r.deployedAt > last.shownAt })),
    };
  });

  app.post('/me/system-notice/seen', { preHandler: [app.authenticate, app.requirePermissions('system.updates')] }, async (req) => {
    const actor = actorFrom(req);
    const day = await dayFor(actor.organizationId);
    // An administrator looking in as someone (ADR-109) does not spend that person's window.
    if (requestContext.getStore()?.actingAdminId) return { day, shownAt: null };
    const total = Math.min((await deployedReleases(actor.permissions)).length, LATEST);
    await prisma.dailySummary.createMany({ data: [{ organizationId: actor.organizationId, userId: actor.id, day, total }], skipDuplicates: true });
    const row = await prisma.dailySummary.findUniqueOrThrow({ where: { userId_day: { userId: actor.id, day } } });
    return { day, shownAt: row.shownAt };
  });

  app.get('/me/preferences/system-notice', { preHandler: [app.authenticate] }, async (req) => ({ enabled: await wantsNotice(actorFrom(req).id) }));

  app.put('/me/preferences/system-notice', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const { enabled } = parse(prefsSchema, req.body);
    await prisma.userPreference.upsert({
      where: { userId: actor.id },
      create: { userId: actor.id, organizationId: actor.organizationId, dailySummary: enabled },
      update: { dailySummary: enabled },
    });
    return { enabled };
  });
}
