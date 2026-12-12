/** P&L (ТЗ 10.2, формули 17–20 розділу 14). */
import type { PnlLine } from './finance.js';

/** Знак плану: витрати вводяться без мінуса (out), доходи — плюс (in), «Кредити» і «Позика» — зі знаком (mix). */
export const LINE_KIND: Record<PnlLine, 'in' | 'out' | 'mix' | 'none'> = {
  income: 'in',
  orderCost: 'out',
  admin: 'out',
  payroll: 'out',
  other: 'out',
  marketing: 'out',
  tax: 'out',
  logistics: 'out',
  collab: 'out',
  claim: 'out',
  credit: 'mix',
  working: 'out',
  invPlus: 'in',
  invMinus: 'out',
  dividends: 'out',
  loan: 'mix',
  none: 'none',
};

/**
 * «Майбутні витрати закриті» — ручне поле місяця (не рядок статейника): частина витрат на замовлення з обліку,
 * якою закрито майбутні витрати. Факт «Витрат на замовлення» показується без неї; виручка не змінюється.
 */
export const FUTURE_CLOSED = 'futureClosed';
export const FUTURE_CLOSED_LABEL = 'Майбутні витрати закриті';

/** Факт витрат на замовлення без закритих майбутніх витрат (сума зі знаком). */
export const orderCostShown = (fact: number | undefined, closed: number | undefined) =>
  Math.round(((fact ?? 0) + (closed ?? 0)) * 100) / 100;

/** Операційні рядки, що входять у «Результат операційної діяльності». */
export const OPEX_LINES: PnlLine[] = ['admin', 'payroll', 'other', 'marketing', 'tax', 'logistics', 'collab', 'claim', 'credit', 'working'];
export const INVEST_LINES: PnlLine[] = ['invPlus', 'invMinus', 'dividends', 'loan'];
/** Постійні статті для підказки «за фактом 3 міс.» (ТЗ 14, п. 13). */
export const FIXED_LINES: PnlLine[] = ['admin', 'payroll', 'other', 'marketing', 'tax'];

/** Введене значення плану → сума зі знаком. */
export function planSigned(line: PnlLine, raw: number): number {
  const k = LINE_KIND[line];
  return k === 'out' ? -Math.abs(raw) : k === 'in' ? Math.abs(raw) : raw;
}

export type LineSums = Partial<Record<PnlLine, number>>;

/** Своя стаття P&L, додана вручну: ключ рядка — 'u<id>'. */
export interface CustomLine {
  id: number;
  key: string;
  name: string;
  /** opex — операційна (входить у «Результат»), invest — інвестиційна */
  section: 'opex' | 'invest';
  /** out — витрата (з мінусом), in — надходження (з плюсом) */
  kind: 'out' | 'in';
}
export const customKey = (id: number) => `u${id}`;
export const isCustomKey = (k: string) => /^u\d+$/.test(k);

/** Знак суми своєї статті: витрата — з мінусом, надходження — з плюсом. */
export const customSigned = (kind: 'out' | 'in', raw: number) => (kind === 'out' ? -Math.abs(raw) : Math.abs(raw));

/**
 * (18) Виручка = Дохід + Витрати на замовлення; Маржа % = Виручка / Дохід. (19) Результат і операційна маржа.
 * extraOpex — ключі своїх статей операційної діяльності (теж входять у результат).
 */
export function pnlDerived(s: LineSums, extraOpex: readonly string[] = []) {
  const all = s as Partial<Record<string, number>>;
  const g = (k: string) => all[k] ?? 0;
  const revenue = g('income') + g('orderCost');
  const result = revenue + [...OPEX_LINES, ...extraOpex].reduce((t, k) => t + g(k), 0);
  return {
    revenue,
    margin: g('income') ? (revenue / g('income')) * 100 : null,
    result,
    opMargin: g('income') ? (result / g('income')) * 100 : null,
  };
}

/* ---------- 10.7 Постійні витрати, формула 13 ---------- */

export const FIXED_PERIODS = [
  ['month', 'щомісяця', 1],
  ['week', 'щотижня', 52 / 12],
  ['quarter', 'раз на квартал', 1 / 3],
  ['year', 'раз на рік', 1 / 12],
] as const;
export type FixedPeriod = (typeof FIXED_PERIODS)[number][0];

/** Сума на місяць: щомісячні × 1, щотижневі × 52/12, квартальні / 3, річні / 12. */
export function perMonth(amount: number, period: string): number {
  const k = FIXED_PERIODS.find((p) => p[0] === period)?.[2] ?? 1;
  return (Number(amount) || 0) * k;
}

/**
 * (13) Частка постійних витрат на замовлення (авто) = Σ постійних на місяць / база × 100, один знак після коми.
 * База — план доходу поточного місяця; немає плану — середній фактичний дохід останніх 3 місяців з доходом.
 */
export function autoOpexPct(fixedPerMonth: number, base: number | null): number | null {
  if (!base || base <= 0) return null;
  return Math.round((fixedPerMonth / base) * 1000) / 10;
}
