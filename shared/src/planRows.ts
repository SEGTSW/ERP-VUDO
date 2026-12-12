/**
 * Планування — «Календар обʼєктів»: групування рядків по місяцях, номер обʼєкта і підсумки по місяцях.
 * Один рядок — виріб або група виробів; рядки з однаковим обʼєктом (або одним замовленням) — один обʼєкт.
 */

export interface PlanRowLite {
  id: number;
  object: string;
  measureDate: string | null;
  constructiveDate: string | null;
  kitDate: string | null;
  installDate: string | null;
  month: string | null;
  orderId: number | null;
}

export const MONTH_NAMES = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];

export const monthLabel = (ym: string) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/** Обʼєкт: привʼязане замовлення, інакше назва без різниці у великих літерах і пробілах. */
export function objectKey(r: PlanRowLite): string {
  if (r.orderId) return `o${r.orderId}`;
  const n = r.object.trim().replace(/\s+/g, ' ').toLocaleLowerCase('uk');
  return n ? `n${n}` : `r${r.id}`;
}

/** Місяць розділу: вибраний вручну, інакше за датою монтажу (або останньою відомою датою етапу). */
export function rowMonth(r: PlanRowLite): string | null {
  return r.month ?? (r.installDate ?? r.kitDate ?? r.constructiveDate ?? r.measureDate)?.slice(0, 7) ?? null;
}

export interface PlanGroup<T> {
  /** РРРР-ММ або null — «Без дат» */
  month: string | null;
  label: string;
  rows: (T & { objNum: number })[];
}

/** Розділи по місяцях (за зростанням, «Без дат» — останній); у розділі — за датою монтажу. № обʼєкта — за першою появою. */
export function planMonths<T extends PlanRowLite>(rows: T[]): PlanGroup<T>[] {
  const by = new Map<string | null, T[]>();
  for (const r of rows) {
    const m = rowMonth(r);
    by.set(m, [...(by.get(m) ?? []), r]);
  }
  const months = [...by.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
  const nums = new Map<string, number>();
  return months.map((m) => ({
    month: m,
    label: m ? monthLabel(m) : 'Без дат',
    rows: by
      .get(m)!
      .sort((a, b) => (a.installDate ?? '9999').localeCompare(b.installDate ?? '9999') || a.id - b.id)
      .map((r) => {
        const k = objectKey(r);
        if (!nums.has(k)) nums.set(k, nums.size + 1);
        return { ...r, objNum: nums.get(k)! };
      }),
  }));
}

export interface PlanMonthStat {
  month: string;
  label: string;
  newObjects: number;
  measure: number;
  constructive: number;
  kit: number;
  install: number;
}

/**
 * Скільки в кожному місяці року: нових обʼєктів (за першою датою заміру обʼєкта),
 * замірів, конструктивів, комплектувань і монтажів (по рядках). Останній рядок — «Разом за рік».
 */
export function planStats(rows: PlanRowLite[], year: number): PlanMonthStat[] {
  const firstMeasure = new Map<string, string>();
  for (const r of rows) {
    if (!r.measureDate) continue;
    const k = objectKey(r);
    const cur = firstMeasure.get(k);
    if (!cur || r.measureDate < cur) firstMeasure.set(k, r.measureDate);
  }
  const out: PlanMonthStat[] = MONTH_NAMES.map((name, i) => {
    const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
    const n = (f: (r: PlanRowLite) => string | null) => rows.filter((r) => f(r)?.startsWith(ym)).length;
    return {
      month: ym,
      label: name,
      newObjects: [...firstMeasure.values()].filter((d) => d.startsWith(ym)).length,
      measure: n((r) => r.measureDate),
      constructive: n((r) => r.constructiveDate),
      kit: n((r) => r.kitDate),
      install: n((r) => r.installDate),
    };
  });
  const sum = (k: keyof Omit<PlanMonthStat, 'month' | 'label'>) => out.reduce((s, x) => s + x[k], 0);
  out.push({ month: String(year), label: 'Разом за рік', newObjects: sum('newObjects'), measure: sum('measure'), constructive: sum('constructive'), kit: sum('kit'), install: sum('install') });
  return out;
}

/** Роки, у яких є хоч одна дата етапу (для вибору року). */
export function planYears(rows: PlanRowLite[]): number[] {
  const ys = new Set<number>();
  for (const r of rows) for (const d of [r.measureDate, r.constructiveDate, r.kitDate, r.installDate]) if (d) ys.add(Number(d.slice(0, 4)));
  return [...ys].sort();
}
