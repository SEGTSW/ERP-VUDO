/**
 * Календар: зустрічі, плани, дзвінки, нагадування + заміри і монтажі з замовлень (лише для перегляду).
 * Офіс (власник, менеджер) бачить усі події; решта — свої (автор або учасник) і свої виїзди.
 * Змінювати подію може автор або офіс.
 */
import { Router } from 'express';
import { z } from 'zod';
import { CAL_KINDS, isOffice, kyivToday } from '@vudo/shared';
import { pool } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { me, requireSection } from '../auth/middleware.js';
import { getSettings } from '../settings.js';

export const calendarRouter = Router();
calendarRouter.use('/calendar', requireSection('calendar'));

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Час у форматі ГГ:ХХ.')
  .nullable()
  .or(z.literal('').transform(() => null));

const eventSchema = z
  .object({
    title: z.string().trim().min(1, 'Вкажіть назву.').max(300),
    kind: z.enum(CAL_KINDS),
    date: day,
    timeFrom: time.default(null),
    timeTo: time.default(null),
    place: z.string().trim().max(300).default(''),
    note: z.string().trim().max(5000).default(''),
    orderId: z.number().int().positive().nullable().default(null),
    participants: z.array(z.number().int().positive()).max(50).default([]),
    done: z.boolean().default(false),
  })
  .refine((v) => !v.timeTo || (v.timeFrom && v.timeTo >= v.timeFrom), { message: 'Час «до» має бути не раніше за «з».', path: ['timeTo'] });

const COLS = `e.id, e.title, e.kind, to_char(e.date, 'YYYY-MM-DD') AS date, e.time_from AS "timeFrom", e.time_to AS "timeTo", e.place, e.note,
  e.order_id AS "orderId", o.num AS "orderNum", e.participants, e.done, e.created_by AS "createdBy", a.name AS "authorName"`;

interface EventRow {
  id: number;
  createdBy: number;
  participants: number[];
}

calendarRouter.get('/calendar', async (req, res) => {
  const q = z.object({ from: day, to: day, user: z.coerce.number().int().positive().optional() }).parse(req.query);
  if (q.from > q.to) throw badRequest('Дата «від» пізніша за «до».');
  const u = me(req);
  const office = isOffice(u);
  // Чий календар: офіс може вибрати працівника (або всіх), решта — лише свій
  const who = office ? (q.user ?? null) : u.id;
  const events = await pool.query(
    `SELECT ${COLS} FROM calendar_events e JOIN users a ON a.id = e.created_by LEFT JOIN orders o ON o.id = e.order_id
      WHERE e.date BETWEEN $1 AND $2 AND ($3::bigint IS NULL OR e.created_by = $3 OR $3 = ANY(e.participants))
      ORDER BY e.date, e.time_from NULLS FIRST, e.id`,
    [q.from, q.to, who],
  );
  // Заміри і монтажі з замовлень
  const visits = await pool.query(
    `SELECT o.id AS "orderId", o.num, cl.name AS "clientName", o.address, k.kind, to_char(k.date, 'YYYY-MM-DD') AS date, k.people
       FROM orders o JOIN clients cl ON cl.id = o.client_id
       CROSS JOIN LATERAL (VALUES ('Замір', o.measure_date, CASE WHEN o.measurer_id IS NULL THEN '{}'::bigint[] ELSE ARRAY[o.measurer_id] END),
                                  ('Монтаж', o.install_date, o.installer_ids)) AS k(kind, date, people)
      WHERE NOT o.archived AND o.status <> 'Відмова' AND k.date BETWEEN $1 AND $2
        AND ($3::bigint IS NULL OR $3 = ANY(k.people) OR ($4 AND o.manager_id = $3))
      ORDER BY k.date, o.num`,
    [q.from, q.to, who, office],
  );
  const people = (await pool.query<{ id: number; name: string; birthday: string | null }>('SELECT id, name, birthday FROM users WHERE NOT disabled ORDER BY name')).rows;
  // Дні народження (працівників і компанії) — щороку; бачать усі
  const company = (await getSettings(pool)).companyBirthday;
  const birthdays = birthdaysIn(q.from, q.to, [
    ...(company ? [{ name: 'VUDO', date: company, company: true }] : []),
    ...people.filter((p) => p.birthday).map((p) => ({ name: p.name, date: p.birthday!, company: false })),
  ]);
  res.json({ today: kyivToday(), events: events.rows, visits: visits.rows, birthdays, people: people.map(({ id, name }) => ({ id, name })), user: who });
});

/** Річниці дат у межах [from, to]: { name, date (цього року), years }. 29.02 у невисокосний рік — 28.02. */
function birthdaysIn(from: string, to: string, list: { name: string; date: string; company: boolean }[]) {
  const out: { name: string; date: string; years: number; company: boolean }[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    for (const b of list) {
      let md = b.date.slice(5);
      if (md === '02-29' && !leap) md = '02-28';
      const d = `${y}-${md}`;
      const years = y - Number(b.date.slice(0, 4));
      if (d >= from && d <= to && years >= 0) out.push({ name: b.name, date: d, years, company: b.company });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || Number(b.company) - Number(a.company) || a.name.localeCompare(b.name, 'uk'));
}

async function load(id: number) {
  const r = await pool.query<EventRow>('SELECT id, created_by AS "createdBy", participants FROM calendar_events WHERE id = $1', [id]);
  if (!r.rows[0]) throw notFound('Подію не знайдено.');
  return r.rows[0];
}

async function checkOrder(orderId: number | null) {
  if (orderId == null) return;
  const r = await pool.query('SELECT 1 FROM orders WHERE id = $1', [orderId]);
  if (!r.rowCount) throw badRequest('Замовлення не знайдено.', 'orderId');
}

calendarRouter.post('/calendar', async (req, res) => {
  const b = eventSchema.parse(req.body);
  const u = me(req);
  await checkOrder(b.orderId);
  const r = await pool.query<{ id: number }>(
    `INSERT INTO calendar_events (title, kind, date, time_from, time_to, place, note, order_id, participants, done, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [b.title, b.kind, b.date, b.timeFrom, b.timeTo, b.place, b.note, b.orderId, [...new Set(b.participants)], b.done, u.id],
  );
  res.status(201).json({ id: r.rows[0]!.id });
});

calendarRouter.put('/calendar/:id', async (req, res) => {
  const id = Number(req.params.id);
  const b = eventSchema.parse(req.body);
  const u = me(req);
  const e = await load(id);
  if (!isOffice(u) && e.createdBy !== u.id) throw forbidden('Змінювати подію може її автор або менеджер.');
  await checkOrder(b.orderId);
  await pool.query(
    `UPDATE calendar_events SET title=$2, kind=$3, date=$4, time_from=$5, time_to=$6, place=$7, note=$8, order_id=$9, participants=$10, done=$11 WHERE id = $1`,
    [id, b.title, b.kind, b.date, b.timeFrom, b.timeTo, b.place, b.note, b.orderId, [...new Set(b.participants)], b.done],
  );
  res.json({ ok: true });
});

/** Позначити виконаним — може й учасник. */
calendarRouter.patch('/calendar/:id/done', async (req, res) => {
  const id = Number(req.params.id);
  const { done } = z.object({ done: z.boolean() }).parse(req.body);
  const u = me(req);
  const e = await load(id);
  if (!isOffice(u) && e.createdBy !== u.id && !e.participants.includes(u.id)) throw forbidden();
  await pool.query('UPDATE calendar_events SET done = $2 WHERE id = $1', [id, done]);
  res.json({ ok: true });
});

calendarRouter.delete('/calendar/:id', async (req, res) => {
  const id = Number(req.params.id);
  const u = me(req);
  const e = await load(id);
  if (!isOffice(u) && e.createdBy !== u.id) throw forbidden('Видалити подію може її автор або менеджер.');
  await pool.query('DELETE FROM calendar_events WHERE id = $1', [id]);
  res.json({ ok: true });
});
