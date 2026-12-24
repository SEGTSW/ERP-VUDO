import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { BTN_MANAGER, BTN_OTHER, drainEvents, handleUpdate } from '../src/bot/clientBot.js';
import type { TgMessage } from '../src/bot/telegram.js';
import { loginAs, makeUser, resetDb } from './helpers.js';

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
    expect(last()).toMatch(/Поділитися номером/);
    expect(last()).toMatch(/напишіть номер телефону/);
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
    expect(last()).toContain(`Замовлення №${o.num}`);
    expect(last()).toContain('Статус: <b>Готуємо прорахунок</b>');
    expect(last()).toContain('Замір: 15.01.2027');
    expect(last()).not.toMatch(/вартість/i);
    expect((await pool.query('SELECT client_id FROM tg_chats WHERE chat_id = $1', [TG])).rows[0].client_id).toBe(o.client.id);
    // далі — без повторного номера
    await msg({ text: 'будь-що' });
    expect(last()).toContain(`Замовлення №${o.num}`);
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
    expect(last()).toContain(`Замовлення №${o.num}`);
    expect(last()).toContain('Новий статус: <b>Прорахунок готовий — чекаємо вашого рішення</b>');
    expect(last()).toContain('Дата заміру: <b>03.02.2027</b>');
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
    expect(last()).toContain('Створено нове замовлення');
    await pool.query(`UPDATE clients SET phone = '+380 99 000 00 00' WHERE id = $1`, [o.client.id]);
    expect((await pool.query('SELECT client_id FROM tg_chats')).rows[0].client_id).toBeNull();
    expect((await m.get(`/api/clients/${o.client.id}`)).body.telegram).toBe(false);
  });

  it('заблокував бота — чат видаляється', async () => {
    const { m, o } = await setup();
    await msg({ contact: { phone_number: '+380671112233', user_id: TG } });
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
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
    expect(last()).toContain(`Замовлення №${o.num}`);
    expect((await pool.query('SELECT client_id FROM tg_chats WHERE chat_id = $1', [TG])).rows[0].client_id).toBe(o.client.id);
    // «Інший номер» — відв'язує
    await msg({ text: BTN_OTHER });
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
});
