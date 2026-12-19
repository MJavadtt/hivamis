import { AsyncLocalStorage } from 'node:async_hooks';
import type { Locale } from './i18n.js';

/**
 * The language a document or a workbook is being written in (ADR-154). The formatters of numbers, amounts
 * and dates read it, so one template serves every language; outside a document it is Persian, as everything
 * stored is.
 */
const store = new AsyncLocalStorage<Locale>();
export const withLocale = <T>(locale: Locale, run: () => Promise<T>): Promise<T> => store.run(locale, run);
export const documentLocale = (): Locale => store.getStore() ?? 'fa';
