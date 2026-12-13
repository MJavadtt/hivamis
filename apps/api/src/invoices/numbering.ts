import type { Tx } from '../db.js';
import { AppError } from '../lib/errors.js';

/**
 * ADR-145 (master brief Phase 13) — invoice and proforma numbers.
 *
 * A number left empty is given by the server as «پیشوند-سال مالی-ردیف»: «F-1405-119», «PF-1405-7». The
 * financial year is the Jalali year of the issue date in Tehran. The sequence continues after the highest
 * number of that shape already used, so numbers typed in by hand or brought from Mizito (F-1404-118) are
 * kept as they are and never handed out again.
 *
 * Every number given or typed in is claimed under one transaction lock per organisation and kind. Two
 * invoices issued at the same moment therefore cannot get the same number, and a typed number already in
 * use is refused.
 */
export const DEFAULT_PREFIX: Record<string, string> = { INVOICE: 'F', PROFORMA: 'PF' };

const fyFormat = new Intl.DateTimeFormat('en-u-ca-persian', { timeZone: 'Asia/Tehran', year: 'numeric' });
export function financialYearOf(d: Date): number {
  return Number.parseInt(fyFormat.formatToParts(d).find((p) => p.type === 'year')!.value, 10);
}

/** The prefix for a kind: the organisation's own setting (`settings.invoiceNumberPrefix`), else F / PF. */
export function prefixFor(kind: string, settings: unknown): string {
  const own = (settings as { invoiceNumberPrefix?: Record<string, unknown> } | null)?.invoiceNumberPrefix?.[kind];
  const p = typeof own === 'string' ? own.trim() : '';
  return /^[A-Za-z0-9؀-ۿ]{1,10}$/.test(p) ? p : (DEFAULT_PREFIX[kind] ?? 'F');
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Held to the end of the caller's transaction: one number decision at a time per organisation and kind. */
async function lockNumbers(tx: Tx, organizationId: string, kind: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice-number:${organizationId}:${kind}`}))`;
}

/** The highest sequence already used under this head («F-1405-»), or 0. */
async function highestUsed(tx: Tx, organizationId: string, kind: string, head: string): Promise<number> {
  const pattern = `^${escape(head)}[0-9]{1,15}$`;
  const rows = await tx.$queryRaw<{ max: bigint | number | null }[]>`
    SELECT MAX(CAST(substring(number from ${head.length + 1}::int) AS bigint)) AS max
    FROM invoices WHERE "organizationId" = ${organizationId} AND kind = ${kind} AND number ~ ${pattern}
  `;
  return Number(rows[0]?.max ?? 0);
}

/** What the next number would be — shown on the form; nothing is reserved. */
export async function previewInvoiceNumber(tx: Tx, organizationId: string, kind: string, issueDate: Date, settings: unknown): Promise<string> {
  const head = `${prefixFor(kind, settings)}-${financialYearOf(issueDate)}-`;
  const scope = `invoice-number:${organizationId}:${kind}:${head}`;
  const [used, counter] = await Promise.all([
    highestUsed(tx, organizationId, kind, head),
    tx.$queryRaw<{ value: number }[]>`SELECT value FROM counters WHERE scope = ${scope}`,
  ]);
  return `${head}${Math.max(used, Number(counter[0]?.value ?? 0)) + 1}`;
}

/** Gives the next number, inside the caller's transaction (the one that writes the invoice). */
export async function assignInvoiceNumber(tx: Tx, organizationId: string, kind: string, issueDate: Date, settings: unknown): Promise<string> {
  await lockNumbers(tx, organizationId, kind);
  const head = `${prefixFor(kind, settings)}-${financialYearOf(issueDate)}-`;
  const scope = `invoice-number:${organizationId}:${kind}:${head}`;
  const used = await highestUsed(tx, organizationId, kind, head);
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO counters (id, scope, value) VALUES (gen_random_uuid(), ${scope}, ${used + 1}::int)
    ON CONFLICT (scope) DO UPDATE SET value = GREATEST(counters.value, ${used}::int) + 1
    RETURNING value
  `;
  return `${head}${Number(rows[0]!.value)}`;
}

/** A number typed in: kept as typed, unless another document of the same kind already has it. */
export async function claimInvoiceNumber(tx: Tx, organizationId: string, kind: string, number: string, exceptId?: string): Promise<void> {
  await lockNumbers(tx, organizationId, kind);
  const taken = await tx.invoice.findFirst({
    where: { organizationId, kind, number, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true, code: true },
  });
  if (taken) {
    throw new AppError(409, 'INVOICE_NUMBER_TAKEN', kind === 'PROFORMA'
      ? `شمارهٔ «${number}» پیش‌تر برای پیش‌فاکتور ${taken.code} به کار رفته است؛ شمارهٔ دیگری بنویسید یا آن را خالی بگذارید تا خودکار داده شود.`
      : `شمارهٔ «${number}» پیش‌تر برای فاکتور ${taken.code} به کار رفته است؛ شمارهٔ دیگری بنویسید یا آن را خالی بگذارید تا خودکار داده شود.`,
    { id: taken.id, number });
  }
}

/** The number an invoice is written with: the typed one, claimed, or the next one given. */
export async function invoiceNumberFor(
  tx: Tx, organizationId: string, kind: string, typed: string | undefined | null, issueDate: Date, settings: unknown,
): Promise<string> {
  const t = typed?.trim();
  if (t) { await claimInvoiceNumber(tx, organizationId, kind, t); return t; }
  return assignInvoiceNumber(tx, organizationId, kind, issueDate, settings);
}
