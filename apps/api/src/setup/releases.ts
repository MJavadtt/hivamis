import type { PrismaClient } from '@prisma/client';
import { CURRENT_RELEASE, RELEASES, releaseFor, type Release } from '@hiva/contracts';
import { prisma as defaultPrisma } from '../db.js';
import { APP_VERSION } from '../version.js';

/**
 * ADR-152 — that a release was deployed is a fact the running system records, not something written by
 * hand: a row is opened when the build starts and closed as SUCCEEDED once it has migrated, started and
 * answers. A build that never got that far is marked FAILED by the next one, and is never shown.
 */
export async function beginRelease(db: PrismaClient = defaultPrisma, release: Release = CURRENT_RELEASE, build = APP_VERSION): Promise<void> {
  await recordHistory(db);
  await db.releaseDeployment.updateMany({ where: { status: 'STARTED', NOT: { releaseVersion: release.version, build } }, data: { status: 'FAILED' } });
  await db.releaseDeployment.createMany({ data: [{ releaseVersion: release.version, build }], skipDuplicates: true });
  await db.releaseDeployment.updateMany({ where: { releaseVersion: release.version, build, status: 'FAILED' }, data: { status: 'STARTED', startedAt: new Date() } });
}

/** The build has started and answers: deployed, as of the first time it did. */
export async function confirmRelease(db: PrismaClient = defaultPrisma, release: Release = CURRENT_RELEASE, build = APP_VERSION): Promise<void> {
  await db.$queryRaw`SELECT 1`;
  await db.releaseDeployment.updateMany({ where: { releaseVersion: release.version, build, status: 'STARTED' }, data: { status: 'SUCCEEDED', deployedAt: new Date() } });
}

/** Releases from before this registry, dated by the server's own record of the builds it ran (system_upgrades). */
async function recordHistory(db: PrismaClient): Promise<void> {
  const known = new Map(RELEASES.flatMap((r) => (r.builds ?? []).map((b) => [b, r.version] as const)));
  if (!known.size) return;
  const ran = await db.systemUpgrade.findMany({
    where: { appVersion: { in: [...known.keys()] }, finishedAt: { not: null } }, orderBy: { startedAt: 'asc' },
    select: { appVersion: true, startedAt: true, finishedAt: true }, take: 1000,
  });
  const first = new Map<string, (typeof ran)[number]>();
  for (const r of ran) if (!first.has(r.appVersion)) first.set(r.appVersion, r);
  await db.releaseDeployment.createMany({
    data: [...first.values()].map((r) => ({ releaseVersion: known.get(r.appVersion)!, build: r.appVersion, source: 'HISTORY', status: 'SUCCEEDED', startedAt: r.startedAt, deployedAt: r.finishedAt })),
    skipDuplicates: true,
  });
}

export interface DeployedRelease extends Omit<Release, 'builds'> {
  status: 'SUCCEEDED';
  /** When it was first in service here. */
  deployedAt: Date;
  /** The last build of it put in service, and when — later than the first when it was corrected since. */
  build: string;
  updatedAt: Date;
}

/** The releases really deployed here, newest first, as this reader may see them. */
export async function deployedReleases(permissions: readonly string[], db: PrismaClient = defaultPrisma): Promise<DeployedRelease[]> {
  const rows = await db.releaseDeployment.findMany({
    where: { status: 'SUCCEEDED', deployedAt: { not: null }, releaseVersion: { in: RELEASES.map((r) => r.version) } },
    orderBy: { deployedAt: 'asc' }, take: 2000,
  });
  const of = new Map<string, typeof rows>();
  for (const r of rows) of.set(r.releaseVersion, [...(of.get(r.releaseVersion) ?? []), r]);
  return RELEASES.flatMap((release) => {
    const mine = of.get(release.version);
    if (!mine) return [];
    const { builds: _builds, ...notes } = releaseFor(release, permissions);
    const last = mine[mine.length - 1]!;
    return [{ ...notes, status: 'SUCCEEDED' as const, deployedAt: mine[0]!.deployedAt!, build: last.build, updatedAt: last.deployedAt! }];
  });
}
