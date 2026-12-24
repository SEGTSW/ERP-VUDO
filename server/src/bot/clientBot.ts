import { CLAIM, REFUSAL, money, phoneKey, statusIndex, type Status } from '@vudo/shared';
import type { Db } from '../db.js';
import { DESIGNER } from '../clients.js';
import { compute, fetchOrders, type OrderAgg } from '../orders/repo.js';
import { getSettings } from '../settings.js';
import { config } from '../config.js';
import type { Answer, ReplyMarkup, Send, TgUpdate } from './telegram.js';
import { STAGES, WAITING, longDate, nowText, stageOf, titleOf } from './view.js';

/**
 * Telegram-бот для клієнтів «Мої замовлення». Клієнт ділиться номером кнопкою (Telegram підтверджує, що номер — його)
 * або вписує номер вручну + № замовлення; бот показує замовлення по етапах і пише, коли етап змінився.
 */

export const BTN_ORDERS = 'Мої замовлення';
export const BTN_MANAGER = 'Зв’язатися з менеджером';
const BTN_SHARE = 'Поділитися номером';
/** Кнопки попередньої версії бота — щоб старі клавіатури в клієнтів працювали. */
const LEGACY_MANAGER = ['📞 Менеджер', 'Зв\'язатися з менеджером'];
const LEGACY_OTHER = '🔄 Інший номер';

const MENU: ReplyMarkup = { keyboard: [[{ text: BTN_ORDERS }], [{ text: BTN_MANAGER }]], resize_keyboard: true, is_persistent: true };
const ASK_PHONE: ReplyMarkup = { keyboard: [[{ text: BTN_SHARE, request_contact: true }]], resize_keyboard: true, is_persistent: true };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const header = (o: OrderAgg) => `<b>№${esc(o.num)}${titleOf(o) ? ` · ${esc(titleOf(o))}` : ''}</b>`;

/** Дата для рядка «Крок …»: до заміру — дата заміру, далі — дата монтажу (готовність). */
function dateNote(o: OrderAgg): string {
  if (o.status === 'Закрито') return o.closedDate ? `завершено ${longDate(o.closedDate)}` : '';
  if (stageOf(o.status) <= 1 && o.measureDate) return `замір ${longDate(o.measureDate)}`;
  if (o.installDate) return `готовність ${longDate(o.installDate)}`;
  return '';
}

/** Блок у списку «Ваші замовлення». */
export function listBlock(o: OrderAgg): string {
  const step = o.status === CLAIM ? '' : `Крок ${stageOf(o.status) + 1} із ${STAGES.length}`;
  const note = [step, dateNote(o)].filter(Boolean).join(' · ');
  return [header(o), `Зараз: ${esc(nowText(o.status))}`, note ? `<i>${note}</i>` : ''].filter(Boolean).join('\n');
}

/** Чек-лист етапів: ✅ пройдено, 🟠 зараз, ⚪️ попереду. */
export function stagesBlock(o: OrderAgg, money_?: { price: number; paid: number; debt: number }): string {
  const cur = stageOf(o.status);
  const done = o.status === 'Закрито' || o.status === CLAIM;
  const lines = [header(o)];
  STAGES.forEach((st, i) => {
    if (i < cur || (done && i === cur)) lines.push(`✅ ${st}`);
    else if (i === cur) lines.push(`🟠 <b>${st} (зараз)</b>`);
    else lines.push(`⚪️ ${st}`);
  });
  if (o.status === CLAIM) lines.push('🟠 <b>Гарантійне обслуговування (зараз)</b>');
  if (WAITING.includes(o.status)) lines.push('', `👉 ${esc(nowText(o.status))}`);
  const extra: string[] = [];
  if (!done) {
    if (cur <= 1 && o.measureDate) extra.push(`Дата заміру: ${longDate(o.measureDate)}`);
    if (o.installDate) extra.push(`Орієнтовна готовність: ${longDate(o.installDate)}`);
  }
  if (money_ && money_.price > 0 && statusIndex(o.status as Status) > statusIndex('Прорахунок')) {
    extra.push(`Оплачено ${money(money_.paid)} з ${money(money_.price)}${money_.debt > 0 ? ` · залишок ${money(money_.debt)}` : ''}`);
  }
  if (extra.length) lines.push('', ...extra.map((x) => `<i>${x}</i>`));
  return lines.join('\n');
}

/** Кнопка, що відкриває Mini App (якщо налаштовано TELEGRAM_WEBAPP_URL). */
const openApp = (text = 'Відкрити замовлення') =>
  config.telegramWebAppUrl ? [{ text, web_app: { url: config.telegramWebAppUrl } }] : null;
/** Режим Mini App: усе — у застосунку, чат лише для сповіщень. */
const appMode = () => config.telegramWebAppUrl != null;

/* ---------- Дані ---------- */

async function linkedClient(db: Db, chatId: number): Promise<{ clientId: number | null; phone: string } | null> {
  const r = await db.query<{ clientId: number | null; phone: string }>('SELECT client_id AS "clientId", phone FROM tg_chats WHERE chat_id = $1', [chatId]);
  return r.rows[0] ?? null;
}

async function clientOrders(db: Db, clientId: number): Promise<OrderAgg[]> {
  const os = await fetchOrders(db, `o.client_id = $1 AND NOT o.archived AND o.status <> '${REFUSAL}'`, [clientId]);
  // спершу в роботі, потім завершені
  return os.sort((a, b) => Number(a.status === 'Закрито') - Number(b.status === 'Закрито')).slice(0, 10);
}

async function sendOrders(db: Db, send: Send, chatId: number, clientId: number) {
  const orders = await clientOrders(db, clientId);
  if (!orders.length) {
    await send(chatId, 'Зараз активних замовлень за вашим номером немає. Якщо це помилка — зв’яжіться з менеджером.', MENU);
    return;
  }
  const titles = orders.map(titleOf);
  const unique = new Set(titles).size === titles.length && titles.every(Boolean);
  const buttons = orders.map((o, i) => [{ text: `Етапи: ${unique ? titles[i] : `№${o.num}`}`, callback_data: `st:${o.id}` }]);
  const app = openApp();
  await send(chatId, ['Ваші замовлення:', ...orders.map(listBlock)].join('\n\n'), { inline_keyboard: app ? [app, ...buttons] : buttons });
}

async function sendStages(db: Db, send: Send, chatId: number, clientId: number, orderId: number) {
  const o = (await fetchOrders(db, `o.id = $1 AND o.client_id = $2 AND NOT o.archived AND o.status <> '${REFUSAL}'`, [orderId, clientId]))[0];
  if (!o) return send(chatId, 'Замовлення не знайдено.', MENU);
  const c = compute(o, await getSettings(db)).calc;
  await send(chatId, stagesBlock(o, c), MENU);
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

const WELCOME =
  'Вітаємо! Тут можна подивитися, на якому етапі ваше замовлення.\n\nПоділіться номером телефону, вказаним у договорі, щоб ми знайшли ваші замовлення.\n\n<i>Або напишіть номер вручну, наприклад 0671234567.</i>';
const PHONE_PROMPT = 'Поділіться номером кнопкою нижче або напишіть номер телефону, вказаний у договорі (наприклад, 0671234567).';

/* ---------- Обробка повідомлень ---------- */

export async function handleUpdate(db: Db, u: TgUpdate, send: Send, answer: Answer = async () => {}): Promise<void> {
  const cb = u.callback_query;
  if (cb) {
    await answer(cb.id).catch(() => {});
    const chatId = cb.message?.chat.id;
    if (!chatId || cb.message?.chat.type !== 'private') return;
    const link = await linkedClient(db, chatId);
    const m = /^st:(\d+)$/.exec(cb.data ?? '');
    if (!link?.clientId) return void (await send(chatId, WELCOME, ASK_PHONE));
    if (m) await sendStages(db, send, chatId, link.clientId, Number(m[1]));
    return;
  }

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
    const c = await db.query<{ id: number }>(`SELECT id FROM clients WHERE phone_key(phone) = $1 AND type <> $2 LIMIT 1`, [key, DESIGNER]);
    const client = key ? c.rows[0] : undefined;
    await db.query(
      `INSERT INTO tg_chats (chat_id, tg_user_id, phone, client_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (chat_id) DO UPDATE SET tg_user_id = EXCLUDED.tg_user_id, phone = EXCLUDED.phone, client_id = EXCLUDED.client_id, updated_at = now()`,
      [chatId, msg.from.id, msg.contact.phone_number, client?.id ?? null],
    );
    if (!client) {
      await send(
        chatId,
        'Не знайшли замовлень за цим номером. Щойно менеджер оформить замовлення на цей номер, ви отримаєте повідомлення тут. Якщо замовлення вже є, але на інший номер, — напишіть той номер вручну.',
        ASK_PHONE,
      );
      return;
    }
    await linked(send, chatId);
    if (!appMode()) await sendOrders(db, send, chatId, client.id);
    return;
  }

  const text = (msg.text ?? '').trim();
  if (text === LEGACY_OTHER || text === '/phone') {
    await db.query('DELETE FROM tg_chats WHERE chat_id = $1', [chatId]);
    await db.query('DELETE FROM tg_pending WHERE chat_id = $1', [chatId]);
    await send(chatId, PHONE_PROMPT, ASK_PHONE);
    return;
  }
  const link = await linkedClient(db, chatId);
  const app = openApp('Мої замовлення');
  if (link?.clientId && app) {
    // клавіатура попередніх версій бота — прибираємо, тепер усе в застосунку
    if ([BTN_ORDERS, BTN_MANAGER, ...LEGACY_MANAGER, '📋 Мої замовлення'].includes(text)) await send(chatId, 'Меню оновлено.', { remove_keyboard: true });
    await send(chatId, 'Ваші замовлення — у застосунку 👇\nКоли статус зміниться, ми напишемо сюди.', { inline_keyboard: [app] });
    return;
  }
  if (link?.clientId) {
    if (text === BTN_MANAGER || LEGACY_MANAGER.includes(text) || text === '/manager') return sendManager(db, send, chatId, link.clientId);
    // клавіатура попередньої версії або /start — оновлюємо меню
    if (text !== BTN_ORDERS && text !== '/orders') await send(chatId, 'Меню нижче 👇', MENU);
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

  if (app) {
    await send(
      chatId,
      'Вітаємо! Тут можна подивитися, на якому етапі ваше замовлення меблів VUDO.\n\nВідкрийте застосунок і підтвердіть номер телефону, вказаний у договорі.',
      { inline_keyboard: [app] },
    );
    return;
  }
  await send(chatId, WELCOME, ASK_PHONE);
}

/** Спроби підтвердити номер, введений вручну: 5 на годину з чату, 10 на добу на один номер. */
const MAX_CHAT_TRIES = 5;
const MAX_PHONE_TRIES = 10;

export type LinkResult = { ok: true; clientId: number } | { ok: false; reason: 'bad' | 'limit' };

/** Привʼязка за номером, введеним вручну, + № замовлення (з чату й з Mini App). */
export async function linkByOrderNum(db: Db, chatId: number, tgUserId: number, phone: string, num: string): Promise<LinkResult> {
  const key = phoneKey(phone);
  const t = await db.query<{ chat: number; phone: number }>(
    `SELECT count(*) FILTER (WHERE chat_id = $1 AND at > now() - interval '1 hour')::int AS chat,
            count(*) FILTER (WHERE phone_key = $2 AND at > now() - interval '1 day')::int AS phone
       FROM tg_attempts`,
    [chatId, key],
  );
  if (t.rows[0]!.chat >= MAX_CHAT_TRIES || t.rows[0]!.phone >= MAX_PHONE_TRIES) return { ok: false, reason: 'limit' };
  const r = await db.query<{ clientId: number }>(
    `SELECT cl.id AS "clientId" FROM orders o JOIN clients cl ON cl.id = o.client_id
      WHERE phone_key(cl.phone) = $1 AND cl.type <> $2 AND o.status <> '${REFUSAL}' AND ltrim(o.num, '0') = ltrim($3, '0')
      LIMIT 1`,
    [key.length === 10 ? key : '-', DESIGNER, num.replace(/\D/g, '') || '-'],
  );
  const client = r.rows[0];
  if (!client) {
    await db.query(`DELETE FROM tg_attempts WHERE at < now() - interval '2 days'`);
    await db.query('INSERT INTO tg_attempts (chat_id, phone_key) VALUES ($1, $2)', [chatId, key]);
    return { ok: false, reason: 'bad' };
  }
  await db.query(
    `INSERT INTO tg_chats (chat_id, tg_user_id, phone, client_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (chat_id) DO UPDATE SET tg_user_id = EXCLUDED.tg_user_id, phone = EXCLUDED.phone, client_id = EXCLUDED.client_id, updated_at = now()`,
    [chatId, tgUserId, phone, client.clientId],
  );
  await db.query('DELETE FROM tg_pending WHERE chat_id = $1', [chatId]);
  return { ok: true, clientId: client.clientId };
}

async function checkOrderNum(db: Db, send: Send, chatId: number, tgUserId: number, phone: string, num: string) {
  const r = await linkByOrderNum(db, chatId, tgUserId, phone, num);
  if (!r.ok && r.reason === 'limit') {
    await send(chatId, 'Забагато невдалих спроб. Спробуйте пізніше або поділіться номером кнопкою нижче — так підтвердження не потрібне.', ASK_PHONE);
    return;
  }
  if (!r.ok) {
    await send(chatId, 'Не знайшли замовлення з таким номером телефону і №. Перевірте дані: можна ввести № ще раз або написати інший номер телефону.', ASK_PHONE);
    return;
  }
  await linked(send, chatId);
  if (!appMode()) await sendOrders(db, send, chatId, r.clientId);
}

/** Після підтвердження номера: у режимі Mini App — кнопка відкриття, інакше — меню. */
async function linked(send: Send, chatId: number) {
  const app = openApp('Мої замовлення');
  if (!app) return send(chatId, 'Дякуємо! Номер підтверджено.', MENU);
  await send(chatId, 'Дякуємо! Номер підтверджено ✓', { remove_keyboard: true });
  await send(chatId, 'Статус, етапи, дати й оплати — у застосунку. А коли статус зміниться, ми напишемо сюди.', { inline_keyboard: [app] });
}

/* ---------- Сповіщення клієнтам (події з тригерів tg_events) ---------- */

export interface DrainOpts {
  /** Скільки секунд чекати після останньої зміни замовлення (кілька змін — одним повідомленням). */
  debounceSec?: number;
  /** Не надсилати вночі: події чекають до ранку. */
  quietHours?: boolean;
}

const kyivHour = () => Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Kyiv' }).format(new Date()));

/** Текст сповіщення; null — нічого не надсилати (напр. зміна статусу всередині того самого етапу). */
export function noticeText(o: OrderAgg, kinds: string[], prev: string | null): string | null {
  if (o.status === REFUSAL) return null;
  const done = o.status === 'Закрито';
  const name = `№${esc(o.num)}${titleOf(o) ? ` · ${esc(titleOf(o))}` : ''}`;
  const dates: string[] = [];
  if (!done) {
    if (kinds.includes('measure')) dates.push(o.measureDate ? `📏 Дата заміру: <b>${longDate(o.measureDate)}</b>` : '📏 Дату заміру скасовано — менеджер узгодить нову.');
    if (kinds.includes('install')) dates.push(o.installDate ? `🛠 Дата монтажу: <b>${longDate(o.installDate)}</b>` : '🛠 Дату монтажу скасовано — менеджер узгодить нову.');
  }
  const stageChanged = kinds.includes('status') && prev != null && prev !== o.status && (stageOf(prev) !== stageOf(o.status) || WAITING.includes(o.status));
  let head: string[] = [];
  if (kinds.includes('new')) head = ['🔔 <b>Нове замовлення</b>', `${name} — <b>${esc(nowText(o.status))}</b>`];
  else if (stageChanged && done) head = ['🔔 <b>Замовлення завершено</b>', `${name}. Дякуємо, що обрали VUDO!`];
  else if (stageChanged && WAITING.includes(o.status)) head = ['🔔 <b>Потрібне ваше рішення</b>', `${name}: ${esc(nowText(o.status).toLowerCase())}`];
  else if (stageChanged) head = ['🔔 <b>Статус замовлення змінено</b>', `${name} — <b>${esc(nowText(o.status))}</b>`];
  if (!head.length && !dates.length) return null;
  if (!head.length) head = [`🔔 <b>Оновлення по замовленню</b>`, name];
  return [...head, ...(dates.length ? ['', ...dates] : [])].join('\n');
}

/** Розсилає накопичені події. Повертає кількість надісланих повідомлень. */
export async function drainEvents(db: Db, send: Send, opts: DrainOpts = {}): Promise<number> {
  const { debounceSec = 60, quietHours = true } = opts;
  if (quietHours) {
    const h = kyivHour();
    if (h < 8 || h >= 21) return 0;
  }
  await db.query(`DELETE FROM tg_events WHERE sent_at < now() - interval '30 days'`);
  const pending = await db.query<{ orderId: number; kinds: string[]; ids: number[]; prev: string | null }>(
    `SELECT order_id AS "orderId", array_agg(DISTINCT kind) AS kinds, array_agg(id) AS ids,
            (array_agg(prev ORDER BY id) FILTER (WHERE kind = 'status'))[1] AS prev
       FROM tg_events WHERE sent_at IS NULL
      GROUP BY order_id HAVING max(created_at) <= now() - make_interval(secs => $1)`,
    [debounceSec],
  );
  let n = 0;
  for (const p of pending.rows) {
    const o = (await fetchOrders(db, 'o.id = $1', [p.orderId]))[0];
    const text = o && !o.archived ? noticeText(o, p.kinds, p.prev) : null;
    if (o && text) {
      const chats = await db.query<{ chatId: number }>('SELECT chat_id AS "chatId" FROM tg_chats WHERE client_id = $1', [o.clientId]);
      for (const ch of chats.rows) {
        try {
          const app = openApp('Переглянути замовлення');
          await send(ch.chatId, text, app ? { inline_keyboard: [app] } : MENU);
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
