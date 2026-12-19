import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import { frenchDigits } from '@hiva/contracts';
import { allKeys } from '../scripts/i18n-keys.mts';
import en from '../src/i18n/en.json';
import fr from '../src/i18n/fr.json';
import sharedEn from '@hiva/contracts/i18n/en.json';
import sharedFr from '@hiva/contracts/i18n/fr.json';
import { loc, pair, setLocaleForTests, tr, trx } from '../src/i18n';
import { formatCurrency, formatDate, formatDateTime, formatNumber, formatPercent, localDigits } from '../src/lib/format';

/** ADR-154: the French interface. Every string has its French, whole, and is written as France writes it. */
type Cat = Record<string, string>;
const NB = '\u00a0', NNB = '\u202f';
const spaced = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
const names = (s: string) => [...new Set([...s.matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort().join(',');
const all = [...Object.entries(fr as Cat), ...Object.entries(sharedFr as Cat)];

describe('the French catalogue', () => {
  it('has French for every string the app passes to tr()', () => {
    const missing = [...allKeys()].filter(([k]) => (fr as Cat)[k] === undefined && (sharedFr as Cat)[k] === undefined).map(([k, files]) => `${files[0]}: ${k}`);
    expect(missing).toEqual([]);
  });

  it('has French wherever there is English', () => {
    const known = (k: string) => (fr as Cat)[k] !== undefined || (sharedFr as Cat)[k] !== undefined;
    expect([...Object.keys(en), ...Object.keys(sharedEn)].filter((k) => !known(k))).toEqual([]);
  });

  it('keeps every value of the sentence, and adds none', () => {
    expect(all.filter(([fa, v]) => names(fa) !== names(v))).toEqual([]);
  });

  it('is not the English left in place', () => {
    const english: Cat = { ...(sharedEn as Cat), ...(en as Cat) };
    // Sentences of five words or more are never the same in both languages.
    expect(all.filter(([k, v]) => v === english[k] && !k.startsWith('زبان رابط') && v.split(/[\s·]+/).length >= 5)).toEqual([]);
  });

  it('is typeset as French: a no-break space before ; : ? ! %, and inside « »', () => {
    expect(all.filter(([, v]) => / [;:?!»%](\s|$)/.test(v) || /« /.test(v) || /\w'\w/.test(v))).toEqual([]);
  });

  it('closes every plural choice it opens', () => {
    expect(all.filter(([, v]) => /\{\d+\|/.test(v.replace(/\{\d+\|[^|{}]*\|[^|{}]*\}/g, '')))).toEqual([]);
  });
});

describe('in French', () => {
  beforeAll(async () => { await setLocaleForTests('fr'); });
  afterAll(async () => { await setLocaleForTests('fa'); });

  it('translates the words written here, and the values inside them', () => {
    expect(tr('سلام، {0}', 'Sara')).toBe('Bonjour, Sara');
    expect(spaced(tr('دسترسی «{0}» ثبت شد — {1} داده، {2} گرفته.', 'مدیر فروش', '۳', '۰'))).toBe('Accès de « Directeur commercial » enregistrés — 3 accordés, 0 retirés.');
  });

  it('reads back what the server composed', () => {
    expect(spaced(trx('انتقال «ارسال» از وضعیت «پیش‌نویس» مجاز نیست.'))).toMatch(/« Brouillon »/);
    expect(trx('رضا شریفی')).toBe('رضا شریفی');
  });

  it('chooses the singular or the plural by the number: none and one are singular', () => {
    expect(tr('{0} روز', 0)).toBe('0 jour');
    expect(tr('{0} روز', 1)).toBe('1 jour');
    expect(tr('{0} روز', 2)).toBe('2 jours');
  });

  it("reads a record's Persian name in French, or its English where the organisation wrote its own", () => {
    expect(loc({ nameFa: 'مدیر فروش', nameEn: 'Sales manager' }, 'name')).toBe('Directeur commercial');
    expect(loc({ nameFa: 'تیم ویژه', nameEn: 'Special team' }, 'name')).toBe('Special team');
    expect(pair({ fa: 'پیش‌نویس', en: 'Draft' })).toBe('Brouillon');
  });

  it('writes numbers, money and dates as France does', () => {
    expect(formatNumber(1234567)).toBe(`1${NNB}234${NNB}567`);
    expect(formatNumber(12500.5, 1)).toBe(`12${NNB}500,5`);
    expect(formatCurrency(4_300_000_000)).toBe(`4${NNB}300${NNB}000${NNB}000 rials`);
    expect(formatCurrency(4_300_000_000, true)).toBe('4,3 milliards de rials');
    expect(formatCurrency(1_000_000, true)).toBe('1,0 million de rials');
    expect(formatPercent(12.34)).toMatch(/^12,3[\u00a0\u202f ]%$/);
    expect(formatDate('2026-10-03T08:00:00Z')).toBe('3 oct. 2026');
    expect(formatDateTime('2026-10-03T08:00:00Z')).toMatch(/^3 oct\. 2026.* \d\d:\d\d$/);
    expect(localDigits('1.2.3')).toBe('1.2.3');
    expect(frenchDigits('۱۲٬۵۰۰٫۷۵')).toBe(`12${NNB}500,75`);
    expect(NB).toBe('\u00a0');
  });

  it('shows a state badge in French', async () => {
    const { StateBadge } = await import('../src/components/ui');
    render(<StateBadge state="DRAFT" />);
    expect(screen.getByText('Brouillon')).toBeDefined();
  });

  it('reads the guide in French, section for section with the others', async () => {
    const { HELP_SECTIONS, findSection } = await import('../src/lib/help');
    expect(HELP_SECTIONS.filter((s) => /[ء-ي]/.test(s.heading))).toEqual([]);
    expect(findSection('Sales')?.heading).toBe('Ventes');
  });
});
