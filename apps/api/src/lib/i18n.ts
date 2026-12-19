import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createTranslatorFor, isLocale, LOCALES, type Catalogue, type Locale, type Translator } from '@hiva/contracts';

/**
 * The API's words in the language the request asks for (Hivamis task 7, ADR-056).
 *
 * Every message is written in Persian at the place it is raised — a guard, a validator, a route —
 * and stays that way in logs, the audit trail and anything stored. Only what goes back over the wire
 * as an error is read into English or French, when the request's Accept-Language puts it first: the
 * catalogue in @hiva/contracts recovers the template a message was composed from and translates the
 * values inside it. A message no catalogue knows goes out as it was written.
 */

export type { Locale };

const translators = new Map<Locale, Translator>();
function translatorFor(locale: Locale): Translator {
  let t = translators.get(locale);
  if (!t) {
    const require = createRequire(import.meta.url);
    const read = (name: string) => JSON.parse(readFileSync(require.resolve(`@hiva/contracts/i18n/${name}.json`), 'utf8')) as Catalogue;
    // What French does not know yet is read in English rather than left in Persian, which its reader cannot read.
    t = locale === 'en' ? createTranslatorFor('en', read('en')) : createTranslatorFor(locale, read(locale), read('en'));
    translators.set(locale, t);
  }
  return t;
}

/** The first of the system's languages the header prefers; Persian when it names none. */
export function requestLocale(header: string | string[] | undefined): Locale {
  const raw = Array.isArray(header) ? header.join(',') : header ?? '';
  const ranked = raw
    .split(',')
    .map((part, i) => {
      const [tag = '', ...params] = part.trim().toLowerCase().split(';');
      const q = Number(params.find((p) => p.trim().startsWith('q='))?.split('=')[1] ?? 1);
      return { tag, q: Number.isFinite(q) ? q : 0, i };
    })
    .filter((x) => x.tag && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { tag } of ranked) {
    const known = LOCALES.find((l) => tag === l || tag.startsWith(`${l}-`));
    if (known) return known;
  }
  return 'fa';
}

export function translate(text: string, locale: Locale): string {
  return locale === 'fa' ? text : translatorFor(locale).translate(text);
}

/** What is sent away from the app — a mail, a phone, a messenger — in the language its reader keeps on their account. */
export const localeOf = (stored: string | null | undefined): Locale => (isLocale(stored) ? stored : 'fa');
export const inLanguage = (text: string, stored: string | null | undefined): string => translate(text, localeOf(stored));

/** Keys in an error's details whose values are words for a person, not data. */
const WORDS = /^(message|messageFa|labelFa|titleFa|hintFa|reasonFa|verdictFa|rule)$/;

/** An error body's message, and the messages inside its details, in the request's language. */
export function localizeError<T extends { message: string; details?: unknown }>(error: T, locale: Locale): T {
  if (locale === 'fa') return error;
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 6 || v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [
      k, typeof x === 'string' && WORDS.test(k) ? translate(x, locale) : walk(x, depth + 1),
    ]));
  };
  return { ...error, message: translate(error.message, locale), details: walk(error.details, 0) };
}

/** One of three ready-made sentences, for text written where no catalogue reaches (the assistant's own words). */
export const say = (locale: Locale, fa: string, en: string, fr: string): string => (locale === 'fa' ? fa : locale === 'fr' ? fr : en);
