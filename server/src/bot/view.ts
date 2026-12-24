import { CLAIM, statusIndex, type Status } from '@vudo/shared';
import type { OrderAgg } from '../orders/repo.js';

/** Як замовлення бачить клієнт: етапи, «зараз», дати, оплати. Спільне для чату й Mini App. */

/* ---------- Етапи для клієнта ---------- */

export const STAGES = ['Прийнято', 'Замір', 'Проєкт', 'Виробництво', 'Монтаж', 'Завершено'] as const;

/** Етап клієнта (0…5) за статусом ERP. */
export function stageOf(s: Status | string): number {
  if (s === CLAIM || s === 'Закрито') return 5;
  const i = statusIndex(s as Status);
  if (i <= statusIndex('Очікує рішення по прорахунку')) return 0;
  if (s === 'Замір') return 1;
  if (i <= statusIndex('Проєкт погоджено')) return 2;
  if (i <= statusIndex('Збирання')) return 3;
  return 4;
}

/** «Зараз: …» — зрозумілими словами; там, де чекаємо клієнта, — прямо про це. */
const NOW: Record<string, string> = {
  Звернення: 'Заявку прийнято',
  Прорахунок: 'Готуємо прорахунок',
  'Очікує рішення по прорахунку': 'Прорахунок готовий — чекаємо вашого рішення',
  Замір: 'Замір',
  Проєктування: 'Проєкт',
  'Очікує рішення по проєкту': 'Проєкт готовий — чекаємо вашого рішення',
  'Проєкт погоджено': 'Проєкт погоджено',
  Монтаж: 'Монтаж',
  Закрито: 'Завершено',
  [CLAIM]: 'Гарантійне обслуговування',
};
export const nowText = (s: string): string => NOW[s] ?? STAGES[stageOf(s)] ?? s;
export const WAITING = ['Очікує рішення по прорахунку', 'Очікує рішення по проєкту'];

const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
/** 2027-01-20 → «20 січня 2027» */
export const longDate = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

/** Назва замовлення для клієнта: вироби («Кухня», «Кухня, Шафа +1»). */
export function titleOf(o: OrderAgg): string {
  const names = o.items.map((i) => i.name.trim()).filter(Boolean);
  if (!names.length) return '';
  const t = names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : '');
  return t.length > 40 ? `${t.slice(0, 39)}…` : t;
}

/** Що відбувається на кожному етапі — підпис у Mini App. */
export const STAGE_HINT = [
  'Заявку отримано, готуємо прорахунок',
  'Майстер приїде й зробить точні заміри',
  'Готуємо проєкт і креслення',
  'Комплектуємо матеріали й виготовляємо меблі',
  'Доставка й встановлення на об’єкті',
  'Меблі встановлено',
] as const;

export interface ClientOrderView {
  id: number;
  num: string;
  title: string;
  items: string[];
  address: string | null;
  status: string;
  now: string;
  stage: number;
  done: boolean;
  claim: boolean;
  waiting: boolean;
  measureDate: string | null;
  installDate: string | null;
  closedDate: string | null;
  money: { price: number; paid: number; debt: number; final: boolean } | null;
}

export function orderView(o: OrderAgg, c: { price: number; paid: number; debt: number }): ClientOrderView {
  const priceKnown = o.status === CLAIM || statusIndex(o.status as Status) > statusIndex('Прорахунок');
  return {
    id: o.id,
    num: o.num,
    title: titleOf(o),
    items: o.items.map((i) => i.name.trim()).filter(Boolean),
    address: o.address,
    status: o.status,
    now: nowText(o.status),
    stage: stageOf(o.status),
    done: o.status === 'Закрито',
    claim: o.status === CLAIM,
    waiting: WAITING.includes(o.status),
    measureDate: o.measureDate,
    installDate: o.installDate,
    closedDate: o.closedDate,
    money:
      priceKnown && c.price > 0
        ? { price: c.price, paid: c.paid, debt: Math.max(0, c.debt), final: o.contractDate != null || statusIndex(o.status as Status) >= statusIndex('Договір / аванс отримано') }
        : null,
  };
}
