/**
 * 8. Планування — «Календар обʼєктів»: один рядок — обʼєкт (або виріб/група виробів)
 * з датами заміру, конструктиву, комплектування і монтажу. Бачать усі з доступом до розділу,
 * змінюють менеджер і власник. Сум тут немає.
 *
 * Кожне замовлення від статусу «Замір» або з будь-якою з чотирьох дат (не архів, не Відмова) має свій рядок — він створюється сам.
 * Обʼєкт, замовник, вироби і конструктор такого рядка беруться із замовлення. Чотири дати (замір, конструктив,
 * комплектування, монтаж) — це ті самі поля замовлення: їх можна змінити і тут, і в картці. Ще в рядку — примітка
 * і місяць. Вільні рядки (без замовлення) заповнюються вручну.
 */
import { Router } from 'express';
import { z } from 'zod';
import { REFUSAL, STATUSES, fmtDate, isOffice, kyivToday } from '@vudo/shared';
import { pool, tx } from '../db.js';
import { diffLine, writeLog } from '../audit.js';
import { syncMeasureTasks } from '../orders/plan.js';
import { badRequest, notFound } from '../errors.js';
import { me, requireOffice, requireSection } from '../auth/middleware.js';
import { checkPerson } from '../orders/people.js';
import { fetchOrders, type OrderAgg } from '../orders/repo.js';

export const planRowsRouter = Router();

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата у форматі РРРР-ММ-ДД.')
  .nullable()
  .or(z.literal('').transform(() => null));
const text = (max: number) => z.string().trim().max(max);

const rowSchema = z.object({
  object: text(300),
  client: text(200),
  items: text(1000),
  measureDate: day,
  constructorId: z.number().int().positive().nullable(),
  constructiveDate: day,
  kitDate: day,
  installDate: day,
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Місяць у форматі РРРР-ММ.')
    .nullable()
    .or(z.literal('').transform(() => null)),
  note: text(2000),
});
type RowInput = z.infer<typeof rowSchema>;
/** У рядку замовлення змінюються лише ці поля рядка… */
const ORDER_ROW_FIELDS = new Set<keyof RowInput>(['month', 'note']);
/** …і дати — вони пишуться в саме замовлення (колонка orders, підпис у журналі). */
const ORDER_DATES = {
  measureDate: ['measure_date', 'Дата заміру'],
  constructiveDate: ['constructive_date', 'Дата конструктиву'],
  kitDate: ['kit_date', 'Дата комплектування'],
  installDate: ['install_date', 'Дата монтажу'],
} as const satisfies Partial<Record<keyof RowInput, readonly [string, string]>>;
type OrderDate = keyof typeof ORDER_DATES;
const isOrderDate = (k: string): k is OrderDate => k in ORDER_DATES;

const COLS: Record<keyof RowInput, string> = {
  object: 'object',
  client: 'client',
  items: 'items',
  measureDate: 'measure_date',
  constructorId: 'constructor_id',
  constructiveDate: 'constructive_date',
  kitDate: 'kit_date',
  installDate: 'install_date',
  month: 'month',
  note: 'note',
};

const SELECT = `SELECT r.id, r.object, r.client, r.items,
    to_char(r.measure_date, 'YYYY-MM-DD') AS "measureDate", r.constructor_id AS "constructorId", u.name AS "constructorName",
    to_char(r.constructive_date, 'YYYY-MM-DD') AS "constructiveDate", to_char(r.kit_date, 'YYYY-MM-DD') AS "kitDate",
    to_char(r.install_date, 'YYYY-MM-DD') AS "installDate", r.month, r.order_id AS "orderId", o.num AS "orderNum", r.note
  FROM plan_rows r LEFT JOIN users u ON u.id = r.constructor_id LEFT JOIN orders o ON o.id = r.order_id`;

/** Замовлення в календарі: не архів, не Відмова; від «Замір» — або раніше, якщо вже проставлено якусь із дат. */
const ORDER_IN_PLAN = `NOT o.archived AND o.status <> '${REFUSAL}' AND (o.status <> ALL(ARRAY[${STATUSES.slice(0, STATUSES.indexOf('Замір')).map((x) => `'${x}'`).join(', ')}])
  OR COALESCE(o.measure_date, o.constructive_date, o.kit_date, o.install_date) IS NOT NULL)`;

type OutRow = Record<string, unknown> & { orderId: number | null; constructorId: number | null };

/** Дані рядка із замовлення: обʼєкт, замовник, вироби, конструктор(и) і ті самі дати, що в картці замовлення. */
function fromOrder(o: OrderAgg, names: Map<number, string>) {
  const constr = o.tasks.find((x) => x.stage === 'Конструктив')?.assigneeId;
  const ids = o.constructorIds.length ? o.constructorIds : constr ? [constr] : [];
  return {
    object: o.address?.trim() || `Замовлення №${o.num}`,
    client: o.client.name,
    items: o.items.map((i) => i.name).join(', '),
    measureDate: o.measureDate,
    constructorId: ids[0] ?? null,
    constructorName: ids.map((id) => names.get(id)).filter(Boolean).join(', ') || null,
    constructiveDate: o.constructiveDate,
    kitDate: o.kitDate,
    installDate: o.installDate,
    orderStatus: o.status,
    fromOrder: true,
  };
}

planRowsRouter.get('/plan', requireSection('plan'), async (req, res) => {
  // рядок для кожного замовлення в календарі, якого ще немає
  await pool.query(
    `INSERT INTO plan_rows (order_id) SELECT o.id FROM orders o
      WHERE ${ORDER_IN_PLAN} AND NOT EXISTS (SELECT 1 FROM plan_rows r WHERE r.order_id = o.id)
     ON CONFLICT DO NOTHING`,
  );
  const all = (await pool.query<OutRow>(`${SELECT} ORDER BY r.id`)).rows;
  const orders = new Map((await fetchOrders(pool, ORDER_IN_PLAN)).map((o) => [o.id, o]));
  const names = new Map(
    (await pool.query<{ id: number; name: string }>('SELECT id, name FROM users')).rows.map((u) => [u.id, u.name]),
  );
  // рядки замовлень, що вийшли з календаря (архів, Відмова, повернуто на прорахунок), не показуються
  const rows = all
    .filter((r) => r.orderId == null || orders.has(r.orderId))
    .map((r) => (r.orderId == null ? { ...r, fromOrder: false } : { ...r, ...fromOrder(orders.get(r.orderId)!, names) }));
  // Для фільтра: конструктори (активні + уже вибрані у вільних рядках або замовленнях)
  const used = new Set(rows.map((r) => r.constructorId).filter((x): x is number => x != null));
  const constructors = (
    await pool.query<{ id: number; name: string }>(
      `SELECT id, name FROM users WHERE (NOT disabled AND 'Конструктор' = ANY(roles)) OR id = ANY($1) ORDER BY name`,
      [[...used]],
    )
  ).rows;
  res.json({ today: kyivToday(), rows, constructors, canEdit: isOffice(me(req)) });
});

async function check(b: Partial<RowInput>, keepConstructor: number | null = null) {
  if (b.constructorId != null) await checkPerson(pool, b.constructorId, ['Конструктор'], 'Конструктор', [keepConstructor]);
}

async function one(id: number) {
  const r = (await pool.query(`${SELECT} WHERE r.id = $1`, [id])).rows[0];
  if (!r) throw notFound('Рядок не знайдено.');
  return r as { id: number; constructorId: number | null; orderId: number | null };
}

planRowsRouter.post('/plan/rows', requireOffice, async (req, res) => {
  const b = rowSchema.partial().parse(req.body);
  await check(b);
  const keys = Object.keys(b) as (keyof RowInput)[];
  const u = me(req).id;
  const r = await pool.query<{ id: number }>(
    `INSERT INTO plan_rows (${[...keys.map((k) => COLS[k]), 'created_by', 'updated_by'].join(', ')})
     VALUES (${[...keys.map((_, i) => `$${i + 1}`), `$${keys.length + 1}`, `$${keys.length + 1}`].join(', ')}) RETURNING id`,
    [...keys.map((k) => b[k]), u],
  );
  res.status(201).json(await one(r.rows[0]!.id));
});

planRowsRouter.patch('/plan/rows/:id', requireOffice, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) throw notFound();
  const b = rowSchema.partial().parse(req.body);
  const cur = await one(id);
  let keys = Object.keys(b) as (keyof RowInput)[];
  if (cur.orderId != null) {
    if (keys.some((k) => !ORDER_ROW_FIELDS.has(k) && !isOrderDate(k))) {
      throw badRequest('Обʼєкт, вироби і конструктор цього рядка беруться із замовлення — змініть їх у картці замовлення.');
    }
    const dates = keys.filter(isOrderDate);
    if (dates.length) await setOrderDates(cur.orderId, Object.fromEntries(dates.map((k) => [k, b[k] ?? null])), me(req).id);
    keys = keys.filter((k) => !isOrderDate(k));
  }
  await check(b, cur.constructorId);
  if (keys.length) {
    await pool.query(
      `UPDATE plan_rows SET ${keys.map((k, i) => `${COLS[k]} = $${i + 2}`).join(', ')}, updated_at = now(), updated_by = $${keys.length + 2} WHERE id = $1`,
      [id, ...keys.map((k) => b[k]), me(req).id],
    );
  }
  res.json(await one(id));
});

/** Дати замовлення з календаря: ті самі поля, що й у картці (журнал замовлення; дата заміру ставить етап «Замір»). */
async function setOrderDates(orderId: number, v: Partial<Record<OrderDate, string | null>>, userId: number) {
  await tx(async (c) => {
    const r = await c.query<Record<OrderDate, string | null>>(
      `SELECT ${Object.entries(ORDER_DATES).map(([k, [col]]) => `to_char(${col}, 'YYYY-MM-DD') AS "${k}"`).join(', ')}
         FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    const o = r.rows[0];
    if (!o) throw notFound('Замовлення не знайдено.');
    const ks = (Object.keys(v) as OrderDate[]).filter((k) => (v[k] ?? null) !== o[k]);
    if (!ks.length) return;
    await c.query(`UPDATE orders SET ${ks.map((k, i) => `${ORDER_DATES[k][0]} = $${i + 2}`).join(', ')} WHERE id = $1`, [orderId, ...ks.map((k) => v[k] ?? null)]);
    if (ks.includes('measureDate')) await syncMeasureTasks(c, orderId, v.measureDate ?? null);
    const dt = (x: string | null | undefined) => x && fmtDate(x);
    const lines = ks.map((k) => diffLine(ORDER_DATES[k][1], dt(o[k]), dt(v[k]))).filter(Boolean);
    await writeLog(c, { userId, orderId, folder: 'order', text: `Змінено в календарі обʼєктів. ${lines.join('; ')}` });
  });
}

planRowsRouter.delete('/plan/rows/:id', requireOffice, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) throw notFound();
  const cur = await one(id);
  if (cur.orderId != null) throw badRequest('Рядок замовлення прибирається сам, коли замовлення закрито в архів або позначено «Відмова».');
  await pool.query('DELETE FROM plan_rows WHERE id = $1', [id]);
  res.json({ ok: true });
});
