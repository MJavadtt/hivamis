import Fastify, { type FastifyInstance } from 'fastify';
import { guardRecordRoutes, setReadPermissions } from './auth/visibility.js';
import { WORKFLOW_READ_PERMISSION } from '@hiva/contracts';
import { DOCUMENT_POLICIES } from './pdf/access.js';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { env, trustProxy } from './env.js';
import { prisma } from './db.js';
import { findActiveDemoAccounts } from './lib/demo-accounts.js';
import { AppError } from './lib/errors.js';
import { localizeError, requestLocale } from './lib/i18n.js';
import { LOG_REDACT } from './lib/log.js';
import { rateKey, requestContext } from './lib/request-context.js';
import { verifyAccessToken } from './auth/tokens.js';
import { pdfEngineHealthyCached } from './pdf/renderer.js';
import authPlugin from './auth/plugin.js';
import idempotencyPlugin from './lib/idempotency.js';
import authRoutes from './routes/auth.js';
import workflowRoutes from './routes/workflow.js';
import crmRoutes from './routes/crm.js';
import deliveryRoutes from './routes/delivery.js';
import qualityRoutes from './routes/quality.js';
import commercialRoutes from './routes/commercial.js';
import resourceRoutes from './routes/resources.js';
import governanceRoutes from './routes/governance.js';
import formRoutes from './routes/forms.js';
import reportRoutes from './routes/reports.js';
import adminRoutes from './routes/admin.js';
import documentRoutes from './routes/documents.js';
import aiRoutes from './routes/ai.js';
import searchRoutes from './routes/search.js';
import dataReviewRoutes from './routes/data-review.js';
import pdfRoutes from './routes/pdf.js';
import historyRoutes from './routes/history.js';
import savedFilterRoutes from './routes/saved-filters.js';
import projectUpdateRoutes from './routes/project-updates.js';
import accountMonitorRoutes from './routes/account-monitor.js';
import accountabilityRoutes from './routes/accountability.js';
import myHistoryRoutes from './routes/my-history.js';
import recordsRoutes from './routes/records.js';
import notesRoutes from './routes/notes.js';
import metroRoutes from './routes/metro.js';
import myWorkRoutes from './routes/my-work.js';
import memoryRoutes from './routes/memory.js';
import securityRoutes from './routes/security.js';
import mfaRoutes from './routes/mfa.js';
import meetingRoutes from './routes/meetings.js';
import askRoutes from './routes/ask.js';
import fxRoutes from './routes/fx.js';
import revenueRoutes from './routes/revenue.js';
import mediaRoutes from './routes/media.js';
import integrationRoutes from './routes/integrations.js';
import taxRoutes from './routes/tax.js';
import accountingRoutes from './routes/accounting.js';
import clientApprovalRoutes from './routes/client-approvals.js';
import portalRoutes from './routes/portal.js';
import esignRoutes from './routes/esign.js';
import liveRoutes from './routes/live.js';
import messengerRoutes from './routes/messenger.js';
import annotationRoutes from './routes/annotations.js';
import brandRoutes from './routes/brand.js';
import identityRoutes from './routes/identity.js';
import peopleRoutes from './routes/people.js';
import chatRoutes from './routes/chat.js';
import aiCreateRoutes from './routes/ai-create.js';
import positionRoutes from './routes/positions.js';
import aiPlanRoutes from './routes/ai-plans.js';
import teamChatRoutes from './routes/team-chat.js';
import profileRoutes from './routes/profile.js';
import draftRoutes from './routes/drafts.js';
import bookingRoutes from './routes/bookings.js';
import venueRoutes from './routes/venues.js';
import siteProjectRoutes from './routes/site-projects.js';
import rentalRoutes from './routes/rentals.js';
import unitsRoutes from './routes/units.js';
import guideRoutes from './routes/guide.js';
import delegationRoutes from './routes/delegations.js';
import waiverRoutes from './routes/waivers.js';
import ruleRoutes from './routes/rules.js';
import orgRuleRoutes from './routes/org-rules.js';
import onboardingRoutes from './routes/onboarding.js';
import pushRoutes from './routes/push.js';
import { APP_VERSION } from './version.js';

export async function buildApp(): Promise<FastifyInstance> {
  // The rules the running code declares become a version row if they changed since last boot,
  // so every transition can name the rules that allowed it (roadmap #4).
  // Extensions first (roadmap #47): what they add is part of the rules being registered. A broken
  // one stops the boot — see src/extensions/loader.ts.
  const { loadExtensions } = await import('./extensions/loader.js');
  await loadExtensions();
  const { registerRuleSets } = await import('./workflow/rules.js');
  await registerRuleSets().catch(() => undefined);
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      ...(env.NODE_ENV === 'development'
        ? { transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } } }
        : {}),
      // Never let credentials or tokens reach the logs (audit SEC-11).
      redact: LOG_REDACT,
    },
    genReqId: () => randomUUID(),
    bodyLimit: 2 * 1024 * 1024,
    // Never `true` by default: with unconditional trust, any client can set X-Forwarded-For
    // and rotate itself through rate-limit buckets. See TRUST_PROXY in env.ts.
    trustProxy,
  });

  // A request-scoped store (roadmap #46): opened here, so everything the request runs sees its own.
  // An in-process request made by the assistant keeps whom it reads for (audit PERF-1); any other starts clean.
  app.addHook('onRequest', (_req, _reply, done) => requestContext.run({ agentFor: requestContext.getStore()?.agentFor }, done));

  // The shield (security mission 2026-12-19): an address it has blocked is refused before anything else
  // runs, and every response is scored on its way out. See security/shield.ts.
  const { registerShield } = await import('./security/shield.js');
  await registerShield(app);

  await app.register(helmet, {
    contentSecurityPolicy: false, // the API serves JSON + downloads only; the SPA sets its own CSP
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  // Audit SEC-4: the refresh token's cookie. Unsigned: it is a random secret, not a claim to verify.
  await app.register(cookie);
  await app.register(cors, {
    origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()),
    credentials: true,
  });
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: '1 minute',
    // Keyed on IP. @fastify/rate-limit runs in onRequest and authentication runs in preHandler, so
    // req.user is not populated here. The one exception is the assistant's own in-process reads,
    // counted against the person they are for (audit PERF-1) — known from the request's context,
    // never from anything the request says about itself.
    //
    // And a signed-in person is counted as themselves (the owner, 2026-11-16: «با افزایش تعداد
    // کاربران، سیستم از کار می‌افتد»): everyone behind the office router arrives from one address
    // and shared one budget, so a handful of people at work used it up for all. The token is
    // verified here — a made-up one buys no bucket of its own — and what has none stays the address's.
    keyGenerator: async (req) => {
      const agent = rateKey(req.ip);
      if (agent !== req.ip) return agent;
      const bearer = req.headers.authorization;
      if (bearer?.startsWith('Bearer ')) {
        const claims = await verifyAccessToken(bearer.slice(7)).catch(() => null);
        if (claims?.sub) return `user:${claims.sub}`;
      }
      return req.ip;
    },
  });
  // What a route reads whole into memory stops here; the routes that stream to disk lift it (ADR-124).
  await app.register(multipart, {
    limits: { fileSize: env.IN_MEMORY_FILE_MB * 1024 * 1024, files: 1 },
  });
  await app.register(fastifyStatic, {
    root: path.resolve(env.STORAGE_DIR),
    serve: false, // reply.sendFile only — no directory listing, no public path
  });

  await app.register(authPlugin);
  await app.register(idempotencyPlugin);

  app.setErrorHandler((error, req, reply) => {
    // The error goes back in the language the request asked for; logs keep the Persian (Hivamis task 7).
    const send = (status: number, body: { code: string; message: string; details?: unknown }) =>
      reply.code(status).send({ error: { ...localizeError(body, requestLocale(req.headers['accept-language'])), requestId: req.id } });
    if (error instanceof AppError) {
      return send(error.statusCode, { code: error.code, message: error.messageFa, details: error.details ?? undefined });
    }
    if ((error as { statusCode?: number }).statusCode === 429) {
      return send(429, { code: 'RATE_LIMITED', message: 'تعداد درخواست‌ها بیش از حد مجاز است.' });
    }
    // Fastify's own refusals of a malformed request — an empty or broken JSON body, an unknown content
    // type, a body too large — are the client's to fix, not a server fault (found in F-9's browser check).
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500 && /^FST_/.test(String((error as { code?: string }).code))) {
      return status === 413 ? send(413, { code: 'PAYLOAD_TOO_LARGE', message: 'حجم درخواست بیش از حد مجاز است.' })
        : status === 415 ? send(415, { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'نوع محتوای درخواست پذیرفته نیست.' })
          : send(400, { code: 'BAD_REQUEST', message: 'بدنهٔ درخواست نادرست است.' });
    }
    // Prisma unique-constraint violation
    if ((error as { code?: string }).code === 'P2002') {
      return send(409, { code: 'DUPLICATE', message: 'رکورد تکراری است.' });
    }
    if ((error as { code?: string }).code === 'P2025') {
      return send(404, { code: 'NOT_FOUND', message: 'رکورد یافت نشد.' });
    }
    if ((error as { code?: string }).code === 'P2003') {
      return send(400, { code: 'FK_VIOLATION', message: 'ارجاع نامعتبر به رکورد دیگر.' });
    }
    req.log.error({ err: error }, 'unhandled error');
    // Internal details are logged, never returned.
    return send(500, { code: 'INTERNAL_ERROR', message: 'خطای داخلی سرور رخ داد.' });
  });

  app.get('/health', async () => ({ status: 'ok', uptime: process.uptime(), version: APP_VERSION }));

  app.get('/health/ready', async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      return reply.code(503).send({ status: 'not-ready', database: 'down' });
    }
    // Non-blocking: seeded demo accounts are a deployment defect, not an outage. Reported so
    // monitoring can alert on a non-zero count without the service failing its readiness probe.
    const demoAccounts =
      env.NODE_ENV === 'production'
        ? await findActiveDemoAccounts().then((r) => r.count).catch(() => null)
        : 0;
    // Also non-blocking: a missing browser degrades PDF export to a 503 and leaves the rest of
    // the platform working (ADR-014), so it must not fail the readiness probe. docs/pdf-export.md
    // told operators to verify the engine here, which until now reported nothing about it.
    const pdf = await pdfEngineHealthyCached().catch(() => false);
    return { status: 'ready', database: 'up', demoAccounts, pdf: pdf ? 'up' : 'unavailable' };
  });

  app.get('/health/live', async () => ({ status: 'alive' }));

  await app.register(async (api) => {
    // ADR-127: a record out of the caller's reach is as absent as one that does not exist.
    setReadPermissions({ entity: (e) => WORKFLOW_READ_PERMISSION[e], kind: (k) => (DOCUMENT_POLICIES as Record<string, { permissions: readonly string[] }>)[k]?.permissions });
    guardRecordRoutes(api);
    await api.register(authRoutes);
    await api.register(workflowRoutes);
    await api.register(crmRoutes);
    await api.register(deliveryRoutes);
    await api.register(qualityRoutes);
    await api.register(commercialRoutes);
    await api.register(resourceRoutes);
    await api.register(governanceRoutes);
    await api.register(formRoutes);
    await api.register(reportRoutes);
    await api.register(adminRoutes);
    await api.register(documentRoutes);
    await api.register(aiRoutes);
    await api.register(searchRoutes);
    await api.register(dataReviewRoutes);
    await api.register(pdfRoutes);
    await api.register(historyRoutes);
    await api.register(savedFilterRoutes);
    await api.register(projectUpdateRoutes);
    await api.register(accountMonitorRoutes);
    await api.register(accountabilityRoutes);
    await api.register(myHistoryRoutes);
    await api.register(recordsRoutes);
    await api.register(notesRoutes);
    await api.register(metroRoutes);
    await api.register(myWorkRoutes);
    await api.register(delegationRoutes);
    await api.register(waiverRoutes);
    await api.register(ruleRoutes);
    await api.register(orgRuleRoutes);
    await api.register(onboardingRoutes);
    await api.register(pushRoutes);
    await api.register(memoryRoutes);
    await api.register(securityRoutes);
    await api.register(mfaRoutes);
    await api.register(meetingRoutes);
    await api.register(askRoutes);
    await api.register(fxRoutes);
    await api.register(revenueRoutes);
    await api.register(mediaRoutes);
    await api.register(integrationRoutes);
    await api.register(taxRoutes);
    await api.register(accountingRoutes);
    await api.register(clientApprovalRoutes);
    await api.register(portalRoutes);
    await api.register(esignRoutes);
    await api.register(liveRoutes);
    await api.register(messengerRoutes);
    await api.register(annotationRoutes);
    await api.register(brandRoutes);
    await api.register(identityRoutes);
    await api.register(peopleRoutes);
    await api.register(chatRoutes);
    await api.register(aiCreateRoutes);
    await api.register(positionRoutes);
    await api.register(aiPlanRoutes);
    await api.register(teamChatRoutes);
    await api.register(profileRoutes);
    await api.register(draftRoutes);
    await api.register(bookingRoutes);
    // ADR-103: venues, deployment projects and rentals.
    await api.register(venueRoutes);
    await api.register(siteProjectRoutes);
    await api.register(rentalRoutes);
    await api.register(unitsRoutes);
    await api.register(guideRoutes);
  }, { prefix: '/api/v1' });

  /** Machine-readable route inventory, used by the docs and smoke tests. */
  app.get('/api/v1/_routes', async () =>
    app.printRoutes({ commonPrefix: false }).split('\n').filter(Boolean));

  return app;
}
