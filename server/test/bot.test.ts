import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { BTN_MANAGER, drainEvents, handleUpdate } from '../src/bot/clientBot.js';
import type { TgMessage } from '../src/bot/telegram.js';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import request from 'supertest';
import { verifyInitData } from '../src/bot/webapp.js';
import { config } from '../src/config.js';
import { app, loginAs, makeUser, resetDb } from './helpers.js';

const TOKEN = '123456:test-token';
/** initData так, як його підписує Telegram. */
function signed(userId: number, authDate = Math.floor(Date.now() / 1000), token = TOKEN) {
  const p = new URLSearchParams({ auth_date: String(authDate), query_id: 'AAE', user: JSON.stringify({ id: userId, first_name: 'Олена' }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  p.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return p.toString();
}
const tgApi = (initData: string) => request(app).post('/api/tg/orders').set('X-VUDO', '1').send({ initData });

beforeEach(resetDb);
afterAll(() => pool.end());

const TG = 5551;
let sent: { text: string; markup?: unknown }[] = [];
const send = async (_chat: number, text: string, markup?: unknown) => {
  sent.push({ text, markup });
};
let uid = 1;
const msg = (m: Partial<TgMessage>, from = TG) =>
  handleUpdate(pool, { update_id: uid++, message: { message_id: uid, chat: { id: from, type: 'private' }, from: { id: from }, ...m } }, send);
const last = () => sent.at(-1)!.text;

async function setup() {
  const mgr = await makeUser('iryna', ['Менеджер'], { name: 'Ірина Коваль' });
  await pool.query(`UPDATE users SET phone = '+380 50 000 00 01' WHERE id = $1`, [mgr]);
  const m = await loginAs('iryna');
  const o = (await m.post('/api/orders', { phone: '+380 67 111 22 33', name: 'Олена Петренко', type: 'фізособа', source: 'Instagram', managerId: mgr, comment: '' })).body;
  return { m, o, mgr };
}

describe('Telegram-бот для клієнтів', () => {
  beforeEach(() => {
    sent = [];
  });

  it('без номера просить поділитися контактом', async () => {
    await msg({ text: '/start' });
    expect(last()).toMatch(/Поділіться номером телефону, вказаним у договорі/);
    expect(last()).toMatch(/напишіть номер вручну/);
    expect(JSON.stringify(sent.at(-1)!.markup)).toContain('"request_contact":true');
  });

  it('чужий контакт не приймається', async () => {
    await setup();
    await msg({ contact: { phone_number: '380671112233', user_id: 999 } });
    expect(last()).toMatch(/свій номер/);
    expect((await pool.query('SELECT 1 FROM tg_chats')).rowCount).toBe(0);
  });

  it('власний номер → замовлення зі статусом, датою заміру; менеджер з телефоном', async () => {
    const { m, o, mgr } = await setup();
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
    await pool.query(`UPDATE orders SET measure_date = '2027-01-15' WHERE id = $1`, [o.id]);
    await msg({ contact: { phone_number: '+380671112233', user_id: TG } });
    expect(sent[0]!.text).toMatch(/Номер підтверджено/);
    expect(last()).toContain('Ваші замовлення:');
    expect(last()).toContain(`<b>№${o.num}</b>`);
    expect(last()).toContain('Зараз: Готуємо прорахунок');
    expect(last()).toContain('<i>Крок 1 із 6 · замір 15 січня 2027</i>');
    expect(sent.at(-1)!.markup).toEqual({ inline_keyboard: [[{ text: `Етапи: №${o.num}`, callback_data: `st:${o.id}` }]] });
    // кнопка «Етапи» → чек-лист
    await handleUpdate(pool, { update_id: uid++, callback_query: { id: 'c1', from: { id: TG }, data: `st:${o.id}`, message: { message_id: 1, chat: { id: TG, type: 'private' } } } }, send);
    expect(last()).toContain('🟠 <b>Прийнято (зараз)</b>');
    expect(last()).toContain('⚪️ Замір');
    expect(last()).toContain('<i>Дата заміру: 15 січня 2027</i>');
    // чуже замовлення через кнопку не відкривається
    await handleUpdate(pool, { update_id: uid++, callback_query: { id: 'c2', from: { id: TG }, data: 'st:999999', message: { message_id: 1, chat: { id: TG, type: 'private' } } } }, send);
    expect(last()).toBe('Замовлення не знайдено.');
    expect((await pool.query('SELECT client_id FROM tg_chats WHERE chat_id = $1', [TG])).rows[0].client_id).toBe(o.client.id);
    // далі — без повторного номера
    await msg({ text: 'Мої замовлення' });
    expect(last()).toContain(`<b>№${o.num}</b>`);
    await msg({ text: BTN_MANAGER });
    expect(last()).toContain('Ваш менеджер: <b>Ірина</b>');
    expect(last()).toContain('+380 50 000 00 01');
    expect(mgr).toBeGreaterThan(0);
  });

  it('відмова й архів не показуються; невідомий номер — підказка', async () => {
    const { m, o } = await setup();
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
    await m.post(`/api/orders/${o.id}/status`, { to: 'Відмова', mode: 'step', values: { refuseReason: 'дорого' } });
    await msg({ contact: { phone_number: '0671112233', user_id: TG } });
    expect(last()).toMatch(/активних замовлень .* немає/);
    sent = [];
    await msg({ contact: { phone_number: '0939999999', user_id: 7777 } }, 7777);
    expect(last()).toMatch(/Не знайшли замовлень/);
  });

  it('у груповому чаті мовчить', async () => {
    await handleUpdate(pool, { update_id: 1, message: { message_id: 1, chat: { id: -1, type: 'group' }, from: { id: 1 }, text: '/start' } }, send);
    expect(sent).toHaveLength(0);
  });

  it('сповіщення: статус і дати — одним повідомленням після затримки; лише підключеним; відмова — без повідомлення', async () => {
    const { m, o } = await setup();
    // до підключення бота події не пишуться
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
    expect((await pool.query('SELECT 1 FROM tg_events')).rowCount).toBe(0);
    await msg({ contact: { phone_number: '+380671112233', user_id: TG } });
    sent = [];
    await m.post(`/api/orders/${o.id}/status`, { to: 'Очікує рішення по прорахунку', mode: 'step' });
    await pool.query(`UPDATE orders SET measure_date = '2027-02-03' WHERE id = $1`, [o.id]);
    // ще не минула затримка — нічого
    expect(await drainEvents(pool, send, { quietHours: false })).toBe(0);
    expect(await drainEvents(pool, send, { debounceSec: 0, quietHours: false })).toBe(1);
    expect(last()).toBe(`🔔 <b>Потрібне ваше рішення</b>\n№${o.num}: прорахунок готовий — чекаємо вашого рішення\n\n📏 Дата заміру: <b>3 лютого 2027</b>`);
    expect(last()).toContain('📏 Дата заміру: <b>3 лютого 2027</b>');
    // вдруге не надсилається
    expect(await drainEvents(pool, send, { debounceSec: 0, quietHours: false })).toBe(0);
    // відмова — мовчки
    await m.post(`/api/orders/${o.id}/status`, { to: 'Відмова', mode: 'step', values: { refuseReason: 'дорого' } });
    expect(await drainEvents(pool, send, { debounceSec: 0, quietHours: false })).toBe(0);
  });

  it('чат прив’язується до клієнта, створеного пізніше; нове замовлення — сповіщення; зміна номера відв’язує', async () => {
    await msg({ contact: { phone_number: '+380671112233', user_id: TG } });
    expect(last()).toMatch(/Не знайшли замовлень/);
    const { m, o } = await setup();
    expect((await pool.query('SELECT client_id FROM tg_chats')).rows[0].client_id).toBe(o.client.id);
    expect((await m.get(`/api/clients/${o.client.id}`)).body.telegram).toBe(true);
    expect((await m.get(`/api/orders/${o.id}`)).body.client.telegram).toBe(true);
    sent = [];
    expect(await drainEvents(pool, send, { debounceSec: 0, quietHours: false })).toBe(1);
    expect(last()).toBe(`🔔 <b>Нове замовлення</b>\n№${o.num} — <b>Заявку прийнято</b>`);
    await pool.query(`UPDATE clients SET phone = '+380 99 000 00 00' WHERE id = $1`, [o.client.id]);
    expect((await pool.query('SELECT client_id FROM tg_chats')).rows[0].client_id).toBeNull();
    expect((await m.get(`/api/clients/${o.client.id}`)).body.telegram).toBe(false);
  });

  it('заблокував бота — чат видаляється', async () => {
    const { m, o } = await setup();
    await msg({ contact: { phone_number: '+380671112233', user_id: TG } });
    expect(m).toBeTruthy();
    await pool.query(`UPDATE orders SET status = 'Замір' WHERE id = $1`, [o.id]);
    const blocked = async () => {
      throw new Error('Telegram sendMessage: Forbidden: bot was blocked by the user');
    };
    await drainEvents(pool, blocked, { debounceSec: 0, quietHours: false });
    expect((await pool.query('SELECT 1 FROM tg_chats')).rowCount).toBe(0);
  });

  it('номер вручну → № замовлення; неправильний № — спроба; 5 невдалих на годину — блок', async () => {
    const { o } = await setup();
    await msg({ text: '067 111 22 33' });
    expect(last()).toMatch(/введіть № замовлення/);
    expect((await pool.query('SELECT 1 FROM tg_chats')).rowCount).toBe(0);
    await msg({ text: '999' });
    expect(last()).toMatch(/Не знайшли замовлення/);
    await msg({ text: `№${o.num}` });
    expect(last()).toContain(`<b>№${o.num}</b>`);
    expect((await pool.query('SELECT client_id FROM tg_chats WHERE chat_id = $1', [TG])).rows[0].client_id).toBe(o.client.id);
    // «/phone» — інший номер, відв'язує
    await msg({ text: '/phone' });
    expect((await pool.query('SELECT 1 FROM tg_chats')).rowCount).toBe(0);
    // ліміт спроб
    await msg({ text: '+380671112233' });
    for (let i = 0; i < 4; i++) await msg({ text: String(900 + i) });
    await msg({ text: o.num });
    expect(last()).toMatch(/Забагато невдалих спроб/);
    expect((await pool.query('SELECT 1 FROM tg_chats')).rowCount).toBe(0);
  });

  it('вручну: номер без замовлення не розкриває, чи є такий клієнт', async () => {
    await setup();
    await msg({ text: '0939999999' });
    expect(last()).toMatch(/введіть № замовлення/);
  });

  it('сповіщення лише при зміні етапу: всередині «Виробництва» — мовчки; на монтаж — «Етап замовлення змінився»', async () => {
    const { o } = await setup();
    await msg({ contact: { phone_number: '+380671112233', user_id: TG } });
    await pool.query(`UPDATE orders SET status = 'Комплектування' WHERE id = $1`, [o.id]);
    await drainEvents(pool, send, { debounceSec: 0, quietHours: false });
    sent = [];
    await pool.query(`UPDATE orders SET status = 'Збирання' WHERE id = $1`, [o.id]);
    expect(await drainEvents(pool, send, { debounceSec: 0, quietHours: false })).toBe(0);
    await pool.query(`UPDATE orders SET status = 'Монтаж', install_date = '2027-01-20' WHERE id = $1`, [o.id]);
    expect(await drainEvents(pool, send, { debounceSec: 0, quietHours: false })).toBe(1);
    expect(last()).toBe(`🔔 <b>Статус замовлення змінено</b>\n№${o.num} — <b>Монтаж</b>\n\n🛠 Дата монтажу: <b>20 січня 2027</b>`);
    // лише дата — коротке повідомлення
    await pool.query(`UPDATE orders SET install_date = '2027-01-22' WHERE id = $1`, [o.id]);
    await drainEvents(pool, send, { debounceSec: 0, quietHours: false });
    expect(last()).toBe(`🔔 <b>Оновлення по замовленню</b>\n№${o.num}\n\n🛠 Дата монтажу: <b>22 січня 2027</b>`);
    // завершення
    await pool.query(`UPDATE orders SET status = 'Закрито' WHERE id = $1`, [o.id]);
    await drainEvents(pool, send, { debounceSec: 0, quietHours: false });
    expect(last()).toBe(`🔔 <b>Замовлення завершено</b>\n№${o.num}. Дякуємо, що обрали VUDO!`);
  });

  it('Mini App: підпис Telegram перевіряється; привʼязаний клієнт бачить свої замовлення з етапами', async () => {
    expect(verifyInitData(signed(TG), TOKEN)).toEqual({ userId: TG });
    expect(verifyInitData(signed(TG, undefined, '999:other'), TOKEN)).toBeNull();
    expect(verifyInitData(signed(TG).replace('query_id=AAE', 'query_id=AAF'), TOKEN)).toBeNull();
    expect(verifyInitData(signed(TG, Math.floor(Date.now() / 1000) - 2 * 86400), TOKEN)).toBeNull();
    expect((await tgApi('hash=00')).status).toBe(401);

    const { m, o } = await setup();
    expect((await tgApi(signed(TG))).body).toEqual({ linked: false });
    await msg({ contact: { phone_number: '+380671112233', user_id: TG } });
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
    const r = await tgApi(signed(TG));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      linked: true,
      stages: ['Прийнято', 'Замір', 'Проєкт', 'Виробництво', 'Монтаж', 'Завершено'],
      manager: { name: 'Ірина', phone: '+380 50 000 00 01' },
    });
    expect(r.body.orders).toHaveLength(1);
    expect(r.body.orders[0]).toMatchObject({ id: o.id, num: o.num, stage: 0, now: 'Готуємо прорахунок', money: null, done: false });
    // інший користувач Telegram — не бачить
    expect((await tgApi(signed(4242))).body).toEqual({ linked: false });
  });

  it.runIf(existsSync(new URL('../../client/dist/tg.html', import.meta.url)))('сторінка /tg: дозволено фрейм Telegram і скрипт telegram.org', async () => {
    const r = await request(app).get('/tg');
    expect(r.status).toBe(200);
    expect(r.text).toContain('telegram-web-app.js');
    expect(r.headers['content-security-policy']).toContain('frame-ancestors https://web.telegram.org');
    expect(r.headers['content-security-policy']).toContain("script-src 'self' https://telegram.org");
    expect(r.headers['x-frame-options']).toBeUndefined();
    // решта ERP — як і раніше, без фреймів
    expect((await request(app).get('/')).headers['x-frame-options']).toBe('SAMEORIGIN');
  });

  it('режим Mini App: чат — лише кнопка застосунку; сповіщення з кнопкою «Переглянути»', async () => {
    const cfg = config as { telegramWebAppUrl: string | null };
    cfg.telegramWebAppUrl = 'https://erp.example/tg';
    try {
      const { o } = await setup();
      await msg({ text: '/start' });
      expect(sent.at(-1)!.markup).toEqual({ inline_keyboard: [[{ text: 'Мої замовлення', web_app: { url: 'https://erp.example/tg' } }]] });
      await msg({ contact: { phone_number: '+380671112233', user_id: TG } });
      expect(sent.at(-2)!.markup).toEqual({ remove_keyboard: true });
      expect(last()).toMatch(/у застосунку/);
      sent = [];
      await msg({ text: 'Мої замовлення' });
      expect(sent.map((x) => x.text)).toEqual(['Меню оновлено.', 'Ваші замовлення — у застосунку 👇\nКоли статус зміниться, ми напишемо сюди.']);
      await pool.query(`UPDATE orders SET status = 'Замір' WHERE id = $1`, [o.id]);
      await drainEvents(pool, send, { debounceSec: 0, quietHours: false });
      expect(last()).toMatch(/^🔔 <b>Статус замовлення змінено<\/b>/);
      expect(sent.at(-1)!.markup).toEqual({ inline_keyboard: [[{ text: 'Переглянути замовлення', web_app: { url: 'https://erp.example/tg' } }]] });
    } finally {
      cfg.telegramWebAppUrl = null;
    }
  });

  it('Mini App: номер вручну + № замовлення; помилка — спроба; ліміт', async () => {
    const { o } = await setup();
    const link = (phone: string, num: string, id = TG) => request(app).post('/api/tg/link').set('X-VUDO', '1').send({ initData: signed(id), phone, num });
    expect((await link('067', o.num)).status).toBe(400);
    const bad = await link('0671112233', '999');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Не знайшли/);
    expect((await link('+38 067 111 22 33', `№${o.num}`)).body).toEqual({ ok: true });
    expect((await tgApi(signed(TG))).body.linked).toBe(true);
    for (let i = 0; i < 5; i++) await link('0671112233', '999', 777);
    expect((await link('0671112233', o.num, 777)).status).toBe(429);
    expect((await request(app).post('/api/tg/link').set('X-VUDO', '1').send({ initData: 'hash=1', phone: '0671112233', num: '1' })).status).toBe(401);
  });
});
