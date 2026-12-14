import type { FastifyPluginAsync } from 'fastify';
import { Prisma } from '@prisma/client';
import {
  createContractSchema, createAmendmentSchema, createInvoiceSchema,
  createPaymentSchema, paginationSchema, updateInvoiceSchema, updateInvoiceSellerSchema,
} from '@hiva/contracts';
import { prisma } from '../db.js';
import { narrowed, reachFor } from '../auth/visibility.js';
import { registerCrud } from '../lib/crud.js';
import { actorFrom, page, parse } from '../lib/http.js';
import { filterWhere } from '../lib/filters.js';
import { registerListFilters } from '../lib/list-filters.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { nextCode } from '../lib/codes.js';
import { claimInvoiceNumber, invoiceNumberFor, previewInvoiceNumber } from '../invoices/numbering.js';
import { baseCurrency, convert, convertMany, currencyFa, D, rateFor, settledEpsilon } from '../finance/fx.js';
import { money, sumOf, toMoney, type Money } from '../lib/money.js';
import { assertOwnReferences } from '../lib/scope.js';
import { isSystemAdmin } from '../auth/grants.js';
import { buyerOf, cleanBuyer, fillCompanyBlanks, printable, sameBuyer, sellerDetailsOf, syncInvoiceSellers } from '../invoices/sellers.js';
import { invoiceWorkbook } from '../invoices/workbook.js';

/** What a line comes to after its discount (ADR-125); the invoice's taxable amount is their sum. */
const netOf = (lines: { quantity: number; unitPrice: number; discount?: number }[]) =>
  lines.reduce((s, l) => D(s).add(D(l.quantity).mul(l.unitPrice).sub(l.discount ?? 0)), D(0));
/**
 * A line may name the media order it bills (#31): only one of the caller's organisation, and — on an
 * invoice that already bills orders — one of its own, so an edit cannot move an order to another invoice.
 */
async function assertMediaLines(organizationId: string, lines: { mediaOrderId?: string }[], invoiceId?: string) {
  const ids = [...new Set(lines.map((l) => l.mediaOrderId).filter((x): x is string => !!x))];
  if (!ids.length) return;
  const found = await prisma.mediaOrder.count({ where: { id: { in: ids }, organizationId, ...(invoiceId ? { OR: [{ clientInvoiceId: invoiceId }, { clientInvoiceId: null }] } : {}) } });
  if (found !== ids.length) throw badRequest('INVOICE_MEDIA_ORDER', 'سفارش رسانه‌ای که ردیف نام می‌برد از این سازمان یا این صورت‌حساب نیست.');
}

/** The client's fields the invoice form prints. */
const BUYER_SELECT = { legalName: true, nationalId: true, economicCode: true, postalCode: true, province: true, county: true, city: true, address: true, phone: true } as const;

const commercialRoutes: FastifyPluginAsync = async (app) => {
  /* ── Contracts ───────────────────────────────────────────────────────── */
  registerCrud(app, {
    path: 'contracts', model: 'contract', workflowEntity: 'contract', codeScope: 'contract',
    permissions: { read: 'contract.read', write: 'contract.request' },
    createSchema: createContractSchema, updateSchema: createContractSchema.partial(),
    sortable: ['createdAt', 'startDate', 'contractValue'],
    searchable: ['title', 'contractNumber', 'scopeSummary'],
    filter: (req) => {
      const { state, companyId, projectId } = req.query as Record<string, string | undefined>;
      return {
        ...(state ? { state } : {}), ...(companyId ? { companyId } : {}),
        ...(projectId ? { projectId } : {}),
      };
    },
    listInclude: {
      company: { select: { id: true, legalName: true } },
      project: { select: { id: true, code: true, name: true } },
    },
    detailInclude: {
      company: true, project: true, proposal: { select: { id: true, code: true, title: true } },
      amendments: { orderBy: { effectiveDate: 'desc' } }, documents: { where: { confidential: false, supersededAt: null } },
    },
    // Roadmap #28: a contract written in another currency is booked at today's rate, and keeps it.
    toCreate: async (input, actor) => {
      const { currency, ...rest } = input as { currency?: string; contractValue: number } & Record<string, unknown>;
      const fx = await convert(prisma, actor.organizationId, currency, rest.contractValue, new Date());
      return { ...rest, contractValue: fx.base, currency: fx.currency, fxRate: fx.fxRate, fxRateDate: fx.fxRateDate, originalValue: fx.original, createdById: actor.id };
    },
    toUpdate: async (input, before, actor) => {
      const { currency, ...rest } = input as { currency?: string; contractValue?: number } & Record<string, unknown>;
      if (rest.contractValue === undefined && currency === undefined) return rest;
      const value = rest.contractValue ?? Number(before.originalValue ?? before.contractValue);
      const fx = await convert(prisma, actor.organizationId, currency ?? before.currency, value, new Date());
      return { ...rest, contractValue: fx.base, currency: fx.currency, fxRate: fx.fxRate, fxRateDate: fx.fxRateDate, originalValue: fx.original };
    },
  });

  app.post('/contracts/:id/amendments', {
    preHandler: [app.authenticate, app.requirePermissions('contract.amend')],
  }, async (req, reply) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const input = parse(createAmendmentSchema, { ...(req.body as object), contractId: id });

    const contract = await prisma.contract.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!contract) throw notFound('قرارداد');
    if (!['SIGNED', 'REGISTERED'].includes(contract.state)) {
      throw badRequest('CONTRACT_NOT_ACTIVE', 'الحاقیه فقط برای قرارداد امضاشده/ثبت‌شده قابل صدور است.');
    }

    // A delta on a contract in another currency is written in that currency (roadmap #28) and
    // booked at today's rate; the contract's base value moves by exactly that booked amount.
    const fx = await convert(prisma, actor.organizationId, contract.currency, input.valueDelta, new Date());
    const amendment = await prisma.$transaction(async (tx) => {
      const created = await tx.amendment.create({
        data: { ...input, valueDelta: fx.base, originalValueDelta: fx.original, fxRate: fx.fxRate, fxRateDate: fx.fxRateDate, createdById: actor.id },
      });
      // An amendment moves the contract value and, when tied to a project, its contract value too.
      const newValue = D(contract.contractValue).add(fx.base);
      const newOriginal = contract.originalValue != null ? D(contract.originalValue).add(input.valueDelta) : null;
      const newEnd = new Date(contract.endDate.getTime() + input.durationDeltaDays * 86_400_000);
      await tx.contract.update({
        where: { id }, data: { contractValue: newValue, originalValue: newOriginal, endDate: newEnd },
      });
      if (contract.projectId) {
        await tx.project.update({
          where: { id: contract.projectId },
          data: { contractValue: newValue, originalContractValue: newOriginal, contractCurrency: contract.currency, plannedEnd: newEnd },
        });
      }
      return created;
    });

    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'CREATE',
      entityType: 'amendment', entityId: amendment.id, after: amendment,
      reason: input.changes, ipAddress: actor.ipAddress, requestId: actor.requestId,
    });
    return reply.code(201).send(amendment);
  });

  /* ── Invoices ────────────────────────────────────────────────────────── */
  // ADR-151: the invoices list filters on its own fields, like every other list (ADR-146).
  const invoiceFilters = registerListFilters(app, {
    path: 'invoices', model: 'invoice', read: 'finance.read', sortable: ['issueDate', 'dueDate', 'total', 'number', 'createdAt'],
    base: async (req) => narrowed('invoice', await reachFor(req, actorFrom(req)), { organizationId: actorFrom(req).organizationId }),
  });
  app.get('/invoices', {
    preHandler: [app.authenticate, app.requirePermissions('finance.read')],
  }, async (req) => {
    const actor = actorFrom(req);
    const q = parse(paginationSchema, req.query);
    const { state, kind, companyId, projectId, sellerId } = req.query as Record<string, string | undefined>;
    const filters = filterWhere(invoiceFilters.fields, req.query);
    const where = narrowed('invoice', await reachFor(req, actor), {
      organizationId: actor.organizationId,
      ...(filters.length ? { AND: filters } : {}),
      ...(state ? { state } : {}), ...(kind ? { kind } : {}),
      ...(companyId ? { companyId } : {}), ...(projectId ? { projectId } : {}), ...(sellerId ? { sellerId } : {}),
    });
    const [items, total] = await Promise.all([
      prisma.invoice.findMany({
        where,
        include: {
          company: { select: { id: true, legalName: true } },
          project: { select: { id: true, code: true, name: true } },
          seller: { select: { id: true, shortName: true, form: true } },
          // Where it stands with سامانهٔ مؤدیان (#32): the latest report only.
          taxSubmissions: { select: { subject: true, status: true, taxId: true }, orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { issueDate: 'desc' },
        skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      }),
      prisma.invoice.count({ where }),
    ]);
    return page(items, total, q);
  });

  app.get('/invoices/:id', {
    preHandler: [app.authenticate, app.requirePermissions('finance.read')],
  }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const invoice = await prisma.invoice.findFirst({ where: { id, organizationId: actor.organizationId },
      include: { company: true, project: true, contract: true, payments: true, seller: { select: { id: true, shortName: true, form: true } } },
    });
    if (!invoice) throw notFound('سند مالی');
    return invoice;
  });

  /**
   * The companies invoices are issued in (ADR-125): «هیوا» and «خط تیره», each printed on its own
   * form. Their details are what that form prints in «مشخصات فروشنده»; an invoice keeps them as they
   * stood when it was issued.
   */
  app.get('/invoice-sellers', {
    preHandler: [app.authenticate, app.requirePermissions('finance.read')],
  }, async (req) => {
    const actor = actorFrom(req);
    // Made by the reference sync — and here, where it is needed, if the sync was switched off
    // (REFERENCE_SYNC=off): without them no invoice can be issued at all.
    await syncInvoiceSellers(prisma, actor.organizationId);
    return prisma.invoiceSeller.findMany({ where: { organizationId: actor.organizationId }, orderBy: { form: 'asc' } });
  });

  app.put('/invoice-sellers/:id', {
    preHandler: [app.authenticate, app.requirePermissions('finance.settle')],
  }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const input = parse(updateInvoiceSellerSchema, req.body);
    const before = await prisma.invoiceSeller.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!before) throw notFound('فروشنده');
    // What was sent changes, a field sent empty (null) is cleared, and what was not sent is left as it was.
    const data = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    const after = await prisma.invoiceSeller.update({ where: { id }, data: { ...data, updatedById: actor.id } });
    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'UPDATE', entityType: 'invoiceSeller', entityId: id,
      before, after, ipAddress: actor.ipAddress, requestId: actor.requestId,
    });
    return after;
  });

  /** «مشخصات خریدار» as the client's record has it — what a new invoice starts from. */
  app.get('/invoices/buyer/:companyId', {
    preHandler: [app.authenticate, app.requirePermissions('finance.invoice')],
  }, async (req) => {
    const actor = actorFrom(req);
    const { companyId } = req.params as { companyId: string };
    const company = await prisma.company.findFirst({ where: { id: companyId, organizationId: actor.organizationId }, select: BUYER_SELECT });
    if (!company) throw notFound('مشتری');
    return buyerOf(company);
  });

  /** The invoice on its company's own Excel form (ADR-125). Exporting is a read, and is audited as one. */
  app.get('/invoices/:id/workbook', {
    preHandler: [app.authenticate, app.requirePermissions('finance.read')],
  }, async (req, reply) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const inv = await prisma.invoice.findFirst({
      where: { id, organizationId: actor.organizationId },
      include: { seller: { select: { form: true } }, company: { select: BUYER_SELECT } },
    });
    if (!inv) throw notFound('سند مالی');
    if (!inv.seller || !inv.sellerDetails) {
      throw new AppError(409, 'INVOICE_NO_SELLER', 'این سند هنوز فروشنده ندارد: ویرایشش کنید و «هیوا» یا «خط تیره» را برگزینید.');
    }
    const { xlsx } = await invoiceWorkbook(printable({ ...inv, seller: inv.seller }));
    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'EXPORT', entityType: 'invoice', entityId: id,
      after: { format: 'xlsx', code: inv.number, form: inv.seller.form }, reason: 'full disclosure',
      ipAddress: actor.ipAddress, userAgent: req.headers['user-agent'] ?? null, requestId: actor.requestId,
    });
    const pretty = `${inv.kind === 'PROFORMA' ? 'پیش‌فاکتور' : 'فاکتور'} ${inv.number}.xlsx`;
    const safe = `invoice-${inv.number}`.replace(/[^\w.-]+/g, '_').slice(0, 80);
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Length', xlsx.length)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', `attachment; filename="${safe}.xlsx"; filename*=UTF-8''${encodeURIComponent(pretty)}`)
      .send(xlsx);
  });

  /** ADR-145: the number an invoice would get if its number were left empty — shown on the form, not reserved. */
  app.get('/invoices/next-number', { preHandler: [app.authenticate, app.requirePermissions('finance.invoice')] }, async (req) => {
    const actor = actorFrom(req);
    const { kind = 'INVOICE', issueDate } = req.query as { kind?: string; issueDate?: string };
    if (!['INVOICE', 'PROFORMA'].includes(kind)) throw badRequest('INVALID_KIND', 'نوع سند باید فاکتور یا پیش‌فاکتور باشد.', { kind });
    const at = issueDate ? new Date(issueDate) : new Date();
    if (Number.isNaN(at.getTime())) throw badRequest('INVALID_DATE', 'تاریخ صدور معتبر نیست.', { issueDate });
    const org = await prisma.organization.findUnique({ where: { id: actor.organizationId }, select: { settings: true } });
    return { kind, number: await previewInvoiceNumber(prisma, actor.organizationId, kind, at, org?.settings) };
  });

  app.post('/invoices', {
    preHandler: [app.authenticate, app.requirePermissions('finance.invoice')],
  }, async (req, reply) => {
    const actor = actorFrom(req);
    const input = parse(createInvoiceSchema, req.body);
    // Every id the request names must be the caller's organisation's (audit SEC-12).
    await assertOwnReferences('invoice', input, actor.organizationId);
    await assertMediaLines(actor.organizationId, input.lines);
    // Totals are computed server-side; a client-supplied total is never trusted. Lines are in the
    // invoice's currency; the base totals use the rate in force on the issue date (roadmap #28).
    const subtotal = netOf(input.lines);
    const taxAmount = subtotal.mul(input.taxPercent).div(100);
    const fx = await convertMany(prisma, actor.organizationId, input.currency, { subtotal, taxAmount }, input.issueDate);
    // ADR-125: the company it is issued in, as it stands today, and the buyer as typed over the client's record.
    const seller = input.sellerId ? await prisma.invoiceSeller.findFirst({ where: { id: input.sellerId, organizationId: actor.organizationId } }) : null;
    const buyer = cleanBuyer(input.buyer);

    const org = await prisma.organization.findUnique({ where: { id: actor.organizationId }, select: { settings: true } });

    const invoice = await prisma.$transaction(async (tx) => {
      // ADR-145: the number typed in, if free, or the next one of its kind and financial year.
      const number = await invoiceNumberFor(tx, actor.organizationId, input.kind, input.number, input.issueDate, org?.settings);
      const made = await tx.invoice.create({
        data: {
          organizationId: actor.organizationId,
          code: await nextCode(tx, 'invoice'),
          kind: input.kind, number, companyId: input.companyId,
          sellerId: seller?.id ?? null, sellerDetails: seller ? (sellerDetailsOf(seller) as object) : Prisma.DbNull,
          buyer: buyer ?? Prisma.DbNull, saleTerms: input.saleTerms ?? null,
          projectId: input.projectId ?? null, contractId: input.contractId ?? null,
          issueDate: input.issueDate, dueDate: input.dueDate ?? null,
          lines: input.lines as object, subtotal: fx.base.subtotal, taxPercent: input.taxPercent,
          taxAmount: fx.base.taxAmount, total: fx.base.subtotal.add(fx.base.taxAmount), notes: input.notes ?? null,
          currency: fx.currency, fxRate: fx.fxRate, fxRateDate: fx.fxRateDate,
          originalSubtotal: fx.original?.subtotal ?? null, originalTaxAmount: fx.original?.taxAmount ?? null,
          originalTotal: fx.original ? fx.original.subtotal.add(fx.original.taxAmount) : null,
          originalPaidAmount: fx.original ? 0 : null,
          createdById: actor.id,
        },
      });
      await audit({
        organizationId: actor.organizationId, actorId: actor.id, action: 'CREATE',
        entityType: 'invoice', entityId: made.id, after: made,
        ipAddress: actor.ipAddress, requestId: actor.requestId,
      }, tx);
      if (input.fillCompany) await fillCompanyBlanks(tx, actor, input.companyId, buyer, made.number);
      return made;
    });
    return reply.code(201).send(invoice);
  });

  /**
   * Editing an invoice (the owner, 2026-10-30; ADR-110): its issuer while it is a draft, the system
   * administrator in any state. What the books need holds for both: the totals are recomputed from the
   * lines as when it was made; never below what has been received; no other currency once something
   * was; nothing the tax system was sent while its answer is awaited; and once posted to the
   * accounting export, not its amount, client, kind or date — that is a cancellation and a new invoice.
   * A receipt moves the state, and so does a total that changes what the receipts settle.
   */
  app.patch('/invoices/:id', {
    preHandler: [app.authenticate, app.requirePermissions('finance.invoice')],
  }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const input = parse(updateInvoiceSchema, req.body);
    await assertOwnReferences('invoice', input, actor.organizationId);
    if (input.lines) await assertMediaLines(actor.organizationId, input.lines, id);
    return prisma.$transaction(async (tx) => {
      const before = await tx.invoice.findFirst({ where: { id, organizationId: actor.organizationId }, include: { taxSubmissions: { select: { subject: true, status: true } } } });
      if (!before) throw notFound('سند مالی');
      const { taxSubmissions, ...was } = before;
      if (was.state !== 'DRAFT' && !isSystemAdmin(actor)) {
        throw new AppError(409, 'INVOICE_NOT_DRAFT', 'سند مالیِ صادرشده ویرایش نمی‌شود؛ فقط پیش‌نویس — یا مدیر سیستم.', { state: was.state });
      }
      // What the edit really changes: both sides read the same way — dates as instants, the rate as a number.
      const held: Record<string, unknown> = { ...was, issueDate: was.issueDate.toISOString(), dueDate: was.dueDate?.toISOString() ?? null, taxPercent: Number(was.taxPercent) };
      const sent: Record<string, unknown> = { ...input, issueDate: input.issueDate?.toISOString(), dueDate: input.dueDate === undefined ? undefined : input.dueDate?.toISOString() ?? null };
      const changes = (k: keyof typeof input) => sent[k] !== undefined && JSON.stringify(sent[k]) !== JSON.stringify(held[k]);
      const amounts = (['lines', 'taxPercent', 'currency', 'issueDate'] as const).some(changes);
      // ADR-125: the company it is issued in, and the buyer printed on it, are what the tax system is told too.
      const sellerChanged = input.sellerId !== undefined && input.sellerId !== was.sellerId;
      const buyer = input.buyer === undefined ? undefined : cleanBuyer(input.buyer);
      const buyerChanged = buyer !== undefined && !sameBuyer(buyer, was.buyer);
      const reported = amounts || sellerChanged || buyerChanged || (['companyId', 'number', 'kind'] as const).some(changes);
      if (reported && taxSubmissions.some((s) => ['QUEUED', 'SENT'].includes(s.status))) {
        throw new AppError(409, 'INVOICE_TAX_IN_FLIGHT', 'گزارش این سند به سامانهٔ مؤدیان در جریان است؛ پس از پاسخ سامانه ویرایشش کنید.');
      }
      if (was.accountingExportId && (amounts || sellerChanged || (['companyId', 'kind'] as const).some(changes))) {
        throw new AppError(409, 'INVOICE_POSTED', 'این سند به خروجی حسابداری رفته است؛ مبلغ، مشتری، فروشنده، نوع و تاریخش دیگر عوض نمی‌شود — آن را باطل کنید و سند تازه صادر کنید.');
      }
      // ADR-145: a new number, or the same number under another kind, must not be another document's.
      if (changes('number') || changes('kind')) {
        await claimInvoiceNumber(tx, actor.organizationId, input.kind ?? was.kind, input.number ?? was.number, id);
      }
      const data: Record<string, unknown> = {};
      for (const k of ['kind', 'number', 'companyId', 'projectId', 'contractId', 'dueDate', 'notes', 'saleTerms'] as const) if (input[k] !== undefined) data[k] = input[k];
      // A draft follows its company's details as they are corrected; an issued invoice keeps what it printed.
      if (input.sellerId !== undefined && (sellerChanged || was.state === 'DRAFT')) {
        const seller = await tx.invoiceSeller.findFirst({ where: { id: input.sellerId, organizationId: actor.organizationId } });
        data.sellerId = input.sellerId;
        data.sellerDetails = seller ? sellerDetailsOf(seller) : Prisma.DbNull;
      }
      if (buyerChanged) data.buyer = buyer ?? Prisma.DbNull;
      if (amounts) {
        const currency = input.currency ?? was.currency;
        const paid = D(was.paidAmount);
        if (currency !== was.currency && paid.gt(0)) {
          throw new AppError(409, 'INVOICE_CURRENCY_PAID', 'برای این سند دریافتی ثبت شده است؛ ارزش دیگر عوض نمی‌شود.');
        }
        const lines = input.lines ?? (was.lines as { description: string; quantity: number; unitPrice: number; discount?: number }[]);
        const taxPercent = input.taxPercent ?? Number(was.taxPercent);
        const issueDate = input.issueDate ?? was.issueDate;
        const subtotal = netOf(lines);
        const taxAmount = subtotal.mul(taxPercent).div(100);
        const fx = await convertMany(tx, actor.organizationId, currency, { subtotal, taxAmount }, issueDate);
        const total = fx.base.subtotal.add(fx.base.taxAmount);
        const originalTotal = fx.original ? fx.original.subtotal.add(fx.original.taxAmount) : null;
        // What the receipts settle, in the invoice's own currency, against the new total.
        const settled = originalTotal ? D(was.originalPaidAmount ?? 0) : paid;
        const owed = originalTotal ?? total;
        const eps = settledEpsilon(fx.currency);
        if (settled.gt(owed.add(eps))) {
          throw new AppError(409, 'INVOICE_BELOW_PAID', 'مبلغ تازهٔ سند از آنچه برایش دریافت شده کمتر است.', { paid: settled.toString(), total: owed.toString() });
        }
        Object.assign(data, {
          issueDate, lines: lines as object, subtotal: fx.base.subtotal, taxPercent, taxAmount: fx.base.taxAmount, total,
          currency: fx.currency, fxRate: fx.fxRate, fxRateDate: fx.fxRateDate,
          originalSubtotal: fx.original?.subtotal ?? null, originalTaxAmount: fx.original?.taxAmount ?? null, originalTotal,
          ...(originalTotal ? { paidAmount: settled.mul(fx.fxRate).toDecimalPlaces(2) } : {}),
        });
        if (['PAID', 'PARTIALLY_PAID'].includes(was.state)) data.state = settled.gte(owed.sub(eps)) ? 'PAID' : settled.gt(0) ? 'PARTIALLY_PAID' : was.state;
      }
      const after = await tx.invoice.update({ where: { id }, data });
      await audit({
        organizationId: actor.organizationId, actorId: actor.id, action: 'UPDATE', entityType: 'invoice', entityId: id,
        before: was, after, ipAddress: actor.ipAddress, requestId: actor.requestId,
      }, tx);
      if (input.fillCompany) await fillCompanyBlanks(tx, actor, after.companyId, buyer ?? cleanBuyer(was.buyer as never), after.number);
      // Accepted by the tax system and changed since: what was reported needs its correction («اصلاحی»).
      const accepted = taxSubmissions.filter((s) => s.status === 'ACCEPTED');
      const taxCorrectionDue = reported && accepted.length > 0 && !accepted.some((s) => s.subject === 'CANCELLATION');
      return { ...after, taxCorrectionDue };
    });
  });

  /* ── Payments ────────────────────────────────────────────────────────── */
  app.get('/payments', {
    preHandler: [app.authenticate, app.requirePermissions('finance.read')],
  }, async (req) => {
    const actor = actorFrom(req);
    const q = parse(paginationSchema, req.query);
    const { direction, projectId, invoiceId } = req.query as Record<string, string | undefined>;
    const where = narrowed('payment', await reachFor(req, actor), {
      organizationId: actor.organizationId,
      ...(direction ? { direction } : {}), ...(projectId ? { projectId } : {}),
      ...(invoiceId ? { invoiceId } : {}),
    });
    const [items, total] = await Promise.all([
      prisma.payment.findMany({
        where, include: { invoice: { select: { id: true, number: true, total: true } } },
        orderBy: { occurredAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      }),
      prisma.payment.count({ where }),
    ]);
    return page(items, total, q);
  });

  /** Recording a receipt rolls the invoice forward to PARTIALLY_PAID / PAID atomically. */
  app.post('/payments', {
    preHandler: [app.authenticate, app.requirePermissions('finance.payment')],
  }, async (req, reply) => {
    const actor = actorFrom(req);
    const input = parse(createPaymentSchema, req.body);
    await assertOwnReferences('payment', input, actor.organizationId);
    const base = await baseCurrency(prisma, actor.organizationId);
    const linked = input.invoiceId
      ? await prisma.invoice.findFirst({ where: { id: input.invoiceId, organizationId: actor.organizationId } })
      : null;
    if (input.invoiceId && !linked) throw notFound('سند مالی');
    if (input.mediaOrderId) {
      const mo = await prisma.mediaOrder.findFirst({ where: { id: input.mediaOrderId, organizationId: actor.organizationId }, select: { id: true } });
      if (!mo) throw notFound('سفارش رسانه');
      if (input.direction !== 'OUT') throw badRequest('MEDIA_PAYMENT_OUT_ONLY', 'پرداخت به رسانه یک پرداخت خروجی است.');
    }
    const foreignInvoice = linked && linked.currency !== base ? linked : null;

    // Roadmap #28. A receipt against an invoice in another currency must say what it is in: read
    // as the wrong currency, a figure is off by the exchange rate — a factor of a million.
    if (foreignInvoice && !input.currency) {
      throw new AppError(422, 'FX_CURRENCY_REQUIRED', `این فاکتور به ${currencyFa(foreignInvoice.currency)} است؛ ارز مبلغ دریافتی را مشخص کنید (${currencyFa(foreignInvoice.currency)} یا ${currencyFa(base)}).`);
    }
    const paidIn = input.currency ?? base;
    if (foreignInvoice && paidIn !== base && paidIn !== foreignInvoice.currency) {
      throw new AppError(422, 'FX_CURRENCY_MISMATCH', `دریافتیِ فاکتور ${currencyFa(foreignInvoice.currency)} باید به همان ارز یا به ${currencyFa(base)} ثبت شود، نه ${currencyFa(paidIn)}.`);
    }
    const fx = await convert(prisma, actor.organizationId, paidIn, input.amount, input.occurredAt);
    // How much of the invoice this settles, counted in the invoice's own currency.
    let settledOriginal: ReturnType<typeof D> | null = null;
    let fxRate = fx.fxRate, fxRateDate = fx.fxRateDate;
    if (foreignInvoice) {
      if (paidIn === foreignInvoice.currency) settledOriginal = D(input.amount);
      else {
        const r = await rateFor(prisma, actor.organizationId, foreignInvoice.currency, input.occurredAt);
        settledOriginal = D(input.amount).div(r.rate).toDecimalPlaces(2);
        fxRate = r.rate; fxRateDate = r.effectiveDate;           // the invoice currency's rate that day
      }
    }

    const payment = await prisma.$transaction(async (tx) => {
      const created = await tx.payment.create({
        data: {
          organizationId: actor.organizationId,
          invoiceId: input.invoiceId ?? null, projectId: input.projectId ?? null,
          supplierId: input.supplierId ?? null, direction: input.direction,
          amount: fx.base, occurredAt: input.occurredAt, method: input.method,
          reference: input.reference ?? null, description: input.description ?? null,
          currency: paidIn, fxRate, fxRateDate, originalAmount: fx.original, settledOriginal,
          mediaOrderId: input.mediaOrderId ?? null,
          createdById: actor.id,
        },
      });

      if (linked && input.direction === 'IN') {
        if (foreignInvoice) {
          // Settled in the invoice's currency; paidAmount is that share at the invoice's own rate,
          // so "outstanding" in base never includes an exchange difference — that is reported as one.
          const agg = await tx.payment.aggregate({ where: { invoiceId: linked.id, direction: 'IN' }, _sum: { settledOriginal: true } });
          const settled = D(agg._sum.settledOriginal ?? 0);
          const total = D(linked.originalTotal ?? 0);
          const capped = settled.gt(total) ? total : settled;
          await tx.invoice.update({
            where: { id: linked.id },
            data: {
              originalPaidAmount: settled, paidAmount: capped.mul(linked.fxRate).toDecimalPlaces(2),
              state: settled.gte(total.sub(settledEpsilon(linked.currency))) ? 'PAID' : settled.gt(0) ? 'PARTIALLY_PAID' : linked.state,
            },
          });
        } else {
          const agg = await tx.payment.aggregate({
            where: { invoiceId: linked.id, direction: 'IN' }, _sum: { amount: true },
          });
          // Decimals (audit CALC-2): a float sum of payments could fall a hair short of the total.
          const paid = money(agg._sum.amount);
          const total = money(linked.total);
          await tx.invoice.update({
            where: { id: linked.id },
            data: {
              paidAmount: paid,
              state: paid.gte(total.sub(settledEpsilon(base))) ? 'PAID' : paid.gt(0) ? 'PARTIALLY_PAID' : linked.state,
            },
          });
        }
      }
      return created;
    });

    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'CREATE',
      entityType: 'payment', entityId: payment.id, after: payment,
      ipAddress: actor.ipAddress, requestId: actor.requestId,
    });
    return reply.code(201).send(payment);
  });

  /** Doc_H §J.91 / §15 — settle the project and tick the financial closure condition. */
  app.post('/projects/:id/settle', {
    preHandler: [app.authenticate, app.requirePermissions('finance.settle')],
  }, async (req, reply) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const { notes } = (req.body ?? {}) as { notes?: string };

    const project = await prisma.project.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!project) throw notFound('پروژه');

    const invoices = await prisma.invoice.findMany({
      where: { projectId: id, state: { not: 'CANCELLED' } },
    });
    // Decimals (audit CALC-2): a float balance of exactly-paid invoices could be 5e-17 — never zero.
    const totalInvoiced = sumOf(invoices.map((i) => i.total));
    const totalReceived = sumOf(invoices.map((i) => i.paidAmount));
    const balance = totalInvoiced.sub(totalReceived);
    // Within half of the base currency's smallest unit is settled (audit CALC-3): a rate conversion's
    // last digit is not a debt.
    const within = settledEpsilon(await baseCurrency(prisma, actor.organizationId));
    const status = balance.abs().lte(within) && totalInvoiced.gt(0) ? 'FULLY_SETTLED' : balance.gt(0) ? 'PARTIAL' : 'DISPUTED';

    const settlement = await prisma.$transaction(async (tx) => {
      const s = await tx.settlement.upsert({
        where: { projectId: id },
        create: {
          projectId: id, totalInvoiced, totalReceived, balance, status,
          notes: notes ?? null, settledById: actor.id,
        },
        update: { totalInvoiced, totalReceived, balance, status, notes: notes ?? null, settledById: actor.id },
      });
      await tx.closureChecklist.upsert({
        where: { projectId: id },
        create: {
          projectId: id, financialStatusClear: status === 'FULLY_SETTLED', updatedById: actor.id,
        },
        update: { financialStatusClear: status === 'FULLY_SETTLED', updatedById: actor.id },
      });
      return s;
    });

    await audit({
      organizationId: actor.organizationId, actorId: actor.id, action: 'UPDATE',
      entityType: 'settlement', entityId: settlement.id, after: settlement,
      ipAddress: actor.ipAddress, requestId: actor.requestId,
    });
    return reply.code(201).send(settlement);
  });

  /** Project P&L — budget vs actual cost vs revenue, with declared-cost breakdown by unit. */
  app.get('/projects/:id/finance', {
    preHandler: [app.authenticate, app.requirePermissions('finance.read')],
  }, async (req) => {
    const actor = actorFrom(req);
    const { id } = req.params as { id: string };
    const project = await prisma.project.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!project) throw notFound('پروژه');

    const [invoices, payments, costs, settlement] = await Promise.all([
      prisma.invoice.findMany({ where: { projectId: id } }),
      prisma.payment.findMany({ where: { projectId: id } }),
      prisma.costDeclaration.findMany({ where: { workOrder: { projectId: id } } }),
      prisma.settlement.findUnique({ where: { projectId: id } }),
    ]);

    // Decimals (audit CALC-2), each figure rounded once where it leaves.
    const units: Record<string, Money> = {};
    for (const c of costs) units[c.departmentCode] = (units[c.departmentCode] ?? money(0)).add(money(c.internalCost)).add(money(c.externalCost));
    const byUnit = Object.fromEntries(Object.entries(units).map(([k, v]) => [k, toMoney(v)]));
    const actual = sumOf(Object.values(units));
    const revenue = money(project.contractValue);
    const invoiced = sumOf(invoices.filter((i) => i.state !== 'CANCELLED').map((i) => i.total));
    const received = sumOf(invoices.map((i) => i.paidAmount));
    const budget = money(project.plannedBudget);

    return {
      budget: toMoney(budget), actualCost: toMoney(actual), revenue: toMoney(revenue),
      margin: toMoney(revenue.sub(actual)),
      marginPercent: revenue.gt(0) ? toMoney(revenue.sub(actual).div(revenue).mul(100)) : null,
      budgetVariance: toMoney(budget.sub(actual)),
      budgetVariancePercent: budget.gt(0) ? toMoney(budget.sub(actual).div(budget).mul(100)) : null,
      invoiced: toMoney(invoiced), received: toMoney(received), outstanding: toMoney(invoiced.sub(received)),
      costByUnit: byUnit, invoices, payments, settlement,
    };
  });
};

export default commercialRoutes;
