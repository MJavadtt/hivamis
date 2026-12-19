import { say, type Locale } from '../lib/i18n.js';
import type { ChatMessage } from './ollama.js';

/**
 * Writing with the assistant (audit F-2): a draft from an instruction, or a rewrite of what the
 * person has written, in Persian, English or French. The model is given only what the person gives it — no
 * tools, no records — so it writes; it does not look anything up, and cannot show what it may not.
 */
export const WRITE_KINDS = ['brief', 'proposal', 'email', 'minutes', 'other'] as const;
export type WriteKind = (typeof WRITE_KINDS)[number];

const WHAT: Record<WriteKind, Record<Locale, string>> = {
  brief: { fa: 'بریف کاری برای یک پروژهٔ تبلیغاتی: هدف، مخاطب، پیام اصلی، تحویل‌دادنی‌ها، محدودیت‌ها و مهلت', en: 'a creative brief for an advertising project: objective, audience, key message, deliverables, constraints and deadline', fr: 'un brief créatif pour un projet publicitaire : objectif, cible, message clé, livrables, contraintes et échéance' },
  proposal: { fa: 'متن پروپوزال برای مشتری: درک نیاز، راه‌حل، دامنهٔ کار، زمان‌بندی، و آنچه در دامنه نیست', en: 'proposal text for a client: understanding of the need, approach, scope, timeline, and what is out of scope', fr: 'le texte d’une proposition commerciale : compréhension du besoin, solution, périmètre, calendrier et ce qui est hors périmètre' },
  email: { fa: 'ایمیل کاری کوتاه، مؤدب و روشن', en: 'a short, courteous, clear business email', fr: 'un e-mail professionnel court, courtois et clair' },
  minutes: { fa: 'صورت‌جلسه: دستور جلسه، تصمیم‌ها، و اقدام‌ها با مسئول و مهلت', en: 'meeting minutes: agenda, decisions, and actions with owner and due date', fr: 'un compte rendu de réunion : ordre du jour, décisions et actions avec responsable et échéance' },
  other: { fa: 'متن کاری', en: 'business text', fr: 'un texte professionnel' },
};

export function writeMessages(input: { kind: WriteKind; instruction: string; text?: string | null; locale: Locale }): ChatMessage[] {
  const what = WHAT[input.kind][input.locale];
  const system = say(input.locale,
    `تو نویسندهٔ یک آژانس تبلیغاتی هستی و ${what} می‌نویسی. فارسی معیار و روان بنویس، بی‌مقدمه و بی‌توضیح دربارهٔ خودت؛ فقط متن نهایی را بده. چیزی را که داده نشده — نام، عدد، تاریخ — از خودت نساز؛ جای خالی را با [ ] نشان بده.`,
    `You write for an advertising agency: ${what}. Write plain, natural English. Give only the finished text, with no preamble or notes about yourself. Do not invent names, figures or dates that were not given; mark gaps with [ ].`,
    `Tu rédiges pour une agence de publicité : ${what}. Écris un français professionnel, simple et naturel. Donne uniquement le texte final, sans préambule ni remarque sur toi-même. N’invente aucun nom, chiffre ou date qui ne t’a pas été donné ; signale les blancs par [ ].`);
  const user = input.text
    ? say(input.locale,
      `این متن را بازنویسی کن. خواسته: ${input.instruction}\n\n«««\n${input.text}\n»»»`,
      `Rewrite this text. What is wanted: ${input.instruction}\n\n"""\n${input.text}\n"""`,
      `Réécris ce texte. Ce qui est demandé : ${input.instruction}\n\n« « «\n${input.text}\n» » »`)
    : input.instruction;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}
