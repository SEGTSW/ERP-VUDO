import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { REFUSAL } from '@vudo/shared';
import { config } from '../config.js';
import { pool } from '../db.js';
import { HttpError } from '../errors.js';
import { compute, fetchOrders } from '../orders/repo.js';
import { getSettings } from '../settings.js';
import { STAGES, STAGE_HINT, orderView } from './view.js';
import { linkByOrderNum } from './clientBot.js';

/**
 * Telegram Mini App «Мої замовлення»: сторінка /tg відкривається всередині Telegram,
 * а дані бере тут. Хто відкрив — знаємо з initData, підписаного Telegram ключем нашого бота.
 */

/** Перевіряє підпис initData (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app). */
export function verifyInitData(initData: string, token: string, maxAgeSec = 24 * 3600, now = Date.now()): { userId: number } | null {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  params.delete('hash');
  const check = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null;
  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || now / 1000 - authDate > maxAgeSec) return null;
  try {
    const user = JSON.parse(params.get('user') ?? '') as { id?: unknown };
    return typeof user.id === 'number' ? { userId: user.id } : null;
  } catch {
    return null;
  }
}

export const tgRouter = Router();

function whoOf(initData: string) {
  const token = config.telegramToken;
  if (!token) throw new HttpError(404, 'Бот не налаштовано.');
  const who = verifyInitData(initData, token);
  if (!who) throw new HttpError(401, 'Відкрийте сторінку з Telegram-бота.');
  return who;
}

/** Номер вручну + № замовлення (Telegram номер не підтверджує — тому №). Ті самі ліміти спроб, що й у чаті. */
tgRouter.post('/link', async (req, res) => {
  const b = z
    .object({ initData: z.string().max(10_000), phone: z.string().trim().max(30), num: z.string().trim().max(12) })
    .parse(req.body);
  const who = whoOf(b.initData);
  if (b.phone.replace(/\D/g, '').length < 10) throw new HttpError(400, 'Вкажіть номер телефону повністю, наприклад 0671234567.');
  if (!/\d/.test(b.num)) throw new HttpError(400, 'Вкажіть № замовлення.');
  // приватний чат з ботом має той самий id, що й користувач
  const r = await linkByOrderNum(pool, who.userId, who.userId, b.phone, b.num);
  if (!r.ok && r.reason === 'limit') throw new HttpError(429, 'Забагато невдалих спроб. Спробуйте за годину або поділіться номером кнопкою.');
  if (!r.ok) throw new HttpError(400, 'Не знайшли замовлення з таким телефоном і №. Перевірте дані.');
  res.json({ ok: true });
});

tgRouter.post('/orders', async (req, res) => {
  const { initData } = z.object({ initData: z.string().max(10_000) }).parse(req.body);
  const who = whoOf(initData);

  const link = await pool.query<{ clientId: number | null }>(
    'SELECT client_id AS "clientId" FROM tg_chats WHERE tg_user_id = $1 AND client_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1',
    [who.userId],
  );
  const clientId = link.rows[0]?.clientId;
  if (!clientId) {
    res.json({ linked: false });
    return;
  }
  const s = await getSettings(pool);
  const orders = (await fetchOrders(pool, `o.client_id = $1 AND NOT o.archived AND o.status <> '${REFUSAL}'`, [clientId]))
    .sort((a, b) => Number(a.status === 'Закрито') - Number(b.status === 'Закрито'))
    .slice(0, 20);
  const m = await pool.query<{ name: string; phone: string | null }>(
    `SELECT u.name, u.phone FROM orders o JOIN users u ON u.id = o.manager_id
      WHERE o.client_id = $1 AND NOT o.archived ORDER BY (o.status = 'Закрито'), o.id DESC LIMIT 1`,
    [clientId],
  );
  const mgr = m.rows[0];
  res.json({
    linked: true,
    stages: STAGES,
    hints: STAGE_HINT,
    orders: orders.map((o) => orderView(o, compute(o, s).calc)),
    manager: mgr ? { name: mgr.name.split(/\s+/)[0] ?? mgr.name, phone: mgr.phone } : null,
  });
});
