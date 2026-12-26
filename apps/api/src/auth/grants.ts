/**
 * What each role may do in an organisation (Hivamis task 6). The managing director, deputy, system
 * administrator and account manager hold everything; every other role holds what the organisation's
 * administrator granted — or, until then, the default it started with. A change is a new grant row,
 * the old one kept, and a new version of the permissions rule set (roadmap #4).
 *
 * Read on every sign-in and token refresh, and its version on every request, so it is cached per
 * organisation for a few seconds; the process that makes a change forgets its copy at once.
 */
import {
  SPLIT_PERMISSIONS, withSplitPermissions,
  FIXED_ROLES, FULL_ACCESS_GRANT, FULL_ACCESS_ROLES, OVERSIGHT_GRANTOR_ROLE, OVERSIGHT_PERMISSIONS, PERMISSIONS, effectiveRoleMap, permissionsForRoles,
  type Permission, type RoleCode, type RoleMap,
} from '@hiva/contracts';
import type { Tx } from '../db.js';
import { prisma } from '../db.js';
import { AppError, badRequest } from '../lib/errors.js';

export interface GrantRow { roleCode: string; permissions: string[]; note: string | null; grantedById: string; createdAt: Date }
export interface OrgGrants {
  map: RoleMap;
  /** How many grants each role has had here — a token naming an older count for one of its roles is stale. */
  roleVersions: Record<string, number>;
  current: Map<string, GrantRow>;
  at: number;
}

const TTL_MS = 10_000;
const cache = new Map<string, OrgGrants>();

/** ADR-140: when each split permission reached this server — read once, then kept. */
let arrivedCache: Partial<Record<string, Date>> | null = null;
async function splitsArrived(tx: Tx): Promise<Partial<Record<string, Date>>> {
  if (arrivedCache) return arrivedCache;
  // The first start with a split records its arrival — at once after the migration that made the table.
  await tx.permissionSplit.createMany({ data: SPLIT_PERMISSIONS.map((s) => ({ permission: s.permission })), skipDuplicates: true });
  const rows = await tx.permissionSplit.findMany({ take: 100 });
  const out = Object.fromEntries(rows.map((r) => [r.permission, r.arrivedAt]));
  if (SPLIT_PERMISSIONS.every((s) => out[s.permission])) arrivedCache = out;
  return out;
}

export async function grantsOf(organizationId: string, tx: Tx = prisma): Promise<OrgGrants> {
  const fresh = tx === prisma ? cache.get(organizationId) : undefined;
  if (fresh && Date.now() - fresh.at < TTL_MS) return fresh;
  const rows = await tx.roleGrant.findMany({ where: { organizationId }, orderBy: { createdAt: 'asc' } });
  const current = rows.filter((r) => !r.supersededAt);
  const arrived = await splitsArrived(tx);
  const out: OrgGrants = {
    map: effectiveRoleMap(Object.fromEntries(current.map((r) => [r.roleCode, withSplitPermissions(r.permissions, r.createdAt, arrived)]))),
    roleVersions: rows.reduce<Record<string, number>>((v, r) => ({ ...v, [r.roleCode]: (v[r.roleCode] ?? 0) + 1 }), {}),
    current: new Map(current.map((r) => [r.roleCode, r])),
    at: Date.now(),
  };
  if (tx === prisma) cache.set(organizationId, out);
  return out;
}

/** The grant counts of these roles — what a token is stamped with, so a later grant to one of them dates it. */
export function versionsFor(grants: OrgGrants, roles: readonly string[]): Record<string, number> {
  return Object.fromEntries(roles.filter((r) => grants.roleVersions[r]).map((r) => [r, grants.roleVersions[r]!]));
}

/** Whether a role of this token's was granted anew since the token was issued. */
export function staleFor(grants: OrgGrants, roles: readonly string[], stamped: Record<string, number> | undefined): boolean {
  return roles.some((r) => (grants.roleVersions[r] ?? 0) > (stamped?.[r] ?? 0));
}

export const forgetGrants = (organizationId?: string) => (organizationId ? cache.delete(organizationId) : cache.clear());

/** A person's permissions from their roles, as their organisation has them. */
export async function permissionsFor(organizationId: string, roles: readonly string[]): Promise<Permission[]> {
  return permissionsForRoles(roles as RoleCode[], (await grantsOf(organizationId)).map);
}

/** The grants in force in every organisation — the part of the permissions rule set organisations write. */
export async function grantSnapshot(tx: Tx = prisma): Promise<Record<string, Record<string, string[]>>> {
  const rows = await tx.roleGrant.findMany({ where: { supersededAt: null }, select: { organizationId: true, roleCode: true, permissions: true } });
  const out: Record<string, Record<string, string[]>> = {};
  for (const r of rows) (out[r.organizationId] ??= {})[r.roleCode] = [...r.permissions].sort();
  return out;
}

/**
 * Whether this person may give oversight of conversations (audit F-5): the system administrator, in
 * their own right — a role delegated to them does not count.
 */
export const mayGrantOversight = (actor: { roles: readonly string[]; delegatedRoles?: Record<string, string> }) =>
  actor.roles.includes(OVERSIGHT_GRANTOR_ROLE) && !actor.delegatedRoles?.[OVERSIGHT_GRANTOR_ROLE];

/**
 * The system administrator in their own right — above every other role (owner's report, 2026-10-23):
 * every approval is theirs to give, every person's queue theirs to see. Never through a delegation,
 * and never while working in someone else's account (that token is the other person's).
 */
export const isSystemAdmin = mayGrantOversight;

/** What a full-access role holds when given back everything. */
const effectiveRoleMapAfterWhole = (role: RoleCode): readonly Permission[] => effectiveRoleMap({ [role]: [FULL_ACCESS_GRANT] })[role] ?? [];

export const oversightRefused = () =>
  new AppError(403, 'OVERSIGHT_GRANTOR_ONLY', 'دسترسی بازبینی گفت‌وگوها را فقط مدیر سیستم می‌دهد.');

/**
 * Grant a role exactly these permissions in an organisation. A full-access role is granted by the system
 * administrator alone (ADR-164): narrowed to a list, or given back everything with `['*']`; the system
 * administrator's own role is never granted. Returns what changed against what the role held a moment ago.
 * Adding an oversight permission is the system administrator's alone; taking it away is anyone's who
 * manages roles.
 */
export async function setRoleGrant(tx: Tx, input: {
  organizationId: string; roleCode: string; permissions: readonly string[]; note?: string | null; actorId: string;
  mayGrantOversight: boolean;
}) {
  const fullRole = FULL_ACCESS_ROLES.includes(input.roleCode as RoleCode);
  if (FIXED_ROLES.includes(input.roleCode as RoleCode)) {
    throw badRequest('FIXED_ROLE', 'نقش مدیر سیستم به همهٔ سامانه دسترسی دارد و دسترسی‌اش کم یا زیاد نمی‌شود.');
  }
  // ADR-164: a full-access role is narrowed, or given back everything, by the system administrator alone.
  if (fullRole && !input.mayGrantOversight) {
    throw new AppError(403, 'SYSTEM_ADMIN_ONLY', 'دسترسی نقش‌هایی که دسترسی کامل دارند را فقط مدیر سیستم تغییر می‌دهد.');
  }
  const whole = fullRole && input.permissions.includes(FULL_ACCESS_GRANT);
  const unknown = input.permissions.filter((p) => !(p in PERMISSIONS) && !(fullRole && p === FULL_ACCESS_GRANT));
  if (unknown.length) throw badRequest('UNKNOWN_PERMISSION', `دسترسی ناشناخته: ${unknown.join('، ')}`);
  const permissions = whole ? [FULL_ACCESS_GRANT] : [...new Set(input.permissions)].sort();
  const before = new Set<string>((await grantsOf(input.organizationId, tx)).map[input.roleCode as RoleCode] ?? []);
  await tx.roleGrant.updateMany({ where: { organizationId: input.organizationId, roleCode: input.roleCode, supersededAt: null }, data: { supersededAt: new Date() } });
  const row = await tx.roleGrant.create({
    data: { organizationId: input.organizationId, roleCode: input.roleCode, permissions, note: input.note ?? null, grantedById: input.actorId },
  });
  const now: string[] = whole ? [...effectiveRoleMapAfterWhole(input.roleCode as RoleCode)] : permissions;
  const added = now.filter((p) => !before.has(p)).sort();
  if (!input.mayGrantOversight && added.some((p) => OVERSIGHT_PERMISSIONS.includes(p as Permission))) throw oversightRefused();
  return { row, added, removed: [...before].filter((p) => !now.includes(p)).sort() };
}
