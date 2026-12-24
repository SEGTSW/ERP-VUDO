import type { Data } from './App';

/** Вигадані дані для перегляду дизайну в розробці: /tg.html?demo (лише npm run dev). */
export const DEMO: Data = {
  linked: true,
  stages: ['Прийнято', 'Замір', 'Проєкт', 'Виробництво', 'Монтаж', 'Завершено'],
  hints: [
    'Заявку отримано, готуємо прорахунок',
    'Майстер приїде й зробить точні заміри',
    'Готуємо проєкт і креслення',
    'Комплектуємо матеріали й виготовляємо меблі',
    'Доставка й встановлення на об’єкті',
    'Меблі встановлено',
  ],
  orders: [
    {
      id: 1, num: '1001', title: 'Кухня, Шафа-купе', items: ['Кухня', 'Шафа-купе'], address: 'вул. Прикладна, 1, кв. 2',
      status: 'Збирання', now: 'Виробництво', stage: 3, done: false, claim: false, waiting: false,
      measureDate: '2026-12-02', installDate: '2027-01-20', closedDate: null,
      money: { price: 148500, paid: 90000, debt: 58500, final: true },
    },
    {
      id: 2, num: '1002', title: 'Гардеробна', items: ['Гардеробна'], address: null,
      status: 'Очікує рішення по прорахунку', now: 'Прорахунок готовий — чекаємо вашого рішення', stage: 0, done: false, claim: false, waiting: true,
      measureDate: '2027-01-08', installDate: null, closedDate: null,
      money: { price: 62000, paid: 0, debt: 62000, final: false },
    },
    {
      id: 3, num: '987', title: 'Передпокій', items: ['Передпокій'], address: null,
      status: 'Закрито', now: 'Завершено', stage: 5, done: true, claim: false, waiting: false,
      measureDate: null, installDate: null, closedDate: '2026-10-14',
      money: { price: 41000, paid: 41000, debt: 0, final: true },
    },
  ],
  manager: { name: 'Ірина', phone: '+380 50 000 00 00' },
};
