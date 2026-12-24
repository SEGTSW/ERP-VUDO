import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, fmtDate, kyivToday } from '@vudo/shared';
import { pool } from '../src/db.js';
import { loginAs, logTexts, makeUser, resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => pool.end());

const today = kyivToday();

async function setup() {
  const ids = {
    iryna: await makeUser('iryna', ['Менеджер'], { name: 'Ірина Коваль' }),
    taras: await makeUser('taras', ['Замірник', 'Монтажник'], { name: 'Тарас Лисенко' }),
    oleh: await makeUser('oleh', ['Монтажник'], { name: 'Олег Кравець' }),
    maria: await makeUser('maria', ['Конструктор'], { name: 'Марія Ткач' }),
    roman: await makeUser('roman', ['Цех'], { name: 'Роман Савчук' }),
  };
  const m = await loginAs('iryna');
  const o = (
    await m.post('/api/orders', { phone: '+380671112233', name: 'Олена Петренко', source: 'сайт', managerId: ids.iryna, comment: 'Поверх 5' })
  ).body;
  await m.post(`/api/orders/${o.id}/items`, { name: 'Шафа-купе', type: 'шафа-купе', description: '', pre: { korpus: 10000 }, designerPct: null });
  const card = (await m.get(`/api/orders/${o.id}`)).body;
  const task = (stage: string) => card.tasks.find((t: { stage: string }) => t.stage === stage);
  return { ids, m, o, card, task };
}

describe('планування (розділ 8)', () => {
  it('відповідальний вказує дні; ланцюжок дат; журнал', async () => {
    const { task, o } = await setup();
    const tasksOf = async (x: { get: (u: string) => Promise<{ body: { tasks: unknown } }> }) => ({ tasks: (await x.get(`/api/orders/${o.id}`)).body.tasks as { id: number; sched: unknown }[] });
    const mr = await loginAs('maria');
    const calc = task('Прорахунок');
    const m = await loginAs('iryna');
    expect((await m.patch(`/api/plan/tasks/${calc.id}`, { days: 2, startDate: today, progress: 0, comment: '' })).status).toBe(200);
    const constr = task('Конструктив');
    expect((await mr.patch(`/api/plan/tasks/${constr.id}`, { days: 3, startDate: null, progress: 50, comment: '' })).status).toBe(200);
    // Цех не може змінити чужий етап
    const rm = await loginAs('roman');
    expect((await rm.patch(`/api/plan/tasks/${constr.id}`, { days: 5, startDate: null, progress: 0, comment: '' })).status).toBe(403);
    const plan = await tasksOf(mr);
    const z = plan.tasks.find((x) => x.id === constr.id)!;
    // Конструктив починається одразу після Прорахунку (2 дні від сьогодні); Замір без дати не займає днів
    expect(z.sched).toMatchObject({ planned: true, start: addDays(today, 2), last: addDays(today, 4) });
    expect((await logTexts()).at(-1)).toBe('План · Конструктив: днів — → 3, виконано 50%');
  });

  it('прострочений етап червоний; наступні починаються не раніше за сьогодні', async () => {
    const { task, m, o } = await setup();
    await m.patch(`/api/plan/tasks/${task('Прорахунок').id}`, { days: 2, startDate: addDays(today, -10), progress: 30, comment: '' });
    await m.patch(`/api/plan/tasks/${task('Конструктив').id}`, { days: 1, startDate: null, progress: 0, comment: '' });
    const plan = (await m.get(`/api/orders/${o.id}`)).body;
    const calc = plan.tasks.find((x: { stage: string }) => x.stage === 'Прорахунок');
    const zam = plan.tasks.find((x: { stage: string }) => x.stage === 'Конструктив');
    expect(calc.sched).toMatchObject({ late: true, lateBy: 9 });
    expect(zam.sched.start).toBe(today);
  });

  it('відповідального змінює лише менеджер; виконано — кроком 10 %', async () => {
    const { task, ids, m } = await setup();
    const t = await loginAs('taras');
    const zamir = task('Замір');
    expect((await t.patch(`/api/plan/tasks/${zamir.id}`, { days: 1, startDate: null, progress: 0, comment: '', assigneeId: ids.oleh })).status).toBe(403);
    expect((await t.patch(`/api/plan/tasks/${zamir.id}`, { days: 1, startDate: null, progress: 55, comment: '' })).body.error).toBe('Виконано — кроком 10 %.');
    expect((await m.patch(`/api/plan/tasks/${zamir.id}`, { days: 1, startDate: today, progress: 0, comment: '', assigneeId: ids.oleh })).status).toBe(200);
    expect((await logTexts()).at(-1)).toContain('відповідальний: Олег Кравець');
  });
});

describe('дата заміру — факт від менеджера', () => {
  it('менеджер ставить дату → етап «Замір» одразу на цій даті; замірник бачить виїзд, але не змінює дату', async () => {
    const { o, card, m, ids, task } = await setup();
    const d = addDays(today, 2);
    await m.patch(`/api/orders/${o.id}`, {
      clientId: card.client.id, address: 'Київ, Хрещатик 1', source: 'сайт', designerId: null, managerId: ids.iryna, measurerId: ids.taras,
      constructorIds: [], installerIds: [], measureDate: d, installDate: null, readyDate: null, delivery: 0, discount: 0, discountType: 'грн', comment: '',
    });
    const t = await loginAs('taras');
    const plan = (await t.get(`/api/orders/${o.id}`)).body;
    const z = plan.tasks.find((x: { stage: string }) => x.stage === 'Замір');
    expect(z.sched).toMatchObject({ planned: true, start: d, last: d });
    expect((await t.get(`/api/myday?date=${d}`)).body.visits[0]).toMatchObject({ stage: 'Замір', address: 'Київ, Хрещатик 1' });
    // замірник дату не змінює, але позначає виконання
    expect((await t.patch(`/api/plan/tasks/${z.id}`, { days: 1, startDate: addDays(d, 1), progress: 0, comment: '' })).status).toBe(403);
    expect((await t.patch(`/api/plan/tasks/${z.id}`, { days: 1, startDate: d, progress: 50, comment: '' })).status).toBe(200);
    // менеджер переносить замір у вікні етапу — дата оновлюється і в картці
    expect((await m.patch(`/api/plan/tasks/${task('Замір').id}`, { days: 1, startDate: addDays(d, 1), progress: 50, comment: '' })).status).toBe(200);
    expect((await m.get(`/api/orders/${o.id}`)).body.measureDate).toBe(addDays(d, 1));
    // план — один на замовлення: новий виріб не додає етапів
    const c2 = await m.post(`/api/orders/${o.id}/items`, { name: 'Комод', type: 'інше', description: '', pre: { korpus: 1000 }, designerPct: null });
    expect(c2.body.tasks).toHaveLength(5);
    expect(c2.body.tasks.find((x: { stage: string }) => x.stage === 'Замір')).toMatchObject({ startDate: addDays(d, 1), days: 1 });
  });

  it('вихід зі статусу «Замір» раніше за дату заміру — етап лишається на даті заміру', async () => {
    const { o, m, ids } = await setup();
    const d = addDays(today, 1);
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
    await m.post(`/api/orders/${o.id}/status`, { to: 'Замір', mode: 'step', values: { address: 'Ірпінь', measureDate: d, measurerId: ids.taras } });
    const r = await m.post(`/api/orders/${o.id}/status`, { to: 'Проєктування', mode: 'step' });
    expect(r.body.tasks.find((x: { stage: string }) => x.stage === 'Замір')).toMatchObject({ startDate: d, days: 1, progress: 100 });
    // зміна дати після виконання теж переносить етап
    const card = r.body;
    await m.patch(`/api/orders/${o.id}`, {
      clientId: card.client.id, address: 'Ірпінь', source: 'сайт', designerId: null, managerId: ids.iryna, measurerId: ids.taras,
      constructorIds: [], installerIds: [], measureDate: addDays(today, 3), installDate: null, readyDate: null, delivery: 0, discount: 0, discountType: 'грн', comment: '',
    });
    const c2 = (await m.get(`/api/orders/${o.id}`)).body;
    expect(c2.tasks.find((x: { stage: string }) => x.stage === 'Замір')).toMatchObject({ startDate: addDays(today, 3), progress: 100 });
  });

  it('дата з вікна «Замір» теж ставить етап', async () => {
    const { o, m, ids } = await setup();
    const d = addDays(today, 1);
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
    const r = await m.post(`/api/orders/${o.id}/status`, { to: 'Замір', mode: 'step', values: { address: 'Ірпінь', measureDate: d, measurerId: ids.taras } });
    expect(r.body.tasks.find((x: { stage: string }) => x.stage === 'Замір')).toMatchObject({ startDate: d, days: 1 });
  });
});

describe('Мій день (8А.3)', () => {
  it('монтажник бачить виїзд за датою монтажу і позначає «Змонтовано ✓»', async () => {
    const { o, card, m, ids } = await setup();
    await m.patch(`/api/orders/${o.id}`, {
      clientId: card.client.id, address: 'Київ, Хрещатик 1', source: 'сайт', designerId: null, managerId: ids.iryna, measurerId: ids.taras,
      constructorIds: [], installerIds: [ids.oleh], measureDate: null, installDate: addDays(today, 3), readyDate: null, delivery: 0, discount: 0,
      discountType: 'грн', comment: 'Поверх 5',
    });
    // монтажники приходять числами — інакше поле в картці «губить» вибір, а виїзд не знаходиться
    expect((await m.get(`/api/orders/${o.id}`)).body.installerIds).toEqual([ids.oleh]);
    const ol = await loginAs('oleh');
    let day = (await ol.get('/api/myday')).body;
    expect(day.visits).toHaveLength(0);
    expect(day.upcoming[0]).toMatchObject({ date: addDays(today, 3), visits: [{ stage: 'Монтаж', address: 'Київ, Хрещатик 1' }] });
    day = (await ol.get(`/api/myday?date=${addDays(today, 3)}`)).body;
    const v = day.visits[0];
    expect(v).toMatchObject({ stage: 'Монтаж', clientName: 'Олена Петренко', phone: '+380671112233', done: false });
    expect(JSON.stringify(day)).not.toMatch(/price|грн/);
    // чужі виїзди не видно
    expect((await ol.get(`/api/myday?user=${ids.taras}`)).status).toBe(403);
    expect((await ol.post('/api/myday/done', { taskIds: v.taskIds })).status).toBe(200);
    day = (await ol.get(`/api/myday?date=${addDays(today, 3)}`)).body;
    expect(day.visits[0].done).toBe(true);
    expect(await logTexts()).toContain('План · Монтаж: виконано 100%');
    // менеджер дивиться виїзди будь-якого працівника
    const mm = (await m.get(`/api/myday?user=${ids.oleh}&date=${addDays(today, 3)}`)).body;
    expect(mm.visits).toHaveLength(1);
    expect(mm.people.map((p: { name: string }) => p.name)).toEqual(['Олег Кравець', 'Тарас Лисенко']);
  });

  it('цех не має розділу «Мій день»', async () => {
    await setup();
    const r = await loginAs('roman');
    expect((await r.get('/api/myday')).status).toBe(403);
  });
});

describe('брак і нестачі (8А.2)', () => {
  it('виконавець надсилає з фото; менеджер: нове → замовлено → вирішено', async () => {
    const { o, card, m } = await setup();
    const t = await loginAs('taras');
    const r = await t.agent
      .post(`/api/orders/${o.id}/issues`)
      .set('X-VUDO', '1')
      .field('type', 'Брак деталі')
      .field('itemId', String(card.items[0].id))
      .field('qty', '1 шт')
      .field('text', 'Фасад 716×396, скол на крайці')
      .field('urgent', 'true')
      .attach('photo', Buffer.from('jpeg'), 'скол.jpg');
    expect(r.status).toBe(201);
    expect((await logTexts()).at(-1)).toBe('Брак деталі: Фасад 716×396, скол на крайці — 1 шт («Шафа-купе»). ТЕРМІНОВО, зупиняє роботу. Потрібне дозамовлення');
    const c1 = (await t.get(`/api/orders/${o.id}`)).body;
    expect(c1.issues[0]).toMatchObject({ type: 'Брак деталі', urgent: true, status: 'нове', itemName: 'Шафа-купе', byName: 'Тарас Лисенко' });
    expect(c1.files[0]).toMatchObject({ name: `брак_${o.num}_скол.jpg`, category: 'other' });
    const id = c1.issues[0].id;
    expect((await t.patch(`/api/issues/${id}`, { status: 'вирішено' })).status).toBe(403);
    await m.patch(`/api/issues/${id}`, { status: 'замовлено' });
    expect((await m.get(`/api/orders/${o.id}`)).body.issues[0].status).toBe('замовлено');
    await m.patch(`/api/issues/${id}`, { status: 'вирішено' });
    expect((await m.get(`/api/orders/${o.id}`)).body.issues).toHaveLength(0);
    expect((await logTexts()).at(-1)).toBe('Проблема «Фасад 716×396, скол на крайці»: вирішено');
    // папка «Брак і нестачі» доступна всім
    const notes = (await t.get('/api/log?folder=issue')).body.entries;
    expect(notes).toHaveLength(3);
  });

  it('без тексту — помилка', async () => {
    const { o } = await setup();
    const t = await loginAs('taras');
    const r = await t.agent.post(`/api/orders/${o.id}/issues`).set('X-VUDO', '1').field('type', 'Не вистачає').field('text', '');
    expect(r.body.error).toBe('Опишіть, чого не вистачає або що за брак.');
  });
});

describe('склад залишків (8А.4)', () => {
  const plate = { kind: 'Плита', material: 'ДСП Egger W1000 білий', thick: 18, w: 1200, h: 600, qty: 2, unit: 'шт', place: 'Стелаж А-1', fromOrderId: null, note: '' };

  it('цех додає; виконавці виїзду не мають доступу; плита вимагає розмірів', async () => {
    await setup();
    const r = await loginAs('roman');
    expect((await r.post('/api/stock', plate)).status).toBe(201);
    expect((await r.post('/api/stock', { ...plate, w: null })).body.error).toBe('Для плити вкажіть ширину і висоту обрізка.');
    expect((await r.post('/api/stock', { ...plate, kind: 'Фурнітура', material: 'Петля Blum', w: null, h: null, thick: null, qty: 10 })).status).toBe(201);
    const list = (await r.get('/api/stock')).body;
    expect(list).toHaveLength(2);
    expect(JSON.stringify(list)).not.toMatch(/price|грн/);
    const t = await loginAs('taras');
    expect((await t.get('/api/stock')).status).toBe(403);
    expect(await logTexts()).toContain('Склад: додано плита «ДСП Egger W1000 білий» 1200×600×18 — 2 шт · Стелаж А-1');
  });

  it('резерв під замовлення видно в картці; часткове списання залишає решту', async () => {
    const { o, m } = await setup();
    await m.post('/api/stock', plate);
    const id = (await m.get('/api/stock')).body[0].id;
    await m.post(`/api/stock/${id}/reserve`, { orderId: o.id });
    const c = (await (await loginAs('taras')).get(`/api/orders/${o.id}`)).body;
    expect(c.reserved[0]).toMatchObject({ material: 'ДСП Egger W1000 білий', qty: 2, place: 'Стелаж А-1' });
    await m.post(`/api/stock/${id}/use`, { qty: 1, orderId: o.id });
    const list = (await m.get('/api/stock')).body;
    const left = list.find((x: { id: number }) => x.id === id);
    const used = list.find((x: { status: string }) => x.status === 'використано');
    expect(left).toMatchObject({ qty: 1, status: 'вільний' });
    expect(used).toMatchObject({ qty: 1, resNum: o.num });
    expect((await m.post(`/api/stock/${id}/use`, { qty: 5 })).body.error).toBe('На складі лише 1 шт.');
    expect((await logTexts()).at(-1)).toBe(`Склад: використано плита «ДСП Egger W1000 білий» 1200×600×18 — 1 шт для №${o.num}`);
    const del = await m.agent.delete(`/api/stock/${id}`).set('X-VUDO', '1');
    expect(del.status).toBe(200);
    // записи складу — у папці «Склад»
    expect((await m.get('/api/log?folder=stock')).body.entries.length).toBeGreaterThanOrEqual(4);
  });
});

describe('План: усі закріплені бачать етап', () => {
  it('кожен вибраний монтажник і конструктор бачить етап і може вказати дні', async () => {
    const { o, card, m, ids } = await setup();
    await makeUser('maks', ['Конструктор'], { name: 'Макс Бондар' }).then((x) => Object.assign(ids, { maks: x }));
    const all = ids as typeof ids & { maks: number };
    await m.patch(`/api/orders/${o.id}`, {
      clientId: card.client.id, address: 'Київ', source: 'сайт', designerId: null, managerId: ids.iryna, measurerId: null,
      constructorIds: [ids.maria, all.maks], installerIds: [ids.taras, ids.oleh], measureDate: null, installDate: null, readyDate: null,
      delivery: 0, discount: 0, discountType: 'грн', comment: '',
    });
    for (const [login, stage, uid] of [['taras', 'Монтаж', ids.taras], ['oleh', 'Монтаж', ids.oleh], ['maria', 'Конструктив', ids.maria], ['maks', 'Конструктив', all.maks]] as const) {
      const s = await loginAs(login);
      const t = (await s.get(`/api/orders/${o.id}`)).body.tasks.find((x: { stage: string }) => x.stage === stage);
      expect(t.team).toContain(uid);
      const r = await s.patch(`/api/plan/tasks/${t.id}`, { days: 2, startDate: today, progress: 0, comment: '' });
      expect(r.status, `${login}: ${JSON.stringify(r.body)}`).toBe(200);
    }
  });
});

describe('планування — календар обʼєктів', () => {
  it('вільні рядки: додати, змінити, видалити; конструктор лише з роллю; змінює лише офіс; сум немає', async () => {
    const { ids, m } = await setup();
    const add = await m.post('/api/plan/rows', { object: 'PrideBud №1 — Володимира Великого 42', client: 'PrideBud', items: 'Кухня', measureDate: '2026-10-02', installDate: '2026-10-16' });
    expect(add.status).toBe(201);
    expect(add.body).toMatchObject({ object: 'PrideBud №1 — Володимира Великого 42', measureDate: '2026-10-02', installDate: '2026-10-16', kitDate: null, month: null, orderId: null });
    // конструктор — лише з роллю «Конструктор»; дати й місяць перевіряються
    expect((await m.patch(`/api/plan/rows/${add.body.id}`, { constructorId: ids.roman })).status).toBe(400);
    expect((await m.patch(`/api/plan/rows/${add.body.id}`, { month: '2026-13' })).status).toBe(400);
    expect((await m.patch(`/api/plan/rows/${add.body.id}`, { kitDate: '12.10.2026' })).status).toBe(400);
    const up = await m.patch(`/api/plan/rows/${add.body.id}`, { constructorId: ids.maria, kitDate: '2026-10-12', month: '2026-11', installDate: '' });
    expect(up.body).toMatchObject({ constructorName: 'Марія Ткач', kitDate: '2026-10-12', month: '2026-11', installDate: null, items: 'Кухня' });
    // виконавці бачать, але не змінюють
    const r = await loginAs('roman');
    const view = (await r.get('/api/plan')).body;
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0].fromOrder).toBe(false);
    expect(view.canEdit).toBe(false);
    expect(JSON.stringify(view)).not.toMatch(/price|грн/);
    expect((await r.post('/api/plan/rows', { object: 'X' })).status).toBe(403);
    expect((await r.patch(`/api/plan/rows/${add.body.id}`, { object: 'X' })).status).toBe(403);
    expect((await r.del(`/api/plan/rows/${add.body.id}`)).status).toBe(403);
    expect((await m.get('/api/plan')).body.constructors.map((c: { name: string }) => c.name)).toEqual(['Марія Ткач']);
    expect((await m.del(`/api/plan/rows/${add.body.id}`)).status).toBe(200);
    expect((await m.get('/api/plan')).body.rows).toHaveLength(0);
    expect((await m.del(`/api/plan/rows/${add.body.id}`)).status).toBe(404);
  });

  it('замовлення від «Замір» зʼявляється саме, дані — із замовлення; дати ті самі, що в замовленні, і змінюються з обох боків', async () => {
    const { ids, m, o, task } = await setup();
    // звернення і прорахунок — ще не в календарі
    expect((await m.get('/api/plan')).body.rows).toHaveLength(0);
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
    expect((await m.get('/api/plan')).body.rows).toHaveLength(0);
    const d = addDays(today, 3);
    await m.post(`/api/orders/${o.id}/status`, { to: 'Замір', mode: 'step', values: { address: 'Ірпінь, Соборна 5', measureDate: d, measurerId: ids.taras } });
    await m.post(`/api/orders/${o.id}/items`, { name: 'Кухня', type: 'кухня', description: '', pre: { korpus: 20000 }, designerPct: null });
    await m.patch(`/api/plan/tasks/${task('Конструктив').id}`, { days: 3, startDate: addDays(today, 10), progress: 0, comment: '', assigneeId: ids.maria });
    await m.patch(`/api/plan/tasks/${task('Збірка').id}`, { days: 2, startDate: addDays(today, 20), progress: 0, comment: '' });
    await m.patch(`/api/plan/tasks/${task('Монтаж').id}`, { days: 1, startDate: addDays(today, 30), progress: 0, comment: '' });

    const view = (await m.get('/api/plan')).body;
    expect(view.rows).toHaveLength(1);
    const row = view.rows[0];
    expect(row).toMatchObject({
      orderId: o.id, orderNum: o.num, fromOrder: true, orderStatus: 'Замір',
      object: 'Ірпінь, Соборна 5', client: 'Олена Петренко', items: 'Шафа-купе, Кухня',
      measureDate: d, constructorId: ids.maria, constructorName: 'Марія Ткач',
      // дати — лише з картки замовлення (етапи плану сюди не підставляються)
      constructiveDate: null, kitDate: null, installDate: null,
    });
    expect(JSON.stringify(view)).not.toMatch(/price|korpus|20000|10000/);
    // повторне відкриття не дублює рядок
    expect((await m.get('/api/plan')).body.rows).toHaveLength(1);

    // дати з картки замовлення — одразу в календарі
    const card = (await m.get(`/api/orders/${o.id}`)).body;
    const kit = addDays(today, 18);
    const constr = addDays(today, 12);
    const save = await m.patch(`/api/orders/${o.id}`, {
      clientId: card.client.id, address: card.address, source: card.source, designerId: null, managerId: ids.iryna, measurerId: ids.taras,
      constructorIds: [], installerIds: [], measureDate: d, installDate: null, readyDate: null, kitDate: kit, constructiveDate: constr,
      delivery: 0, discount: 0, discountType: 'грн', comment: '',
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    expect((await m.get(`/api/orders/${o.id}`)).body).toMatchObject({ kitDate: kit, constructiveDate: constr });
    expect((await m.get('/api/plan')).body.rows[0]).toMatchObject({ kitDate: kit, constructiveDate: constr, constructorName: 'Марія Ткач' });
    expect((await logTexts()).some((t) => t.includes(`Дата конструктиву: — → ${fmtDate(constr)}`))).toBe(true);
    // без поля kitDate дата не скидається
    await m.patch(`/api/orders/${o.id}`, {
      clientId: card.client.id, address: card.address, source: card.source, designerId: null, managerId: ids.iryna, measurerId: ids.taras,
      constructorIds: [], installerIds: [], measureDate: d, installDate: null, readyDate: null, delivery: 0, discount: 0, discountType: 'грн', comment: '',
    });
    expect((await m.get(`/api/orders/${o.id}`)).body).toMatchObject({ kitDate: kit, constructiveDate: constr });

    // примітка, місяць і дати — так; обʼєкт, видалення — ні
    expect((await m.patch(`/api/plan/rows/${row.id}`, { note: 'ключі у консьєржа', month: '2027-01' })).status).toBe(200);
    expect((await m.patch(`/api/plan/rows/${row.id}`, { object: 'X' })).status).toBe(400);
    expect((await m.del(`/api/plan/rows/${row.id}`)).status).toBe(400);

    // дати з календаря пишуться в саме замовлення (і в журнал замовлення)
    const inst = addDays(today, 40);
    const d2 = addDays(today, 5);
    const pr = await m.patch(`/api/plan/rows/${row.id}`, { installDate: inst, kitDate: null, measureDate: d2 });
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    expect((await m.get(`/api/orders/${o.id}`)).body).toMatchObject({ installDate: inst, kitDate: null, constructiveDate: constr, measureDate: d2 });
    expect((await m.get('/api/plan')).body.rows[0]).toMatchObject({ installDate: inst, kitDate: null, measureDate: d2, note: 'ключі у консьєржа', month: '2027-01' });
    // дата заміру з календаря теж ставить етап «Замір»
    const plan = (await m.get(`/api/orders/${o.id}`)).body;
    expect(plan.tasks.find((x: { stage: string }) => x.stage === 'Замір')).toMatchObject({ startDate: d2, days: 1 });
    expect((await logTexts()).some((t) => t.startsWith('Змінено в календарі обʼєктів.') && t.includes(`Дата монтажу: — → ${fmtDate(inst)}`))).toBe(true);
    // виконавець дати не змінює
    const t = await loginAs('taras');
    expect((await t.patch(`/api/plan/rows/${row.id}`, { installDate: today })).status).toBe(403);
  });

  it('розділ «Конструктив і монтаж»: лише ці два етапи; бачать менеджер, конструктор і монтажник, інші — ні', async () => {
    const { ids, m, o, task } = await setup();
    await m.patch(`/api/plan/tasks/${task('Конструктив').id}`, { days: 3, startDate: addDays(today, 2), progress: 0, comment: '', assigneeId: ids.maria });
    await m.patch(`/api/plan/tasks/${task('Монтаж').id}`, { days: 1, startDate: addDays(today, 20), progress: 0, comment: '', assigneeId: ids.oleh });
    const r = await m.get('/api/plan/works');
    expect(r.status).toBe(200);
    expect(r.body.tasks.map((t: { stage: string }) => t.stage).sort()).toEqual(['Конструктив', 'Монтаж']);
    const k = r.body.tasks.find((t: { stage: string }) => t.stage === 'Конструктив');
    expect(k).toMatchObject({ orderId: o.id, assigneeName: 'Марія Ткач', days: 3, clientName: 'Олена Петренко' });
    expect(k.sched).toMatchObject({ planned: true, start: addDays(today, 2) });
    expect(r.body.tasks.find((t: { stage: string }) => t.stage === 'Монтаж')).toMatchObject({ assigneeName: 'Олег Кравець', days: 1 });
    expect(JSON.stringify(r.body)).not.toMatch(/price|korpus|10000/);
    expect((await (await loginAs('maria')).get('/api/plan/works')).status).toBe(200);
    expect((await (await loginAs('oleh')).get('/api/plan/works')).status).toBe(200);
    expect((await (await loginAs('roman')).get('/api/plan/works')).status).toBe(403);
  });

  it('замовлення до «Замір» зʼявляється в календарі, щойно в ньому проставили дату', async () => {
    const { ids, m, o } = await setup();
    expect((await m.get('/api/plan')).body.rows).toHaveLength(0);
    const card = (await m.get(`/api/orders/${o.id}`)).body;
    const inst = addDays(today, 30);
    const save = await m.patch(`/api/orders/${o.id}`, {
      clientId: card.client.id, address: 'Буча', source: card.source, designerId: null, managerId: ids.iryna, measurerId: null,
      constructorIds: [], installerIds: [], measureDate: null, installDate: inst, delivery: 0, discount: 0, discountType: 'грн', comment: '',
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    expect((await m.get('/api/plan')).body.rows).toMatchObject([{ orderId: o.id, object: 'Буча', installDate: inst, orderStatus: 'Звернення' }]);
  });

  it('архівне замовлення і Відмова в календарі не показуються', async () => {
    const { ids, m, o } = await setup();
    await m.post(`/api/orders/${o.id}/status`, { to: 'Прорахунок', mode: 'step' });
    await m.post(`/api/orders/${o.id}/status`, { to: 'Замір', mode: 'step', values: { address: 'Ірпінь', measureDate: today, measurerId: ids.taras } });
    expect((await m.get('/api/plan')).body.rows).toHaveLength(1);
    await m.post(`/api/orders/${o.id}/status`, { to: 'Відмова', mode: 'jump', values: { refuseReason: 'дорого' } });
    expect((await m.get('/api/plan')).body.rows).toHaveLength(0);
  });
});
