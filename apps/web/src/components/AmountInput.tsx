import type { InputHTMLAttributes } from 'react';
import { localDigits, toLatinDigits } from '../lib/format';
import { isFrench } from '../i18n';
import { Input, cx } from './ui';

/**
 * Every field that takes a sum of money (the owner, 2026-11-21: «برای اعداد مبلغ‌دار , بگذار»). It
 * shows the thousands parted by «,» as the person types (۱۲,۵۰۰,۰۰۰), takes Persian or Latin digits and
 * a pasted «٬» or «,», and hands back the plain decimal string the API takes: never a float, never
 * the commas. Two decimal places at most, for currencies that have them.
 */
export const groupThousands = (raw: string): string => {
  const minus = raw.startsWith('-') ? '-' : '';
  const [int = '', frac] = raw.replace(/^-/, '').split('.');
  const grouped = minus + int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac === undefined ? grouped : `${grouped}.${frac}`;
};

/** What a typed amount means: digits and one decimal point (and a leading minus, where allowed), nothing else. */
export const amountValue = (typed: string, allowNegative = false): string => {
  // In French the comma is the decimal point; several of them can only be thousands, pasted from elsewhere.
  const decimal = isFrench() && (typed.match(/,/g) ?? []).length === 1 ? typed.replace(',', '.') : typed;
  const latin = toLatinDigits(decimal).replace(/٫/g, '.').replace(/[−–]/g, '-');
  const minus = allowNegative && latin.trim().startsWith('-') ? '-' : '';
  return minus + latin.replace(/[^\d.]/g, '').replace(/^(\d*\.?\d{0,2}).*$/, '$1');
};

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: string | number | null | undefined;
  onChange: (value: string) => void;
  invalid?: boolean;
  /** A change that may lower a figure (a cost impact): a leading minus is kept. */
  allowNegative?: boolean;
};

export function AmountInput({ value, onChange, invalid, allowNegative, className, placeholder, ...rest }: Props) {
  const raw = value === null || value === undefined ? '' : String(value);
  return (
    <Input
      {...rest}
      inputMode="decimal"
      dir="ltr"
      autoComplete="off"
      className={cx('nums text-end', invalid && 'ring-rose-400', className)}
      placeholder={placeholder ?? localDigits('0')}
      value={raw ? localDigits(groupThousands(raw)) : ''}
      onChange={(e) => onChange(amountValue(e.target.value, allowNegative))}
    />
  );
}
