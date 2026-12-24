import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { BTN_MANAGER, handleUpdate } from '../src/bot/clientBot.js';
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
    expect(last()).toMatch(/поділитися номером/);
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
});
