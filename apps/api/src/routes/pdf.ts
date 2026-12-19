import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../db.js';
import { requestLocale, translate } from '../lib/i18n.js';
import { withLocale } from '../lib/locale-context.js';
import { actorFrom } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { badRequest } from '../lib/errors.js';
import { DOCUMENT_POLICIES, buildDocument, isDocumentKind, type DocumentKind } from '../pdf/index.js';
import { renderPdf } from '../pdf/renderer.js';
import { dateTime } from '../pdf/fmt.js';
import { discoverAttachments } from '../pdf/attachments.js';
import { MAX_BUNDLE_ITEMS, buildBundle } from '../pdf/bundle.js';
import { bundleSchema } from '@hiva/contracts';
import { parse } from '../lib/http.js';
import { loadCase } from '../reports/case.js';
import { caseWorkbook } from '../reports/case-output.js';

/**
 * Printed-document endpoints.
 *
 * Exporting is a read: the permission gate is the one that guards the underlying record, and the
 * rendered page is additionally field-redacted (see pdf/access.ts). Every export is written to the
 * audit trail with the list of sections withheld, so a later reviewer can tell which variant of a
 * document a given user actually received.
 */
const pdfRoutes: FastifyPluginAsync = async (app) => {
  /** Document kinds this caller may export — drives which PDF buttons the UI renders. */
  app.get('/pdf/_kinds', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    return Object.entries(DOCUMENT_POLICIES).map(([kind, policy]) => ({
      kind,
      titleFa: policy.titleFa,
      permissions: policy.permissions,
      allowed: policy.permissions.every((p) => actor.permissions.includes(p)),
    }));
  });

  app.get('/pdf/:kind/:id', { preHandler: [app.authenticate] }, async (req, reply) => {
    const actor = actorFrom(req);
    const { kind, id } = req.params as { kind: string; id: string };

    if (!isDocumentKind(kind)) {
      throw badRequest('UNKNOWN_KIND', `نوع سند «${kind}» پشتیبانی نمی‌شود.`);
    }

    // Same gate as reading the record — a PDF is never a way around the permission model.
    const policy = DOCUMENT_POLICIES[kind];
    await app.requirePermissions(...policy.permissions)(req);

    // In the reader's language (ADR-154); an invoice on its company's own form stays as that form is.
    const locale = requestLocale(req.headers['accept-language']);
    const doc = await withLocale(locale, () => buildDocument(kind, id, actor.organizationId, req.user!));

    // The footer names the person who took the copy; the token carries no display name.
    const exporter = await prisma.user.findUnique({
      where: { id: actor.id },
      select: { fullName: true },
    });
    const title = translate(doc.titleFa, locale);
    const footer = await withLocale(locale, async () => translate(`${doc.titleFa} — استخراج توسط ${exporter?.fullName ?? '—'} در ${dateTime(new Date())}`, locale));
    const pdf = await renderPdf(doc.html, {
      locale,
      headerRight: doc.code,
      landscape: doc.bare || policy.landscape,
      footerNote: footer,
      bare: doc.bare,
    });

    await audit({
      organizationId: actor.organizationId,
      actorId: actor.id,
      action: 'EXPORT',
      entityType: kind,
      entityId: id,
      after: { format: 'pdf', code: doc.code, withheld: doc.redaction.withheld },
      reason: doc.redaction.withheld.length
        ? `redacted: ${doc.redaction.withheld.join(', ')}`
        : 'full disclosure',
      ipAddress: actor.ipAddress,
      userAgent: req.headers['user-agent'] ?? null,
      requestId: actor.requestId,
    });

    // ASCII fallback plus RFC 5987 form, so Persian document codes survive every browser.
    const safe = `${kind}-${doc.code}`.replace(/[^\w.-]+/g, '_').slice(0, 80);
    const pretty = `${title}-${doc.code}.pdf`;

    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Length', pdf.length)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store')
      .header(
        'Content-Disposition',
        `attachment; filename="${safe}.pdf"; filename*=UTF-8''${encodeURIComponent(pretty)}`,
      )
      .send(pdf);
  });

  /**
   * ADR-140: the complete case report as a workbook — the same snapshot as its PDF (`/pdf/case-report/:id`),
   * one sheet per part. The project's visibility is checked by the hook on `/projects/:id`.
   */
  app.get('/projects/:id/case-report.xlsx', { preHandler: [app.authenticate, app.requirePermissions('project.read', 'report.export')] }, async (req, reply) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const report = await loadCase(id, req.user!);
    const locale = requestLocale(req.headers['accept-language']);
    const file = await caseWorkbook(report, locale);
    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'EXPORT', entityType: 'case-report', entityId: id,
      after: { format: 'xlsx', code: report.code, withheld: report.withheld },
      reason: report.withheld.length ? `redacted: ${report.withheld.join(', ')}` : 'full disclosure',
      ipAddress: actor.ipAddress, userAgent: req.headers['user-agent'] ?? null, requestId: actor.requestId,
    });
    const safe = `case-report-${report.code}`.replace(/[^\w.-]+/g, '_').slice(0, 80);
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'no-store')
      .header('Content-Disposition', `attachment; filename="${safe}.xlsx"; filename*=UTF-8''${encodeURIComponent(`${translate('گزارش کامل پرونده', locale)}-${report.code}.xlsx`)}`)
      .send(file);
  });

  /**
   * What may travel with this document: cross-referenced records, structural children and
   * uploaded files. Items the caller cannot export are omitted rather than shown as locked —
   * listing them would disclose that they exist.
   */
  app.get('/pdf/:kind/:id/attachments', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const { kind, id } = req.params as { kind: string; id: string };
    if (!isDocumentKind(kind)) throw badRequest('UNKNOWN_KIND', `نوع سند «${kind}» پشتیبانی نمی‌شود.`);

    await app.requirePermissions(...DOCUMENT_POLICIES[kind].permissions)(req);

    const groups = await discoverAttachments(kind, id, actor.organizationId, req.user!);
    return {
      groups,
      maxItems: MAX_BUNDLE_ITEMS,
      totalAvailable: groups.reduce((n, g) => n + g.items.length, 0),
    };
  });

  /** The main document plus the selected attachments, merged into one PDF. */
  // ADR-140: a bundle is an export — taken away only with report.export, whatever its parts would need.
  app.post('/pdf/:kind/:id/bundle', { preHandler: [app.authenticate, app.requirePermissions('report.export')] }, async (req, reply) => {
    const actor = actorFrom(req);
    const { kind, id } = req.params as { kind: string; id: string };
    if (!isDocumentKind(kind)) throw badRequest('UNKNOWN_KIND', `نوع سند «${kind}» پشتیبانی نمی‌شود.`);

    await app.requirePermissions(...DOCUMENT_POLICIES[kind].permissions)(req);
    const body = parse(bundleSchema, req.body);

    const items = body.items.filter((i) => isDocumentKind(i.kind)) as { kind: DocumentKind; id: string }[];
    const locale = requestLocale(req.headers['accept-language']);
    const result = await withLocale(locale, () => buildBundle(kind, id, { items, fileIds: body.fileIds }, actor.organizationId, req.user!));

    await audit({
      organizationId: actor.organizationId,
      actorId: actor.id,
      action: 'EXPORT',
      entityType: kind,
      entityId: id,
      after: {
        format: 'pdf-bundle',
        sections: result.included.length,
        included: result.included,
        notEmbedded: result.notEmbedded,
        withheld: result.withheld,
      },
      reason: `bundle of ${result.included.length} section(s)` +
        (result.withheld.length ? ` — redacted: ${result.withheld.join(', ')}` : ' — full disclosure'),
      ipAddress: actor.ipAddress,
      userAgent: req.headers['user-agent'] ?? null,
      requestId: actor.requestId,
    });

    const safe = `bundle-${kind}-${id}`.replace(/[^\w.-]+/g, '_').slice(0, 80);
    const pretty = `${translate('بسته کامل اسناد', locale).replace(/\s+/g, '-')}-${result.included[0]?.title ?? kind}.pdf`;

    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Length', result.pdf.length)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store')
      .header('X-Bundle-Sections', String(result.included.length))
      .header(
        'Content-Disposition',
        `attachment; filename="${safe}.pdf"; filename*=UTF-8''${encodeURIComponent(pretty)}`,
      )
      .send(result.pdf);
  });

  /** Exports recorded for one record — lets an owner see who took a copy and how much they saw. */
  app.get('/pdf/:kind/:id/exports', {
    preHandler: [app.authenticate, app.requirePermissions('admin.audit')],
  }, async (req) => {
    const actor = actorFrom(req);
    const { kind, id } = req.params as { kind: string; id: string };
    return prisma.auditEvent.findMany({
      where: { organizationId: actor.organizationId, action: 'EXPORT', entityType: kind, entityId: id },
      include: { actor: { select: { fullName: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  });
};

export default pdfRoutes;
