import { prisma } from '../db.js';

/**
 * ADR-144 (master brief Phase 16) — a project's progress from its own tasks, never typed in: the share of its
 * tasks that are finished (approved or closed). A cancelled task is not work to be done, so it counts on
 * neither side. The project page and the projects list read the same rule.
 */
export const TASK_DONE_STATES = ['APPROVED', 'CLOSED'] as const;
export const TASK_DROPPED_STATES = ['CANCELLED'] as const;

export interface Progress { done: number; total: number; percent: number | null }

export function progressFrom(states: readonly string[]): Progress {
  const live = states.filter((s) => !(TASK_DROPPED_STATES as readonly string[]).includes(s));
  const done = live.filter((s) => (TASK_DONE_STATES as readonly string[]).includes(s)).length;
  return { done, total: live.length, percent: live.length ? Math.round((done / live.length) * 100) : null };
}

/** The progress of these projects of one organisation, in one grouped query. */
export async function progressOf(organizationId: string, projectIds: string[]): Promise<Map<string, Progress>> {
  const out = new Map<string, Progress>();
  if (!projectIds.length) return out;
  const rows = await prisma.task.groupBy({
    by: ['projectId', 'state'], where: { organizationId, projectId: { in: projectIds } }, _count: { _all: true },
  });
  const states = new Map<string, string[]>();
  for (const r of rows) {
    const list = states.get(r.projectId) ?? [];
    for (let i = 0; i < r._count._all; i++) list.push(r.state);
    states.set(r.projectId, list);
  }
  for (const id of projectIds) out.set(id, progressFrom(states.get(id) ?? []));
  return out;
}
