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
export const BTN_OTHER = '🔄 Інший номер';
const BTN_SHARE = '📱 Поділитися номером';

const MENU: ReplyMarkup = { keyboard: [[{ text: BTN_ORDERS }, { text: BTN_MANAGER }], [{ text: BTN_OTHER }]], resize_keyboard: true, is_persistent: true };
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
    await db.query('DELETE FROM tg_pending WHERE chat_id = $1', [chatId]);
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
        'Не знайшли замовлень за цим номером. Щойно менеджер оформить замовлення на цей номер, ви отримаєте повідомлення тут. Якщо замовлення вже є, але на інший номер, зверніться до вашого менеджера.',
        ASK_PHONE,
      );
      return;
    }
    await send(chatId, 'Дякуємо! Номер підтверджено. Ось ваші замовлення:', MENU);
    await sendOrders(db, send, chatId, client.id);
    return;
  }

  const text = (msg.text ?? '').trim();
  if (text === BTN_OTHER || text === '/phone') {
    await db.query('DELETE FROM tg_chats WHERE chat_id = $1', [chatId]);
    await db.query('DELETE FROM tg_pending WHERE chat_id = $1', [chatId]);
    await send(chatId, PHONE_PROMPT, ASK_PHONE);
    return;
  }
  const link = await linkedClient(db, chatId);
  if (link?.clientId) {
    if (text === BTN_MANAGER || text === '/manager') return sendManager(db, send, chatId, link.clientId);
    return sendOrders(db, send, chatId, link.clientId);
  }

  // Номер вручну: Telegram його не підтверджує — тому ще й № замовлення.
  if (text.replace(/\D/g, '').length >= 10) {
    await db.query(
      `INSERT INTO tg_pending (chat_id, phone) VALUES ($1, $2) ON CONFLICT (chat_id) DO UPDATE SET phone = EXCLUDED.phone, created_at = now()`,
      [chatId, text],
    );
    await send(chatId, 'Тепер введіть № замовлення — він є в договорі або в повідомленнях від менеджера.', ASK_PHONE);
    return;
  }
  const pending = (
    await db.query<{ phone: string }>(`SELECT phone FROM tg_pending WHERE chat_id = $1 AND created_at > now() - interval '1 hour'`, [chatId])
  ).rows[0];
  if (pending && /^№?\s*\d{1,8}$/.test(text)) return checkOrderNum(db, send, chatId, msg.from.id, pending.phone, text.replace(/\D/g, ''));

  await send(chatId, `Вітаємо! Це бот VUDO — тут можна дізнатися статус вашого замовлення.\n${PHONE_PROMPT}`, ASK_PHONE);
}

const PHONE_PROMPT =
  'Натисніть кнопку «📱 Поділитися номером» нижче або напишіть номер телефону, на який оформлене замовлення (наприклад, 0671234567).';

/** Спроби підтвердити номер, введений вручну: 5 на годину з чату, 10 на добу на один номер. */
const MAX_CHAT_TRIES = 5;
const MAX_PHONE_TRIES = 10;

async function checkOrderNum(db: Db, send: Send, chatId: number, tgUserId: number, phone: string, num: string) {
  const key = phoneKey(phone);
  const t = await db.query<{ chat: number; phone: number }>(
    `SELECT count(*) FILTER (WHERE chat_id = $1 AND at > now() - interval '1 hour')::int AS chat,
            count(*) FILTER (WHERE phone_key = $2 AND at > now() - interval '1 day')::int AS phone
       FROM tg_attempts`,
    [chatId, key],
  );
  if (t.rows[0]!.chat >= MAX_CHAT_TRIES || t.rows[0]!.phone >= MAX_PHONE_TRIES) {
    await send(chatId, 'Забагато невдалих спроб. Спробуйте пізніше або поділіться номером кнопкою нижче — так підтвердження не потрібне.', ASK_PHONE);
    return;
  }
  const r = await db.query<{ clientId: number }>(
    `SELECT cl.id AS "clientId" FROM orders o JOIN clients cl ON cl.id = o.client_id
      WHERE phone_key(cl.phone) = $1 AND cl.type <> $2 AND o.status <> '${REFUSAL}' AND ltrim(o.num, '0') = ltrim($3, '0')
      LIMIT 1`,
    [key, DESIGNER, num],
  );
  const client = r.rows[0];
  if (!client) {
    await db.query(`DELETE FROM tg_attempts WHERE at < now() - interval '2 days'`);
    await db.query('INSERT INTO tg_attempts (chat_id, phone_key) VALUES ($1, $2)', [chatId, key]);
    await send(
      chatId,
      'Не знайшли замовлення з таким номером телефону і №. Перевірте дані: можна ввести № ще раз або написати інший номер телефону.',
      ASK_PHONE,
    );
    return;
  }
  await db.query(
    `INSERT INTO tg_chats (chat_id, tg_user_id, phone, client_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (chat_id) DO UPDATE SET tg_user_id = EXCLUDED.tg_user_id, phone = EXCLUDED.phone, client_id = EXCLUDED.client_id, updated_at = now()`,
    [chatId, tgUserId, phone, client.clientId],
  );
  await db.query('DELETE FROM tg_pending WHERE chat_id = $1', [chatId]);
  await send(chatId, 'Дякуємо! Дані підтверджено. Ось ваші замовлення:', MENU);
  await sendOrders(db, send, chatId, client.clientId);
}

/* ---------- Сповіщення клієнтам (події з тригерів tg_events) ---------- */

export interface DrainOpts {
  /** Скільки секунд чекати після останньої зміни замовлення (кілька змін — одним повідомленням). */
  debounceSec?: number;
  /** Не надсилати вночі: події чекають до ранку. */
  quietHours?: boolean;
}

const kyivHour = () => Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Kyiv' }).format(new Date()));

/** Текст сповіщення за зміненими полями; null — нічого не надсилати. */
export function noticeText(o: OrderAgg, kinds: string[]): string | null {
  const lines: string[] = [];
  if (kinds.includes('new')) {
    lines.push(`Створено нове замовлення. Статус: <b>${esc(CLIENT_STATUS[o.status] ?? o.status)}</b>`);
  } else if (kinds.includes('status') && o.status !== REFUSAL) {
    lines.push(`Новий статус: <b>${esc(CLIENT_STATUS[o.status] ?? o.status)}</b>`);
    if (o.status === 'Закрито') lines.push('Дякуємо, що обрали VUDO!');
  }
  if (o.status !== REFUSAL && o.status !== 'Закрито') {
    if (kinds.includes('measure')) lines.push(o.measureDate ? `📏 Дата заміру: <b>${fmtDate(o.measureDate)}</b>` : '📏 Дату заміру скасовано — менеджер узгодить нову.');
    if (kinds.includes('install')) lines.push(o.installDate ? `🛠 Дата монтажу: <b>${fmtDate(o.installDate)}</b>` : '🛠 Дату монтажу скасовано — менеджер узгодить нову.');
  }
  if (!lines.length) return null;
  return [`🔔 <b>Замовлення №${esc(o.num)}</b>`, ...lines].join('\n');
}

/** Розсилає накопичені події. Повертає кількість надісланих повідомлень. */
export async function drainEvents(db: Db, send: Send, opts: DrainOpts = {}): Promise<number> {
  const { debounceSec = 60, quietHours = true } = opts;
  if (quietHours) {
    const h = kyivHour();
    if (h < 8 || h >= 21) return 0;
  }
  await db.query(`DELETE FROM tg_events WHERE sent_at < now() - interval '30 days'`);
  const pending = await db.query<{ orderId: number; kinds: string[]; ids: number[] }>(
    `SELECT order_id AS "orderId", array_agg(DISTINCT kind) AS kinds, array_agg(id) AS ids
       FROM tg_events WHERE sent_at IS NULL
      GROUP BY order_id HAVING max(created_at) <= now() - make_interval(secs => $1)`,
    [debounceSec],
  );
  let n = 0;
  for (const p of pending.rows) {
    const o = (await fetchOrders(db, 'o.id = $1', [p.orderId]))[0];
    const text = o && !o.archived ? noticeText(o, p.kinds) : null;
    if (o && text) {
      const chats = await db.query<{ chatId: number }>('SELECT chat_id AS "chatId" FROM tg_chats WHERE client_id = $1', [o.clientId]);
      for (const ch of chats.rows) {
        try {
          await send(ch.chatId, text, MENU);
          n++;
        } catch (err) {
          // клієнт заблокував бота або видалив чат — більше не пишемо
          if (/Forbidden|chat not found/i.test(String((err as Error).message))) await db.query('DELETE FROM tg_chats WHERE chat_id = $1', [ch.chatId]);
          else throw err;
        }
      }
    }
    await db.query('UPDATE tg_events SET sent_at = now() WHERE id = ANY($1)', [p.ids]);
  }
  return n;
}
