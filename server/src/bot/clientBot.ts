import { CLAIM, REFUSAL, fmtDate, money, phoneKey, statusIndex, type Status } from '@vudo/shared';
import type { Db } from '../db.js';
import { DESIGNER } from '../clients.js';
import { compute, fetchOrders, type OrderAgg } from '../orders/repo.js';
import { getSettings } from '../settings.js';
import type { ReplyMarkup, Send, TgUpdate } from './telegram.js';

/**
 * Telegram-бот для клієнтів. Клієнт ділиться номером кнопкою (Telegram підтверджує, що номер — його),
 * бот знаходить клієнта в ERP за телефоном і показує його замовлення: статус, дати, оплати.
 */

export const BTN_ORDERS = '📋 Мої замовлення';
export const BTN_MANAGER = '📞 Менеджер';
const BTN_SHARE = '📱 Поділитися номером';

const MENU: ReplyMarkup = { keyboard: [[{ text: BTN_ORDERS }, { text: BTN_MANAGER }]], resize_keyboard: true, is_persistent: true };
const ASK_PHONE: ReplyMarkup = { keyboard: [[{ text: BTN_SHARE, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };

/** Статус зрозумілими для клієнта словами. */
const CLIENT_STATUS: Record<string, string> = {
  Звернення: 'Заявку отримано',
  Прорахунок: 'Готуємо прорахунок',
  'Очікує рішення по прорахунку': 'Прорахунок готовий — чекаємо вашого рішення',
  Замір: 'Замір',
  Проєктування: 'Готуємо проєкт',
  'Очікує рішення по проєкту': 'Проєкт готовий — чекаємо вашого рішення',
  'Проєкт погоджено': 'Проєкт погоджено, готуємо договір',
  'Договір / аванс отримано': 'Договір укладено, замовлення в роботі',
  Комплектування: 'Замовляємо й комплектуємо матеріали',
  Збирання: 'Виготовляємо меблі',
  Монтаж: 'Монтаж',
  Закрито: 'Виконано ✅',
  [CLAIM]: 'Гарантійне звернення — працюємо над ним',
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Ціну показуємо, коли прорахунок уже готовий (після статусу «Прорахунок»). */
const priceKnown = (s: Status) => s === CLAIM || statusIndex(s) > statusIndex('Прорахунок');
const contractDone = (o: OrderAgg) => o.contractDate != null || o.status === CLAIM || statusIndex(o.status) >= statusIndex('Договір / аванс отримано');

async function linkedClient(db: Db, chatId: number): Promise<{ clientId: number | null; phone: string } | null> {
  const r = await db.query<{ clientId: number | null; phone: string }>('SELECT client_id AS "clientId", phone FROM tg_chats WHERE chat_id = $1', [chatId]);
  return r.rows[0] ?? null;
}

async function clientOrders(db: Db, clientId: number): Promise<OrderAgg[]> {
  return fetchOrders(db, `o.client_id = $1 AND NOT o.archived AND o.status <> '${REFUSAL}'`, [clientId]);
}

export function orderText(o: OrderAgg, price: number, paid: number, debt: number): string {
  const lines = [`<b>Замовлення №${esc(o.num)}</b>`];
  const items = o.items.map((i) => i.name).filter(Boolean);
  if (items.length) lines.push(esc(items.join(', ')));
  if (o.address) lines.push(`📍 ${esc(o.address)}`);
  lines.push(`Статус: <b>${esc(CLIENT_STATUS[o.status] ?? o.status)}</b>`);
  if (o.status !== 'Закрито') {
    if (o.measureDate) lines.push(`📏 Замір: ${fmtDate(o.measureDate)}`);
    if (o.installDate) lines.push(`🛠 Монтаж: ${fmtDate(o.installDate)}`);
  }
  if (priceKnown(o.status) && price > 0) {
    lines.push(`💰 ${contractDone(o) ? 'Вартість' : 'Попередня вартість'}: ${money(price)}`);
    if (paid > 0) lines.push(`Оплачено: ${money(paid)}${debt > 0 ? ` · залишок ${money(debt)}` : ''}`);
  }
  return lines.join('\n');
}

async function sendOrders(db: Db, send: Send, chatId: number, clientId: number) {
  const orders = await clientOrders(db, clientId);
  if (!orders.length) {
    await send(chatId, 'Зараз активних замовлень за вашим номером немає. Якщо це помилка — напишіть або зателефонуйте нам.', MENU);
    return;
  }
  const s = await getSettings(db);
  // спершу в роботі, потім виконані
  orders.sort((a, b) => Number(a.status === 'Закрито') - Number(b.status === 'Закрито'));
  const texts = orders.slice(0, 10).map((o) => {
    const c = compute(o, s).calc;
    return orderText(o, c.price, c.paid, c.debt);
  });
  await send(chatId, texts.join('\n\n'), MENU);
}

async function sendManager(db: Db, send: Send, chatId: number, clientId: number) {
  const r = await db.query<{ name: string; phone: string | null }>(
    `SELECT u.name, u.phone FROM orders o JOIN users u ON u.id = o.manager_id
      WHERE o.client_id = $1 AND NOT o.archived ORDER BY (o.status = 'Закрито'), o.id DESC LIMIT 1`,
    [clientId],
  );
  const m = r.rows[0];
  if (!m) return send(chatId, 'Менеджера ще не призначено.', MENU);
  const first = m.name.split(/\s+/)[0] ?? m.name;
  await send(chatId, `Ваш менеджер: <b>${esc(first)}</b>${m.phone ? `\n📞 ${esc(m.phone)}` : ''}`, MENU);
}

export async function handleUpdate(db: Db, u: TgUpdate, send: Send): Promise<void> {
  const msg = u.message;
  if (!msg || msg.chat.type !== 'private' || !msg.from) return;
  const chatId = msg.chat.id;

  if (msg.contact) {
    // лише власний номер: контакт, надісланий кнопкою, має user_id того, хто пише
    if (msg.contact.user_id !== msg.from.id) {
      await send(chatId, 'Надішліть, будь ласка, свій номер кнопкою нижче.', ASK_PHONE);
      return;
    }
    const key = phoneKey(msg.contact.phone_number);
    const c = await db.query<{ id: number; name: string }>(
      `SELECT id, name FROM clients WHERE phone_key(phone) = $1 AND type <> $2 LIMIT 1`,
      [key, DESIGNER],
    );
    const client = key ? c.rows[0] : undefined;
    await db.query(
      `INSERT INTO tg_chats (chat_id, tg_user_id, phone, client_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (chat_id) DO UPDATE SET tg_user_id = EXCLUDED.tg_user_id, phone = EXCLUDED.phone, client_id = EXCLUDED.client_id, updated_at = now()`,
      [chatId, msg.from.id, msg.contact.phone_number, client?.id ?? null],
    );
    if (!client) {
      await send(
        chatId,
        'Не знайшли замовлень за цим номером. Можливо, замовлення оформлене на інший номер — зверніться до вашого менеджера.',
        ASK_PHONE,
      );
      return;
    }
    await send(chatId, 'Дякуємо! Номер підтверджено. Ось ваші замовлення:', MENU);
    await sendOrders(db, send, chatId, client.id);
    return;
  }

  const text = (msg.text ?? '').trim();
  const link = await linkedClient(db, chatId);
  if (!link?.clientId || text === '/start') {
    if (link?.clientId && text === '/start') {
      await sendOrders(db, send, chatId, link.clientId);
      return;
    }
    await send(
      chatId,
      'Вітаємо! Це бот VUDO — тут можна дізнатися статус вашого замовлення.\nНатисніть кнопку нижче, щоб поділитися номером телефону, на який оформлене замовлення.',
      ASK_PHONE,
    );
    return;
  }
  if (text === BTN_MANAGER || text === '/manager') return sendManager(db, send, chatId, link.clientId);
  await sendOrders(db, send, chatId, link.clientId);
}
