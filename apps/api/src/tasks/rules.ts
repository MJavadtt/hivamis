import { TASK_NOTICE_RULES, type TaskNoticeRuleDef } from '@hiva/contracts';
import { prisma } from '../db.js';

/** ADR-153: the notice rules in force — the administrator's, over the defaults. */
export type TaskNoticeRuleInForce = TaskNoticeRuleDef & { changed: boolean };

export async function noticeRules(organizationId: string): Promise<TaskNoticeRuleInForce[]> {
  const saved = new Map((await prisma.taskNoticeRule.findMany({ where: { organizationId }, take: 100 })).map((r) => [r.code, r]));
  return TASK_NOTICE_RULES.map((d) => {
    const r = saved.get(d.code);
    if (!r) return { ...d, changed: false };
    return {
      ...d, changed: true, enabled: r.enabled, afterHours: Number(r.afterHours), repeatHours: Number(r.repeatHours), maxTimes: r.maxTimes,
      escalateAfterHours: r.escalateAfterHours === null ? null : Number(r.escalateAfterHours), escalateTo: r.escalateTo as TaskNoticeRuleDef['escalateTo'],
    };
  });
}

export const ruleOn = async (organizationId: string, code: string): Promise<boolean> =>
  (await prisma.taskNoticeRule.findUnique({ where: { organizationId_code: { organizationId, code } }, select: { enabled: true } }))?.enabled
  ?? TASK_NOTICE_RULES.find((r) => r.code === code)?.enabled ?? false;
