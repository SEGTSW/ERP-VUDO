/**
 * Фінанси власника (ТЗ 10.1 облік, 10.8 статейник, 5.4 витрати замовлення).
 * Усе тут — лише власник (роль Адмін); менеджеру сервер ці дані не віддає навіть за прямим посиланням.
 */
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type pg from 'pg';
import { ACCOUNTS, ART_TYPES, CASH_ACCOUNTS, PNL_LINES, USD_ACCOUNT, findArticle, fmtDate, kyivToday, lineLabel, money, moneyKop, typeSign, usd as usdFmt } from '@vudo/shared';
import { pool, tx } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { me, requireOwner } from '../auth/middleware.js';
import { diffLine, writeLog } from '../audit.js';
import { getSettings } from '../settings.js';
import { balances, cashRows, loadArticles, orderFacts, type CashRow } from '../finance/cash.js';
import { fetchOrder, ownerFigures, compute } from '../orders/repo.js';
import { opexInfo } from '../finance/opex.js';
import { BEFORE_MONTH, importCash, importPnl, loadWorkbook, parseCashSheet, parsePnlSheet } from '../finance/import.js';
import { FIXED_PERIODS, FUTURE_CLOSED, FUTURE_CLOSED_LABEL, OPEX_LINES, customKey, customSigned, isCustomKey, perMonth, planSigned, type CustomLine, type PnlLine } from '@vudo/shared';

export const financeRouter = Router();
financeRouter.use('/finance', requireOwner);

const MAX_ROWS = 400;

/* ---------- 10.1 Облік ---------- */

const listSchema = z.object({
  month: z.string().regex(/^(\d{4}-\d{2})?$/).default(kyivToday().slice(0, 7)),
  type: z.string().max(30).default(''),
  cat: z.string().max(100).default(''),
  q: z.string().max(100).default(''),
});

financeRouter.get('/finance/cash', async (req, res) => {
  const q = listSchema.parse(req.query);
  const monthEnd = (m: string) => {
    const [y, mm] = m.split('-').map(Number);
    return new Date(Date.UTC(y!, mm!, 0)).toISOString().slice(0, 10);
  };
  const all = await cashRows(pool, q.month ? { from: `${q.month}-01`, to: monthEnd(q.month) } : {});
  const text = q.q.trim().toLowerCase();
  const rows = all.filter(
    (r) =>
      (!q.type || r.type === q.type) &&
      (!q.cat || r.cat === q.cat) &&
      (!text || `${r.obj} ${r.note} ${r.counterparty}`.toLowerCase().includes(text)),
  );
  const inflow = rows.filter((r) => r.sum > 0).reduce((s, r) => s + r.sum, 0);
  const outflow = rows.filter((r) => r.sum < 0).reduce((s, r) => s + r.sum, 0);
  const months = await pool.query<{ m: string }>(
    `SELECT DISTINCT to_char(date, 'YYYY-MM') AS m FROM (SELECT date FROM cash_ops UNION SELECT date FROM payments) x ORDER BY m DESC`,
  );
  res.json({
    rows: rows.slice(0, MAX_ROWS),
    total: rows.length,
    inflow: Math.round(inflow * 100) / 100,
    outflow: Math.round(outflow * 100) / 100,
    balances: await balances(pool),
    months: months.rows.map((x) => x.m),
    today: kyivToday(),
  });
});

const opSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Вкажіть дату.'),
  type: z.enum(ART_TYPES),
  cat: z.string().trim().max(100),
  obj: z.string().trim().max(200).default(''),
  orderId: z.number().int().positive().nullable().default(null),
  counterparty: z.string().trim().max(200).default(''),
  note: z.string().trim().max(1000).default(''),
  account: z.enum(CASH_ACCOUNTS),
  /** Без мінуса — знак визначає стаття. Для каси USD — у доларах. */
  amount: z.number().positive('Вкажіть суму більше 0.').max(1_000_000_000),
  /** Курс гривні за $1 — лише для каси USD */
  rate: z.number().positive('Вкажіть курс більше 0.').max(10_000).nullish(),
  /** «Сплатити» з постійних витрат — посилання на пункт */
  fixedId: z.number().int().positive().nullable().default(null),
});

interface OpRow {
  id: number;
  date: string;
  type: string;
  cat: string;
  obj: string;
  orderId: number | null;
  counterparty: string;
  note: string;
  account: string;
  sum: number;
  usd: number | null;
  rate: number | null;
}

/** Перевірка операції за статейником; для підстатті «до замовлення» — замовлення обов'язкове, об'єкт = «№ · клієнт». */
async function normalize(c: pg.PoolClient, b: z.infer<typeof opSchema>) {
  const arts = await loadArticles(c);
  const art = findArticle(arts, b.type, b.cat, b.obj);
  const toOrder = arts.some((a) => !a.hidden && a.type === b.type && a.cat === b.cat && a.toOrder);
  let obj = b.obj;
  let orderId: number | null = null;
  if (toOrder) {
    if (!b.orderId) throw badRequest('Виберіть замовлення.', 'orderId');
    const o = await c.query<{ label: string }>(
      `SELECT '№' || o.num || ' · ' || cl.name AS label FROM orders o JOIN clients cl ON cl.id = o.client_id WHERE o.id = $1`,
      [b.orderId],
    );
    if (!o.rows[0]) throw badRequest('Замовлення не знайдено.', 'orderId');
    obj = o.rows[0].label;
    orderId = b.orderId;
  }
  const sign = typeSign(b.type);
  const isUsd = b.account === USD_ACCOUNT;
  if (isUsd && !b.rate) throw badRequest('Вкажіть курс долара.', 'rate');
  const rate = isUsd ? Math.round(b.rate! * 10000) / 10000 : null;
  const usd = isUsd ? Math.round(sign * b.amount * 100) / 100 : null;
  const sum = Math.round(sign * b.amount * (rate ?? 1) * 100) / 100;
  return { ...b, obj, orderId, sum, usd, rate, counterparty: b.counterparty || art?.defaultCp || 'VUDO', line: art?.line ?? 'none' };
}

const opLabel = (x: { type: string; cat: string }) => [x.type, x.cat].filter(Boolean).join('/');
/** «−800,00 $ (курс 41,5 = −33 200,00 грн)» для USD, інакше гривні. */
const opMoney = (x: { sum: number; usd: number | null; rate: number | null }) =>
  x.usd != null ? `${usdFmt(x.usd)} (курс ${String(x.rate).replace('.', ',')} = ${money(x.sum)})` : money(x.sum);

financeRouter.post('/finance/cash', async (req, res) => {
  const b = opSchema.parse(req.body);
  const u = me(req);
  await tx(async (c) => {
    const v = await normalize(c, b);
    await c.query(
      `INSERT INTO cash_ops (date, type, cat, obj, order_id, counterparty, note, account, sum, usd, rate, fixed_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [v.date, v.type, v.cat, v.obj, v.orderId, v.counterparty, v.note, v.account, v.sum, v.usd, v.rate, v.fixedId, u.id],
    );
    await writeLog(c, {
      userId: u.id,
      orderId: v.orderId,
      folder: 'fin',
      finScope: 'report',
      text: `Облік: ${opLabel(v)} ${opMoney(v)}${v.note ? ` · ${v.note}` : ''}`,
    });
  });
  res.status(201).json({ ok: true });
});

async function lockOp(c: pg.PoolClient, id: number): Promise<OpRow> {
  const r = await c.query<OpRow>(
    `SELECT id, date, type, cat, obj, order_id AS "orderId", counterparty, note, account, sum, usd, rate FROM cash_ops WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!r.rows[0]) throw notFound('Операцію не знайдено.');
  return r.rows[0];
}

/** Редагування операції: «поле: було → стало» — у Повідомлення і в історію замовлення (обох, якщо замовлення змінено). */
financeRouter.patch('/finance/cash/:id', async (req, res) => {
  const id = Number(req.params.id);
  const b = opSchema.parse(req.body);
  const u = me(req);
  await tx(async (c) => {
    const old = await lockOp(c, id);
    const v = await normalize(c, b);
    const ch = [
      diffLine('дата', fmtDate(old.date), fmtDate(v.date)),
      diffLine('стаття', old.type, v.type),
      diffLine('підстаття', old.cat, v.cat),
      diffLine("об'єкт", old.obj, v.obj),
      diffLine('контрагент', old.counterparty, v.counterparty),
      diffLine('примітка', old.note, v.note),
      diffLine('каса', old.account, v.account),
      diffLine('сума', opMoney(old), opMoney(v)),
    ].filter(Boolean);
    if (!ch.length) throw badRequest('Змін немає.');
    await c.query(
      `UPDATE cash_ops SET date=$2, type=$3, cat=$4, obj=$5, order_id=$6, counterparty=$7, note=$8, account=$9, sum=$10, usd=$11, rate=$12,
              updated_at = now(), updated_by = $13 WHERE id = $1`,
      [id, v.date, v.type, v.cat, v.obj, v.orderId, v.counterparty, v.note, v.account, v.sum, v.usd, v.rate, u.id],
    );
    const text = `Облік: змінено операцію від ${fmtDate(old.date)} (${[old.cat, old.note].filter(Boolean).join(' · ')}) — ${ch.join('; ')}`;
    const orders = [...new Set([old.orderId, v.orderId])];
    for (const oid of orders) await writeLog(c, { userId: u.id, orderId: oid, folder: 'fin', finScope: 'report', text });
  });
  res.json({ ok: true });
});

/** Видалення операції (лише власник; у інтерфейсі — другий клік «Точно?»). */
financeRouter.delete('/finance/cash/:id', async (req, res) => {
  const id = Number(req.params.id);
  const u = me(req);
  await tx(async (c) => {
    const old = await lockOp(c, id);
    await c.query('DELETE FROM cash_ops WHERE id = $1', [id]);
    await writeLog(c, {
      userId: u.id,
      orderId: old.orderId,
      folder: 'fin',
      finScope: 'report',
      text: `Облік: видалено операцію від ${fmtDate(old.date)} — ${opLabel(old)} ${opMoney(old)}${old.note ? ` · ${old.note}` : ''}`,
    });
  });
  res.json({ ok: true });
});

/**
 * Обмін валюти: купівля $ — гривні з каси → каса USD; продаж — навпаки.
 * Дві операції «Інші / Обмін коштів» (не в P&L), гривневий еквівалент однаковий з обох боків.
 */
financeRouter.post('/finance/cash/exchange', async (req, res) => {
  const b = z
    .object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Вкажіть дату.'),
      direction: z.enum(['buy', 'sell']),
      account: z.enum(ACCOUNTS),
      usd: z.number().positive('Вкажіть суму в доларах.').max(100_000_000),
      rate: z.number().positive('Вкажіть курс більше 0.').max(10_000),
      note: z.string().trim().max(1000).default(''),
    })
    .parse(req.body);
  const u = me(req);
  const usdAmt = Math.round(b.usd * 100) / 100;
  const rate = Math.round(b.rate * 10000) / 10000;
  const uah = Math.round(usdAmt * rate * 100) / 100;
  const buy = b.direction === 'buy';
  const r = String(rate).replace('.', ',');
  const note = [buy ? `Купівля ${usdFmt(usdAmt)} за курсом ${r}` : `Продаж ${usdFmt(usdAmt)} за курсом ${r}`, b.note].filter(Boolean).join(' · ');
  await tx(async (c) => {
    const ins = (type: string, account: string, sum: number, usdV: number | null, rateV: number | null) =>
      c.query(
        `INSERT INTO cash_ops (date, type, cat, obj, counterparty, note, account, sum, usd, rate, created_by) VALUES ($1,$2,'Інші','Обмін коштів','VUDO',$3,$4,$5,$6,$7,$8)`,
        [b.date, type, note, account, sum, usdV, rateV, u.id],
      );
    // гривнева каса
    await ins(buy ? 'Витрата' : 'Дохід', b.account, buy ? -uah : uah, null, null);
    // каса USD
    await ins(buy ? 'Дохід' : 'Витрата', USD_ACCOUNT, buy ? uah : -uah, buy ? usdAmt : -usdAmt, rate);
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `Облік: обмін валюти — ${note}; ${b.account} ${money(buy ? -uah : uah)}` });
  });
  res.status(201).json({ ok: true, uah });
});

/* ---------- 10.8 Статейник ---------- */

financeRouter.get('/finance/articles', async (_req, res) => {
  const arts = (await loadArticles(pool)).filter((a) => !a.hidden);
  const ops = await pool.query<{ type: string; cat: string; obj: string }>('SELECT type, cat, obj FROM cash_ops');
  res.json(
    arts.map((a) => ({
      ...a,
      ops: ops.rows.filter((e) => findArticle(arts, e.type, e.cat, e.obj)?.id === a.id).length,
    })),
  );
});

/** Поля без значень за замовчуванням — щоб часткове оновлення (PATCH) не скидало незмінені поля. */
const artFields = z.object({
  type: z.enum(ART_TYPES),
  cat: z.string().trim().max(100),
  obj: z.string().trim().max(200),
  defaultCp: z.string().trim().max(200),
  line: z.enum(PNL_LINES.map((l) => l[0]) as [string, ...string[]]),
  toOrder: z.boolean(),
});
const artSchema = artFields.extend({
  obj: artFields.shape.obj.default(''),
  defaultCp: artFields.shape.defaultCp.default(''),
  toOrder: artFields.shape.toOrder.default(false),
});

const uniqueArt = (e: unknown): never => {
  if ((e as { constraint?: string }).constraint === 'articles_uniq') throw badRequest('Така стаття / підстаття / об\'єкт уже є.');
  throw e;
};

financeRouter.post('/finance/articles', async (req, res) => {
  const b = artSchema.parse(req.body);
  if (b.type === 'Дохід' || b.type === 'Витрата') if (!b.cat) throw badRequest('Вкажіть підстаттю.', 'cat');
  const u = me(req);
  await tx(async (c) => {
    await c.query(`INSERT INTO articles (type, cat, obj, default_cp, line, to_order) VALUES ($1,$2,$3,$4,$5,$6)`, [
      b.type, b.cat, b.obj, b.defaultCp, b.line, b.toOrder,
    ]);
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `Статейник: додано ${opLabel(b)}${b.obj ? `/${b.obj}` : ''} → ${lineLabel(b.line)}` });
  }).catch(uniqueArt);
  res.status(201).json({ ok: true });
});

/** Зміна рядка одразу переносить усі такі операції (P&L рахується за статейником); перейменування підстатті записані операції не змінює. */
financeRouter.patch('/finance/articles/:id', async (req, res) => {
  const id = Number(req.params.id);
  const b = artFields.omit({ type: true }).partial().extend({ hidden: z.boolean().optional() }).parse(req.body);
  const u = me(req);
  await tx(async (c) => {
    const r = await c.query<{ type: string; cat: string; obj: string; default_cp: string; line: string; to_order: boolean; hidden: boolean }>(
      'SELECT type, cat, obj, default_cp, line, to_order, hidden FROM articles WHERE id = $1 FOR UPDATE',
      [id],
    );
    const a = r.rows[0];
    if (!a) throw notFound('Статтю не знайдено.');
    const n = {
      cat: b.cat ?? a.cat,
      obj: b.obj ?? a.obj,
      defaultCp: b.defaultCp ?? a.default_cp,
      line: b.line ?? a.line,
      toOrder: b.toOrder ?? a.to_order,
      hidden: b.hidden ?? a.hidden,
    };
    await c.query('UPDATE articles SET cat=$2, obj=$3, default_cp=$4, line=$5, to_order=$6, hidden=$7 WHERE id = $1', [
      id, n.cat, n.obj, n.defaultCp, n.line, n.toOrder, n.hidden,
    ]);
    const ch = [
      diffLine('підстаття', a.cat, n.cat),
      diffLine("об'єкт", a.obj, n.obj),
      diffLine('контрагент', a.default_cp, n.defaultCp),
      diffLine('рядок P&L', lineLabel(a.line), lineLabel(n.line)),
      a.to_order !== n.toOrder ? `до замовлення: ${n.toOrder ? 'так' : 'ні'}` : null,
      n.hidden && !a.hidden ? 'приховано' : null,
    ].filter(Boolean);
    if (ch.length) {
      await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `Статейник: ${opLabel(a)}${a.obj ? `/${a.obj}` : ''} — ${ch.join('; ')}` });
    }
  }).catch(uniqueArt);
  res.json({ ok: true });
});

/* ---------- 5.4 Вкладка «Витрати» замовлення ---------- */

financeRouter.get('/finance/orders/:id/costs', async (req, res) => {
  const id = Number(req.params.id);
  const o = await fetchOrder(pool, id);
  if (!o) throw notFound('Замовлення не знайдено.');
  const s0 = await getSettings(pool);
  const info = await opexInfo(pool, s0);
  const s = { ...s0, opexPct: info.pct };
  const { calc } = compute(o, s);
  const f = await orderFacts(pool, id);
  const figures = ownerFigures(o, calc, s, f);
  res.json({
    fact: f.fact,
    materials: f.materials,
    collab: f.collab,
    byCat: f.byCat,
    plan: calc.cost,
    left: Math.round((calc.cost - f.materials) * 100) / 100,
    opex: o.opex,
    opexPct: s.opexPct,
    opexAutoValue: Math.round((calc.price * s.opexPct) / 100),
    price: calc.price,
    figures,
    rows: f.rows,
  });
});

financeRouter.patch('/finance/orders/:id/opex', async (req, res) => {
  const id = Number(req.params.id);
  const { opex } = z.object({ opex: z.number().min(0).max(1_000_000_000).nullable() }).parse(req.body);
  const u = me(req);
  await tx(async (c) => {
    const o = await fetchOrder(c, id, true);
    if (!o) throw notFound('Замовлення не знайдено.');
    if ((o.opex ?? null) === opex) return;
    await c.query('UPDATE orders SET opex = $2 WHERE id = $1', [id, opex]);
    await writeLog(c, {
      userId: u.id,
      orderId: id,
      folder: 'fin',
      finScope: 'report',
      text: `Постійні витрати замовлення: ${o.opex == null ? 'авто' : money(o.opex)} → ${opex == null ? 'авто' : money(opex)}`,
    });
  });
  res.json({ ok: true });
});

/* ---------- 10.2 P&L ---------- */

/**
 * Майбутні витрати за місяцями:
 *  - paid — уже сплачено: витрати обліку, що входять у P&L;
 *  - unpaid — ще не закрито: залишки рахунків до оплати (за місяцем строку; без строку — поточний місяць)
 *    + несплачена частина активних щомісячних / щотижневих постійних витрат (поточний і наступні місяці).
 * Реєстр платежів сюди не входить — це ті самі рахунки, передані бухгалтеру.
 */
async function futureCosts(db: pg.Pool, months: string[], rows: { date: string; type: string; line: string; sum: number }[], today: string) {
  const cur = today.slice(0, 7);
  const out: Record<string, { paid: number; unpaid: number }> = Object.fromEntries(months.map((m) => [m, { paid: 0, unpaid: 0 }]));
  for (const r of rows) if (r.type === 'Витрата' && r.line !== 'none') out[r.date.slice(0, 7)]!.paid -= r.sum;
  const bills = await db.query<{ month: string; unpaid: number }>(
    `SELECT coalesce(to_char(p.due_date, 'YYYY-MM'), $1) AS month,
            sum(greatest(p.amount - coalesce((SELECT sum(x.sum) FROM payable_payments x WHERE x.payable_id = p.id), 0), 0))::numeric AS unpaid
       FROM payables p WHERE p.kind = 'bill' AND NOT p.cancelled GROUP BY 1`,
    [cur],
  );
  for (const b of bills.rows) if (out[b.month]) out[b.month]!.unpaid += b.unpaid;
  const fixed = await db.query<{ id: number; amount: number; period: string }>(`SELECT id, amount, period FROM fixed_costs WHERE active AND period IN ('month', 'week')`);
  const paid = await db.query<{ id: number; month: string; s: number }>(
    `SELECT fixed_id AS id, to_char(date, 'YYYY-MM') AS month, -sum(sum)::numeric AS s FROM cash_ops WHERE fixed_id IS NOT NULL GROUP BY 1, 2`,
  );
  for (const m of months) {
    if (m < cur) continue;
    for (const f of fixed.rows) out[m]!.unpaid += Math.max(0, perMonth(f.amount, f.period) - (paid.rows.find((x) => x.id === f.id && x.month === m)?.s ?? 0));
  }
  for (const x of Object.values(out)) {
    x.paid = Math.round(x.paid * 100) / 100;
    x.unpaid = Math.round(x.unpaid * 100) / 100;
  }
  return out;
}

financeRouter.get('/finance/pnl', async (req, res) => {
  const today = kyivToday();
  const year = z.coerce.number().int().min(2000).max(2100).default(Number(today.slice(0, 4))).parse(req.query.year);
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  // (17) Факт рядка за місяць = Σ операцій місяця з цим рядком (оплати клієнтів включно)
  const rows = await cashRows(pool, { from: `${year}-01-01`, to: `${year}-12-31` });
  const fact: Record<string, Record<string, number>> = Object.fromEntries(months.map((m) => [m, { net: 0 }]));
  for (const r of rows) {
    const f = fact[r.date.slice(0, 7)]!;
    f[r.line] = Math.round(((f[r.line] ?? 0) + r.sum) * 100) / 100;
    f.net = Math.round((f.net! + r.sum) * 100) / 100;
  }
  const future = await futureCosts(pool, months, rows, today);
  // Місяці з фактом із файлу замовника: рядки і потік — з файлу
  const fixed = await pool.query<{ month: string; note: string; at: Date }>('SELECT month, note, created_at AS at FROM pnl_fixed WHERE month LIKE $1 ORDER BY month', [`${year}-%`]);
  const manual = await pool.query<{ month: string; line: string; kind: 'plan' | 'fact'; amount: number }>(
    'SELECT month, line, kind, amount FROM pnl_fact WHERE month LIKE $1 OR month = $2',
    [`${year}-%`, BEFORE_MONTH],
  );
  for (const { month, at } of fixed.rows) {
    const f: Record<string, number> = { net: 0 };
    for (const x of manual.rows.filter((r) => r.month === month)) {
      f[x.line] = x.amount;
      f.net = Math.round((f.net! + x.amount) * 100) / 100;
    }
    // + операції, внесені в систему вже після імпорту файлу (їх у файлі немає). Перекази «не в P&L» не додаються.
    for (const r of rows) {
      if (r.date.slice(0, 7) !== month || r.imported || r.line === 'none' || new Date(r.createdAt) <= at) continue;
      f[r.line] = Math.round(((f[r.line] ?? 0) + r.sum) * 100) / 100;
      f.net = Math.round((f.net! + r.sum) * 100) / 100;
    }
    fact[month] = f;
    const spent = (['orderCost', ...OPEX_LINES] as string[]).reduce((t, l) => t - Math.min(0, f[l] ?? 0), 0);
    future[month]!.paid = Math.round(spent * 100) / 100;
  }
  // Колонка «До» — у першому році з файлу
  const firstFixed = (await pool.query<{ m: string | null }>('SELECT min(month) AS m FROM pnl_fixed')).rows[0]!.m;
  const pick = (kind: string) => Object.fromEntries(manual.rows.filter((r) => r.month === BEFORE_MONTH && r.kind === kind).map((r) => [r.line, r.amount]));
  const before0 = firstFixed?.startsWith(String(year)) ? { plan: pick('plan'), fact: pick('fact') } : null;
  const notes = await pool.query<{ month: string; line: string; text: string }>('SELECT month, line, text FROM pnl_notes WHERE month LIKE $1', [`${year}-%`]);
  // (20) Залишок = Σ усіх операцій до кінця місяця: стартовий — усе до 1 січня
  const fixedBefore = await pool.query<{ month: string; s: number; at: Date }>(
    `SELECT f.month, f.created_at AS at, coalesce((SELECT sum(x.amount) FROM pnl_fact x WHERE x.month = f.month), 0)::numeric AS s FROM pnl_fixed f WHERE f.month < $1`,
    [`${year}-01`],
  );
  const fixedAt = new Map(fixedBefore.rows.map((x) => [x.month, x.at]));
  // У місяцях з фактом із файлу — лише операції, внесені після імпорту (як і в самому P&L)
  const counted = (r: CashRow) => {
    const at = fixedAt.get(r.date.slice(0, 7));
    return !at || (!r.imported && r.line !== 'none' && new Date(r.createdAt) > at);
  };
  const before =
    (await cashRows(pool, { to: `${year - 1}-12-31` })).filter(counted).reduce((s, r) => s + r.sum, 0) +
    fixedBefore.rows.reduce((t, x) => t + x.s, 0);
  const plan = await pool.query<{ month: string; line: string; amount: number }>(
    'SELECT month, line, amount FROM pnl_plan WHERE month LIKE $1',
    [`${year}-%`],
  );
  const planBy: Record<string, Record<string, number>> = Object.fromEntries(months.map((m) => [m, {}]));
  const futureClosed: Record<string, number> = {};
  for (const p of plan.rows) {
    if (p.line === FUTURE_CLOSED) futureClosed[p.month] = p.amount;
    else planBy[p.month]![p.line] = p.amount;
  }
  // Суми факту, вписані вручну, замінюють пораховані (рядок «Витрати на замовлення» — як показано на екрані, без закритих майбутніх витрат).
  // Грошовий потік і залишок лишаються з обліку.
  const ov = await pool.query<{ month: string; line: string; amount: number }>('SELECT month, line, amount FROM pnl_override WHERE month LIKE $1', [`${year}-%`]);
  const overrides: { month: string; line: string; amount: number; computed: number | null }[] = [];
  for (const o of ov.rows) {
    const f = fact[o.month]!;
    const closed = o.line === 'orderCost' ? (futureClosed[o.month] ?? 0) : 0;
    const computed = f[o.line] == null ? null : Math.round((f[o.line]! + closed) * 100) / 100;
    overrides.push({ ...o, computed });
    f[o.line] = Math.round((o.amount - closed) * 100) / 100;
  }
  const years = await pool.query<{ y: number }>(
    `SELECT DISTINCT y FROM (
       SELECT extract(year FROM date)::int AS y FROM cash_ops UNION SELECT extract(year FROM date)::int FROM payments
       UNION SELECT left(month, 4)::int FROM pnl_plan) x ORDER BY y`,
  );
  res.json({
    year,
    months,
    fact,
    plan: planBy,
    future,
    futureClosed,
    overrides,
    custom: await customLines(pool),
    fixed: fixed.rows.map(({ month, note }) => ({ month, note })),
    before: before0,
    notes: notes.rows,
    opening: Math.round(before * 100) / 100,
    years: [...new Set([...years.rows.map((x) => x.y), Number(today.slice(0, 4))])].sort(),
    today,
  });
});

/* ---------- Свої статті P&L ---------- */

async function customLines(db: pg.Pool | pg.PoolClient): Promise<CustomLine[]> {
  const r = await db.query<{ id: number; name: string; section: 'opex' | 'invest'; kind: 'out' | 'in' }>(
    'SELECT id::int AS id, name, section, kind FROM pnl_custom_lines ORDER BY id',
  );
  return r.rows.map((x) => ({ ...x, key: customKey(x.id) }));
}

/** Рядок P&L з запиту: стандартний або своя стаття ('u<id>', має існувати). */
const lineKey = (extra: string[] = []) =>
  z.string().refine((l) => isCustomKey(l) || [...extra, ...PNL_LINES.map((x) => x[0] as string).filter((x) => x !== 'none')].includes(l), 'Невідомий рядок P&L.');

async function customOf(c: pg.PoolClient, line: string): Promise<CustomLine | null> {
  if (!isCustomKey(line)) return null;
  const x = (await customLines(c)).find((l) => l.key === line);
  if (!x) throw notFound('Статтю не знайдено — можливо, її вже видалено.');
  return x;
}

const customSchema = z.object({
  name: z.string().trim().min(1, 'Вкажіть назву статті.').max(100),
  section: z.enum(['opex', 'invest']),
  kind: z.enum(['out', 'in']),
});
const SECTION_LABEL = { opex: 'операційна', invest: 'інвестиційна' } as const;
const KIND_LABEL = { out: 'витрата', in: 'надходження' } as const;

financeRouter.post('/finance/pnl/lines', async (req, res) => {
  const b = customSchema.parse(req.body);
  const u = me(req);
  const line = await tx(async (c) => {
    const r = await c.query<{ id: number }>('INSERT INTO pnl_custom_lines (name, section, kind, created_by) VALUES ($1, $2, $3, $4) RETURNING id::int AS id', [
      b.name, b.section, b.kind, u.id,
    ]);
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `P&L: додано статтю «${b.name}» (${SECTION_LABEL[b.section]}, ${KIND_LABEL[b.kind]})` });
    return { id: r.rows[0]!.id, key: customKey(r.rows[0]!.id), ...b };
  });
  res.status(201).json(line);
});

financeRouter.patch('/finance/pnl/lines/:id', async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const b = customSchema.pick({ name: true }).parse(req.body);
  const u = me(req);
  await tx(async (c) => {
    const cur = await customOf(c, customKey(id));
    if (cur!.name === b.name) return;
    await c.query('UPDATE pnl_custom_lines SET name = $2 WHERE id = $1', [id, b.name]);
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `P&L: стаття «${cur!.name}» → «${b.name}»` });
  });
  res.json({ ok: true });
});

/** Видалити свою статтю разом з її планом, фактом і примітками. */
financeRouter.delete('/finance/pnl/lines/:id', async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const u = me(req);
  await tx(async (c) => {
    const cur = await customOf(c, customKey(id));
    for (const t of ['pnl_plan', 'pnl_override', 'pnl_notes']) await c.query(`DELETE FROM ${t} WHERE line = $1`, [cur!.key]);
    await c.query('DELETE FROM pnl_custom_lines WHERE id = $1', [id]);
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `P&L: видалено статтю «${cur!.name}» з усіма сумами` });
  });
  res.json({ ok: true });
});

financeRouter.put('/finance/pnl/plan', async (req, res) => {
  const b = z
    .object({
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      line: lineKey([FUTURE_CLOSED]),
      amount: z.number().min(-1_000_000_000).max(1_000_000_000).nullable(),
    })
    .parse(req.body);
  if (b.line === FUTURE_CLOSED && b.amount != null && b.amount < 0) throw badRequest('Вкажіть суму без мінуса.');
  const u = me(req);
  await tx(async (c) => {
    const cl = await customOf(c, b.line);
    // свої статті: план зберігається без знака, як і у стандартних витратах
    if (cl && b.amount != null) b.amount = Math.abs(b.amount);
    const r = await c.query<{ amount: number }>('SELECT amount FROM pnl_plan WHERE month = $1 AND line = $2 FOR UPDATE', [b.month, b.line]);
    const old = r.rows[0]?.amount ?? null;
    if (old === b.amount) return;
    if (b.amount == null) await c.query('DELETE FROM pnl_plan WHERE month = $1 AND line = $2', [b.month, b.line]);
    else {
      await c.query(
        `INSERT INTO pnl_plan (month, line, amount, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (month, line) DO UPDATE SET amount = EXCLUDED.amount, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [b.month, b.line, b.amount, u.id],
      );
    }
    const v = (x: number | null) => (x == null ? '—' : money(x));
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `${b.line === FUTURE_CLOSED ? `P&L ${b.month} · ${FUTURE_CLOSED_LABEL}` : `P&L план ${b.month} · ${cl ? cl.name : lineLabel(b.line)}`}: ${v(old)} → ${v(b.amount)}` });
  });
  res.json({ ok: true });
});

/** Вписати суму факту вручну (amount — як на екрані, зі знаком) або повернути пораховану (null). */
financeRouter.put('/finance/pnl/fact', async (req, res) => {
  const b = z
    .object({
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      line: lineKey(),
      amount: z.number().min(-1_000_000_000).max(1_000_000_000).nullable(),
    })
    .parse(req.body);
  const u = me(req);
  await tx(async (c) => {
    const cl = await customOf(c, b.line);
    const sign = (x: number) => (cl ? customSigned(cl.kind, x) : planSigned(b.line as PnlLine, x));
    const amount = b.amount == null ? null : Math.round(sign(b.amount) * 100) / 100;
    const r = await c.query<{ amount: number }>('SELECT amount FROM pnl_override WHERE month = $1 AND line = $2 FOR UPDATE', [b.month, b.line]);
    const old = r.rows[0]?.amount ?? null;
    if (old === amount) return;
    if (amount == null) await c.query('DELETE FROM pnl_override WHERE month = $1 AND line = $2', [b.month, b.line]);
    else
      await c.query(
        `INSERT INTO pnl_override (month, line, amount, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (month, line) DO UPDATE SET amount = EXCLUDED.amount, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [b.month, b.line, amount, u.id],
      );
    const v = (x: number | null) => (x == null ? 'пораховано' : moneyKop(x));
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `P&L факт ${b.month} · ${cl ? cl.name : lineLabel(b.line)}: ${v(old)} → ${v(amount)}` });
  });
  res.json({ ok: true });
});

/** Повернути місяцю факт з обліку замість факту з файлу. */
financeRouter.delete('/finance/pnl/fixed/:month', async (req, res) => {
  const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).parse(req.params.month);
  const u = me(req);
  await tx(async (c) => {
    const r = await c.query('DELETE FROM pnl_fixed WHERE month = $1', [month]);
    if (!r.rowCount) throw notFound('Факт цього місяця і так рахується з обліку.');
    await c.query('DELETE FROM pnl_fact WHERE month = $1', [month]);
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `P&L ${month}: факт знову рахується з обліку` });
  });
  res.json({ ok: true });
});

/* ---------- 10.7 Постійні витрати ---------- */

financeRouter.get('/finance/fixed', async (_req, res) => {
  const today = kyivToday();
  const month = today.slice(0, 7);
  const arts = await loadArticles(pool);
  const items = await pool.query<{ id: number; name: string; cat: string; obj: string; counterparty: string; amount: number; period: string; active: boolean }>(
    'SELECT id, name, cat, obj, counterparty, amount, period, active FROM fixed_costs ORDER BY pos, id',
  );
  // «Сплачено за місяць» = Σ операцій обліку з посиланням на пункт у поточному місяці
  const paid = await pool.query<{ fixedId: number; s: number }>(
    `SELECT fixed_id AS "fixedId", -sum(sum)::numeric AS s FROM cash_ops WHERE fixed_id IS NOT NULL AND to_char(date, 'YYYY-MM') = $1 GROUP BY fixed_id`,
    [month],
  );
  const info = await opexInfo(pool, await getSettings(pool));
  const rows = items.rows.map((x) => ({
    ...x,
    perMonth: Math.round(perMonth(x.amount, x.period) * 100) / 100,
    paid: paid.rows.find((p) => p.fixedId === x.id)?.s ?? 0,
    line: findArticle(arts, 'Витрата', x.cat, x.obj)?.line ?? 'none',
  }));
  const act = rows.filter((x) => x.active);
  res.json({
    month,
    rows,
    total: info.fixedTotal,
    paid: act.reduce((t, x) => t + x.paid, 0),
    due: act.filter((x) => x.period === 'month' || x.period === 'week').reduce((t, x) => t + Math.max(0, x.perMonth - x.paid), 0),
    info,
    cats: [...new Set(arts.filter((a) => !a.hidden && a.type === 'Витрата' && !a.toOrder).map((a) => a.cat))],
  });
});

const fixedSchema = z.object({
  name: z.string().trim().min(1, 'Вкажіть назву.').max(200),
  cat: z.string().trim().max(100),
  obj: z.string().trim().max(200),
  counterparty: z.string().trim().max(200),
  amount: z.number().min(0).max(1_000_000_000),
  period: z.enum(FIXED_PERIODS.map((p) => p[0]) as [string, ...string[]]),
  active: z.boolean(),
});

financeRouter.post('/finance/fixed', async (req, res) => {
  const b = fixedSchema.partial({ obj: true, counterparty: true, active: true }).parse(req.body);
  const u = me(req);
  await tx(async (c) => {
    await c.query(
      `INSERT INTO fixed_costs (name, cat, obj, counterparty, amount, period, pos) VALUES ($1,$2,$3,$4,$5,$6, (SELECT coalesce(max(pos), 0) + 1 FROM fixed_costs))`,
      [b.name, b.cat, b.obj ?? '', b.counterparty ?? '', b.amount, b.period],
    );
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `Постійні витрати: додано «${b.name}», ${money(b.amount)} (${FIXED_PERIODS.find((p) => p[0] === b.period)![1]})` });
  });
  res.status(201).json({ ok: true });
});

financeRouter.patch('/finance/fixed/:id', async (req, res) => {
  const id = Number(req.params.id);
  const b = fixedSchema.partial().parse(req.body);
  const u = me(req);
  await tx(async (c) => {
    const r = await c.query<{ name: string; cat: string; obj: string; counterparty: string; amount: number; period: string; active: boolean }>(
      'SELECT name, cat, obj, counterparty, amount, period, active FROM fixed_costs WHERE id = $1 FOR UPDATE',
      [id],
    );
    const x = r.rows[0];
    if (!x) throw notFound('Пункт не знайдено.');
    const n = { ...x, ...b };
    await c.query('UPDATE fixed_costs SET name=$2, cat=$3, obj=$4, counterparty=$5, amount=$6, period=$7, active=$8 WHERE id = $1', [
      id, n.name, n.cat, n.obj, n.counterparty, n.amount, n.period, n.active,
    ]);
    const pl = (p: string) => FIXED_PERIODS.find((q) => q[0] === p)?.[1] ?? p;
    const ch = [
      diffLine('назва', x.name, n.name),
      diffLine('підстаття', x.cat, n.cat),
      diffLine("об'єкт", x.obj, n.obj),
      diffLine('сума', money(x.amount), money(n.amount)),
      diffLine('періодичність', pl(x.period), pl(n.period)),
      x.active !== n.active ? (n.active ? 'увімкнено' : 'вимкнено') : null,
    ].filter(Boolean);
    if (ch.length) await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `Постійні витрати «${x.name}»: ${ch.join('; ')}` });
  });
  res.json({ ok: true });
});

/** Видалення пункту. Сплати в обліку лишаються, лише втрачають посилання на пункт. */
financeRouter.delete('/finance/fixed/:id', async (req, res) => {
  const id = Number(req.params.id);
  const u = me(req);
  await tx(async (c) => {
    const r = await c.query<{ name: string; amount: number; period: string }>('SELECT name, amount, period FROM fixed_costs WHERE id = $1 FOR UPDATE', [id]);
    const x = r.rows[0];
    if (!x) throw notFound('Пункт не знайдено.');
    await c.query('UPDATE cash_ops SET fixed_id = NULL WHERE fixed_id = $1', [id]);
    await c.query('DELETE FROM fixed_costs WHERE id = $1', [id]);
    const pl = FIXED_PERIODS.find((q) => q[0] === x.period)?.[1] ?? x.period;
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `Постійні витрати: видалено «${x.name}», ${money(x.amount)} (${pl})` });
  });
  res.json({ ok: true });
});

/** «Перенести в план P&L на 12 міс.»: суми на місяць за рядками P&L від поточного місяця (перезаписує ці рядки плану). */
financeRouter.post('/finance/fixed/to-plan', async (req, res) => {
  const u = me(req);
  const arts = await loadArticles(pool);
  const items = await pool.query<{ cat: string; obj: string; amount: number; period: string }>('SELECT cat, obj, amount, period FROM fixed_costs WHERE active');
  const byLine = new Map<string, number>();
  for (const x of items.rows) {
    const line = findArticle(arts, 'Витрата', x.cat, x.obj)?.line ?? 'none';
    if (line === 'none') continue;
    byLine.set(line, (byLine.get(line) ?? 0) + perMonth(x.amount, x.period));
  }
  const today = kyivToday();
  const months = Array.from({ length: 12 }, (_, k) => {
    const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + k, 1));
    return d.toISOString().slice(0, 7);
  });
  await tx(async (c) => {
    for (const m of months) {
      for (const [line, v] of byLine) {
        // План витрат вводиться без мінуса (знак визначає рядок)
        const amount = Math.round(Math.abs(planSigned(line as PnlLine, v)) * 100) / 100;
        await c.query(
          `INSERT INTO pnl_plan (month, line, amount, updated_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (month, line) DO UPDATE SET amount = EXCLUDED.amount, updated_at = now(), updated_by = EXCLUDED.updated_by`,
          [m, line, amount, u.id],
        );
      }
    }
    await writeLog(c, { userId: u.id, folder: 'fin', finScope: 'report', text: `P&L план: перенесено постійні витрати на 12 міс. (${months[0]} – ${months[11]})` });
  });
  res.json({ ok: true, months: months.length, lines: byLine.size });
});

/* ---------- Імпорт обліку і плану P&L з Excel ---------- */

const xlsxUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } }).single('file');
const receiveXlsx = (req: Request, res: Response) =>
  new Promise<Buffer>((ok, bad) =>
    xlsxUpload(req, res, (err: unknown) => {
      if (err) return bad(badRequest('Не вдалося отримати файл (до 20 МБ).'));
      const f = req.file;
      if (!f) return bad(badRequest('Виберіть файл .xlsx.'));
      if (!/\.xlsx$/i.test(f.originalname)) return bad(badRequest('Потрібен файл Excel (.xlsx). З Numbers: Файл → Експортувати → Excel.'));
      ok(f.buffer);
    }),
  );

/** Імпорт обліку: колонки Дата | Стаття | Підстаття | Обєкт | Контрагент | Примітка | USD | UAH | UAH(готівка). */
financeRouter.post('/finance/cash/import', async (req, res) => {
  const u = me(req);
  const buf = await receiveXlsx(req, res);
  const wb = await loadWorkbook(buf).catch(() => {
    throw badRequest('Файл не читається як Excel (.xlsx).');
  });
  const ws = wb.worksheets.find((w) => w.name.trim() === 'Облік') ?? wb.worksheets[0]!;
  const usdRate = z.coerce.number().positive().max(10_000).optional().catch(undefined).parse(req.query.usdRate) ?? null;
  let parsed;
  try {
    parsed = parseCashSheet(ws, usdRate);
  } catch (e) {
    throw badRequest((e as Error).message);
  }
  const r = await tx(async (c) => {
    const x = await importCash(c, parsed.rows, u.id);
    await writeLog(c, {
      userId: u.id,
      folder: 'fin',
      finScope: 'report',
      text: `Облік: імпорт з файлу — додано ${x.added}, уже були ${x.duplicates}, пропущено ${parsed.skipped.length}`,
    });
    return x;
  });
  res.json({
    rows: parsed.total,
    ...r,
    skipped: parsed.skipped,
    byAccount: Object.fromEntries(ACCOUNTS.map((a) => [a, Math.round(parsed.rows.filter((x) => x.account === a).reduce((t, x) => t + x.sum, 0) * 100) / 100])),
    usd: Math.round(parsed.rows.reduce((t, x) => t + (x.usd ?? 0), 0) * 100) / 100,
  });
});

/** Імпорт плану P&L: перший стовпець — назва рядка, у заголовку — місяці. Перезаписує план цих місяців і рядків. */
financeRouter.post('/finance/pnl/import', async (req, res) => {
  const u = me(req);
  const buf = await receiveXlsx(req, res);
  const wb = await loadWorkbook(buf).catch(() => {
    throw badRequest('Файл не читається як Excel (.xlsx).');
  });
  let parsed;
  try {
    parsed = parsePnlSheet(wb.worksheets[0]!);
  } catch (e) {
    throw badRequest((e as Error).message);
  }
  await tx((c) => importPnl(c, parsed, u.id));
  res.json({ cells: parsed.cells.length, months: [...new Set(parsed.cells.map((x) => x.month))].sort() });
});
