/**
 * Облік руху коштів (ТЗ 10.1): ручні операції + автоматичні рядки з оплат клієнтів
 * (і з виплат дизайнерам — з наступною частиною). Рядок P&L кожної операції — зі статейника.
 */
import { ACCOUNTS, METHOD_ACCOUNT, USD_ACCOUNT, lineFor, type Account, type CashAccount, type ArticleRule, type PnlLine } from '@vudo/shared';
import type { Db } from '../db.js';

export interface Article extends ArticleRule {
  id: number;
  defaultCp: string;
  toOrder: boolean;
  hidden: boolean;
}

export async function loadArticles(db: Db): Promise<Article[]> {
  const r = await db.query<Article>(
    `SELECT id, type, cat, obj, default_cp AS "defaultCp", line, to_order AS "toOrder", hidden FROM articles ORDER BY id`,
  );
  return r.rows;
}

export interface CashRow {
  /** «c12» — ручна операція, «p7» — оплата клієнта (не редагується тут) */
  key: string;
  opId: number | null;
  date: string;
  type: string;
  cat: string;
  obj: string;
  orderId: number | null;
  counterparty: string;
  note: string;
  account: CashAccount;
  /** Гривні (для USD — еквівалент за курсом) */
  sum: number;
  /** Каса USD: сума в доларах і курс */
  usd: number | null;
  rate: number | null;
  line: PnlLine;
  derived: null | 'оплата' | 'дизайнер';
  updatedAt: string | null;
  updatedByName: string | null;
  /** Коли внесено в систему; imported — операцію завантажено з файлу обліку */
  createdAt: string;
  imported: boolean;
}

/** SQL: спосіб оплати → каса. */
const accountSql = (col: string) =>
  `CASE ${col} ${Object.entries(METHOD_ACCOUNT).map(([m, a]) => `WHEN '${m}' THEN '${a}'`).join(' ')} END`;

/** Усі рядки обліку (новіші вгорі). where — умова на дату для обох джерел (alias x.date). */
export async function cashRows(db: Db, opts: { orderId?: number; from?: string; to?: string } = {}): Promise<CashRow[]> {
  const arts = await loadArticles(db);
  const p: unknown[] = [opts.orderId ?? null, opts.from ?? null, opts.to ?? null];
  const r = await db.query<Omit<CashRow, 'line'>>(
    `SELECT * FROM (
       SELECT 'c' || c.id AS key, c.id AS "opId", c.date, c.type, c.cat, c.obj, c.order_id AS "orderId", c.counterparty,
              c.note, c.account, c.sum, c.usd, c.rate, NULL AS derived, c.updated_at AS "updatedAt", u.name AS "updatedByName", c.id AS ord,
              c.created_at AS "createdAt", c.source = 'import' AS imported
         FROM cash_ops c LEFT JOIN users u ON u.id = c.updated_by
       UNION ALL
       SELECT 'p' || p.id, NULL, p.date,
              CASE WHEN p.type = 'повернення' THEN 'Витрата' ELSE 'Дохід' END, 'Замовлення',
              '№' || o.num || ' · ' || cl.name, o.id, 'Замовник',
              p.type || CASE WHEN coalesce(p.comment, '') <> '' THEN ' · ' || p.comment ELSE '' END,
              ${accountSql('p.method')},
              CASE WHEN p.type = 'повернення' THEN -p.sum ELSE p.sum END, NULL, NULL,
              'оплата', NULL, NULL, p.id, p.created_at, false
         FROM payments p JOIN orders o ON o.id = p.order_id JOIN clients cl ON cl.id = o.client_id
       UNION ALL
       SELECT 'd' || d.id, NULL, d.date, 'Витрата', 'Співпраці', 'Виплата', NULL,
              dc.name || CASE WHEN coalesce(dc.company, '') <> '' THEN ' · ' || dc.company ELSE '' END,
              'бонус дизайнеру' || CASE WHEN coalesce(d.comment, '') <> '' THEN ' · ' || d.comment ELSE '' END,
              ${accountSql('d.method')}, -d.sum, NULL, NULL, 'дизайнер', NULL, NULL, d.id, d.created_at, false
         FROM designer_payouts d JOIN clients dc ON dc.id = d.designer_id
     ) x
     WHERE ($1::bigint IS NULL OR x."orderId" = $1) AND ($2::date IS NULL OR x.date >= $2) AND ($3::date IS NULL OR x.date <= $3)
     ORDER BY x.date DESC, x.ord DESC`,
    p,
  );
  return r.rows.map((x) => ({ ...x, line: lineFor(arts, x.type, x.cat, x.obj) }));
}

/** Залишки за весь час: по кожній гривневій касі й разом (без валюти); USD — окремо, у доларах і в гривневому еквіваленті. */
export async function balances(db: Db) {
  const u = await db.query<{ usd: number | null; uah: number | null }>(
    `SELECT sum(usd)::numeric AS usd, sum(sum)::numeric AS uah FROM cash_ops WHERE account = $1`,
    [USD_ACCOUNT],
  );
  const r = await db.query<{ account: string; s: number }>(
    `SELECT account, sum(s)::numeric AS s FROM (
       SELECT account, sum AS s FROM cash_ops WHERE account <> '${USD_ACCOUNT}'
       UNION ALL
       SELECT ${accountSql('method')},
              CASE WHEN type = 'повернення' THEN -sum ELSE sum END FROM payments
       UNION ALL
       SELECT ${accountSql('method')}, -sum FROM designer_payouts
     ) x GROUP BY account`,
  );
  const by = Object.fromEntries(ACCOUNTS.map((a) => [a, r.rows.find((x) => x.account === a)?.s ?? 0])) as Record<Account, number>;
  return {
    by,
    total: Math.round(ACCOUNTS.reduce((t, a) => t + by[a], 0) * 100) / 100,
    usd: { usd: u.rows[0]?.usd ?? 0, uah: u.rows[0]?.uah ?? 0 },
  };
}

/**
 * Фактичні витрати замовлення (ТЗ 14, п. 12): усі витрати обліку з прив'язкою до замовлення;
 * «матеріали» — усе, крім рядка P&L «Співпраці»; «співпраці» — рядок «Співпраці».
 */
export async function orderFacts(db: Db, orderId: number) {
  const rows = (await cashRows(db, { orderId })).filter((r) => r.derived == null);
  let fact = 0;
  let materials = 0;
  let collab = 0;
  const byCat = new Map<string, number>();
  for (const r of rows) {
    if (r.sum >= 0) continue;
    const v = -r.sum;
    fact += v;
    if (r.line === 'collab') collab += v;
    else materials += v;
    byCat.set(r.cat || '—', (byCat.get(r.cat || '—') ?? 0) + v);
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return { rows, fact: round(fact), materials: round(materials), collab: round(collab), byCat: [...byCat.entries()].map(([cat, sum]) => ({ cat, sum: round(sum) })) };
}
