import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { loginAs, logTexts, makeUser, resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => pool.end());

const put = (s: Awaited<ReturnType<typeof loginAs>>, url: string, body: object) => s.agent.put(url).set('X-VUDO', '1').send(body);

describe('календар', () => {
  it('події: додати, видимість (офіс — усі, решта — свої і де учасник), права на зміну, виконано, видалення', async () => {
    await makeUser('boss', ['Адмін'], { name: 'Власник' });
    const iryna = await makeUser('iryna', ['Менеджер'], { name: 'Ірина' });
    const roman = await makeUser('roman', ['Цех'], { name: 'Роман' });
    await makeUser('oleg', ['Монтажник'], { name: 'Олег' });
    const m = await loginAs('iryna');
    const r = await loginAs('roman');
    const o = await loginAs('oleg');
    const range = '?from=2026-12-01&to=2026-12-31';

    // помилки валідації
    expect((await m.post('/api/calendar', { title: ' ', kind: 'Зустріч', date: '2026-12-10' })).status).toBe(400);
    expect((await m.post('/api/calendar', { title: 'X', kind: 'Зустріч', date: '2026-12-10', timeFrom: '12:00', timeTo: '11:00' })).status).toBe(400);

    const a = await m.post('/api/calendar', { title: 'Зустріч з клієнтом', kind: 'Зустріч', date: '2026-12-10', timeFrom: '10:00', timeTo: '11:30', place: 'шоурум', participants: [roman] });
    expect(a.status).toBe(201);
    await m.post('/api/calendar', { title: 'Подзвонити постачальнику', kind: 'Дзвінок', date: '2026-12-11', timeFrom: '' });
    const own = await r.post('/api/calendar', { title: 'Мій план', kind: 'План', date: '2026-12-12' });

    // офіс бачить усе; фільтр за працівником
    expect((await m.get(`/api/calendar${range}`)).body.events).toHaveLength(3);
    expect((await m.get(`/api/calendar${range}&user=${iryna}`)).body.events).toHaveLength(2);
    expect((await m.get(`/api/calendar${range}&user=${roman}`)).body.events.map((e: { title: string }) => e.title)).toEqual(['Зустріч з клієнтом', 'Мій план']);
    const ev = (await m.get(`/api/calendar${range}`)).body.events[0];
    expect(ev).toMatchObject({ date: '2026-12-10', timeFrom: '10:00', timeTo: '11:30', place: 'шоурум', authorName: 'Ірина', done: false });

    // виконавець: свої + де учасник; чужі — ні, навіть з ?user
    expect((await r.get(`/api/calendar${range}&user=${iryna}`)).body.events.map((e: { title: string }) => e.title)).toEqual(['Зустріч з клієнтом', 'Мій план']);
    expect((await o.get(`/api/calendar${range}`)).body.events).toHaveLength(0);

    // учасник може відмітити «виконано», але не змінити
    expect((await r.patch(`/api/calendar/${a.body.id}/done`, { done: true })).status).toBe(200);
    expect((await put(r, `/api/calendar/${a.body.id}`, { title: 'Змінено', kind: 'Зустріч', date: '2026-12-10' })).status).toBe(403);
    expect((await o.patch(`/api/calendar/${a.body.id}/done`, { done: true })).status).toBe(403);
    expect((await r.del(`/api/calendar/${a.body.id}`)).status).toBe(403);
    // автор і офіс — можуть
    expect((await put(r, `/api/calendar/${own.body.id}`, { title: 'Мій план 2', kind: 'План', date: '2026-12-13' })).status).toBe(200);
    expect((await put(m, `/api/calendar/${a.body.id}`, { title: 'Зустріч перенесена', kind: 'Зустріч', date: '2026-12-15', done: true })).status).toBe(200);
    const all = (await m.get(`/api/calendar${range}`)).body.events;
    expect(all.find((e: { id: number }) => e.id === a.body.id)).toMatchObject({ title: 'Зустріч перенесена', date: '2026-12-15', done: true, timeFrom: null, participants: [] });
    expect((await m.del(`/api/calendar/${own.body.id}`)).status).toBe(200);
    expect((await m.get(`/api/calendar${range}`)).body.events).toHaveLength(2);
    expect((await m.del(`/api/calendar/${own.body.id}`)).status).toBe(404);
  });

  it('заміри і монтажі з замовлень: офіс бачить усі, виконавець — свої', async () => {
    await makeUser('boss', ['Адмін'], { name: 'Власник' });
    const iryna = await makeUser('iryna', ['Менеджер'], { name: 'Ірина' });
    const zam = await makeUser('zam', ['Замірник'], { name: 'Замірник' });
    const mon = await makeUser('mon', ['Монтажник'], { name: 'Монтажник' });
    const m = await loginAs('iryna');
    const ord = await m.post('/api/orders', { phone: '+380671112233', name: 'Олена', source: 'сайт', managerId: iryna });
    expect(ord.status).toBe(201);
    await pool.query(`UPDATE orders SET measure_date = '2026-12-05', measurer_id = $2, install_date = '2026-12-20', installer_ids = ARRAY[$3]::bigint[] WHERE id = $1`, [ord.body.id, zam, mon]);
    const range = '?from=2026-12-01&to=2026-12-31';
    const vi = (await m.get(`/api/calendar${range}`)).body.visits;
    expect(vi.map((v: { kind: string; date: string }) => `${v.kind} ${v.date}`)).toEqual(['Замір 2026-12-05', 'Монтаж 2026-12-20']);
    expect((await (await loginAs('zam')).get(`/api/calendar${range}`)).body.visits.map((v: { kind: string }) => v.kind)).toEqual(['Замір']);
    expect((await (await loginAs('mon')).get(`/api/calendar${range}`)).body.visits.map((v: { kind: string }) => v.kind)).toEqual(['Монтаж']);
    // прив'язка події до замовлення; видалення замовлення лишає подію
    const e = await m.post('/api/calendar', { title: 'Погодити проєкт', kind: 'Зустріч', date: '2026-12-08', orderId: ord.body.id });
    expect((await m.get(`/api/calendar${range}`)).body.events[0].orderNum).toBeTruthy();
    expect((await (await loginAs('boss')).del(`/api/orders/${ord.body.id}`)).status).toBe(200);
    expect((await m.get(`/api/calendar${range}`)).body.events[0]).toMatchObject({ id: e.body.id, orderId: null });
  });

  it('дні народження: у користувача (створення і зміна) і компанії (налаштування) — у календарі щороку', async () => {
    await makeUser('boss', ['Адмін'], { name: 'Власник' });
    await makeUser('roman', ['Цех'], { name: 'Роман' });
    const b = await loginAs('boss');
    const u = await b.post('/api/users', { name: 'Олег', login: 'oleg', password: 'password1', roles: ['Монтажник'], birthday: '1990-12-07' });
    expect(u.status).toBe(201);
    expect(u.body.birthday).toBe('1990-12-07');
    expect((await b.post('/api/users', { name: 'X', login: 'xxx', password: 'password1', roles: ['Цех'], birthday: '2990-01-01' })).status).toBe(400);
    const roman = (await b.get('/api/users')).body.find((x: { login: string }) => x.login === 'roman');
    expect(roman.birthday).toBeNull();
    expect((await b.patch(`/api/users/${roman.id}`, { birthday: '1988-02-29' })).body.birthday).toBe('1988-02-29');
    expect((await b.patch('/api/settings', { companyBirthday: '2015-12-01' })).body.companyBirthday).toBe('2015-12-01');
    expect((await b.patch('/api/settings', { companyBirthday: 'abc' })).status).toBe(400);

    const r = await loginAs('roman');
    const dec = (await r.get('/api/calendar?from=2026-11-30&to=2026-12-31')).body.birthdays;
    expect(dec).toEqual([
      { name: 'VUDO', date: '2026-12-01', years: 11, company: true },
      { name: 'Олег', date: '2026-12-07', years: 36, company: false },
    ]);
    // 29.02 у невисокосний рік — 28.02
    expect((await r.get('/api/calendar?from=2027-02-01&to=2027-02-28')).body.birthdays.map((x: { name: string; date: string }) => `${x.name} ${x.date}`)).toEqual(['Роман 2027-02-28']);
    // прибрати
    expect((await b.patch(`/api/users/${roman.id}`, { birthday: '' })).body.birthday).toBeNull();
    expect(await logTexts()).toEqual(expect.arrayContaining([expect.stringContaining('день народження: — → 29.02.1988'), 'День народження компанії: — → 01.12.2015']));
  });
});
