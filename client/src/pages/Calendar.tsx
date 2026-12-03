import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CAL_KINDS, addDays, fmtDate, isOffice, kyivToday, type CalKind } from '@vudo/shared';
import { api, errorText } from '../api';
import { useMe } from '../session';
import { useDrawer } from '../orders/hooks';
import type { OrderListItem } from '../types';
import { ConfirmButton, Modal, WarnBox } from '../ui/common';
import { useToast } from '../ui/toast';

interface CalEvent {
  id: number;
  title: string;
  kind: CalKind;
  date: string;
  timeFrom: string | null;
  timeTo: string | null;
  place: string;
  note: string;
  orderId: number | null;
  orderNum: string | null;
  participants: number[];
  done: boolean;
  createdBy: number;
  authorName: string;
}

interface CalVisit {
  orderId: number;
  num: string;
  clientName: string;
  address: string | null;
  kind: 'Замір' | 'Монтаж';
  date: string;
}

interface CalBirthday {
  name: string;
  date: string;
  years: number;
  company: boolean;
}

interface CalData {
  today: string;
  birthdays: CalBirthday[];
  events: CalEvent[];
  visits: CalVisit[];
  people: { id: number; name: string }[];
  user: number | null;
}

const MONTHS = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
const WD_FULL = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', "п'ятниця", 'субота'];
const KIND_CLS: Record<string, string> = { Зустріч: 'k-meet', План: 'k-plan', Дзвінок: 'k-call', Нагадування: 'k-rem', Інше: 'k-other', Замір: 'k-visit', Монтаж: 'k-visit', bd: 'k-bd' };

const monthStart = (d: string) => `${d.slice(0, 8)}01`;
const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  const t = y * 12 + mo - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-01`;
};
/** Понеділок = 0. */
const wdIdx = (d: string) => (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
const timeLabel = (e: CalEvent) => (e.timeFrom ? (e.timeTo ? `${e.timeFrom}–${e.timeTo}` : e.timeFrom) : '');

/** Календар: зустрічі, плани, дзвінки, нагадування + заміри і монтажі з замовлень. */
export function Calendar() {
  const { user } = useMe();
  const office = isOffice(user);
  const qc = useQueryClient();
  const toast = useToast();
  const { openOrder } = useDrawer();
  const today = kyivToday();
  const [month, setMonth] = useState(monthStart(today));
  const [sel, setSel] = useState(today);
  const [who, setWho] = useState<string>(office ? '' : String(user.id));
  const [edit, setEdit] = useState<CalEvent | 'new' | null>(null);

  // Сітка: з понеділка тижня, де 1-ше число, 6 тижнів
  const gridFrom = addDays(month, -wdIdx(month));
  const gridTo = addDays(gridFrom, 41);
  const q = useQuery({
    queryKey: ['calendar', gridFrom, who],
    queryFn: () => api.get<CalData>(`/calendar?${new URLSearchParams({ from: gridFrom, to: gridTo, ...(who ? { user: who } : {}) })}`),
  });
  const d = q.data;
  const refresh = () => void qc.invalidateQueries({ queryKey: ['calendar'] });
  const done = useMutation({
    mutationFn: (e: CalEvent) => api.patch(`/calendar/${e.id}/done`, { done: !e.done }),
    onSuccess: refresh,
    onError: (e) => toast(errorText(e), true),
  });

  const evOn = (day: string) => (d?.events ?? []).filter((e) => e.date === day);
  const viOn = (day: string) => (d?.visits ?? []).filter((v) => v.date === day);
  const bdOn = (day: string) => (d?.birthdays ?? []).filter((b) => b.date === day);
  const bdText = (b: CalBirthday) => (b.company ? `День народження компанії${b.years ? ` — ${b.years} р.` : ''}` : `День народження: ${b.name}`);
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridFrom, i));
  const pick = (day: string) => {
    setSel(day);
    if (day.slice(0, 7) !== month.slice(0, 7)) setMonth(monthStart(day));
  };
  const selEv = evOn(sel);
  const selVi = viOn(sel);
  const selBd = bdOn(sel);
  const canEdit = (e: CalEvent) => office || e.createdBy === user.id;
  const pname = (id: number) => d?.people.find((p) => p.id === id)?.name ?? '?';

  return (
    <>
      <div className="bar">
        <h1 className="grow">Календар</h1>
        {office && (
          <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Чий календар">
            <option value="">Усі працівники</option>
            {(d?.people ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="btn pri" onClick={() => setEdit('new')}>
          + Подія
        </button>
      </div>
      <div className="bar day-nav">
        <button type="button" className="btn sm" aria-label="Попередній місяць" onClick={() => setMonth(shiftMonth(month, -1))}>
          ‹
        </button>
        <b style={{ minWidth: 150, textAlign: 'center' }}>
          {MONTHS[Number(month.slice(5, 7)) - 1]} {month.slice(0, 4)}
        </b>
        <button type="button" className="btn sm" aria-label="Наступний місяць" onClick={() => setMonth(shiftMonth(month, 1))}>
          ›
        </button>
        <button type="button" className="btn sm" onClick={() => (setMonth(monthStart(today)), setSel(today))}>
          Сьогодні
        </button>
      </div>
      <div className="cal-wrap">
        <div className="cal" role="grid" aria-label="Місяць">
          {WD.map((w, i) => (
            <div key={w} className={`cal-h${i >= 5 ? ' we' : ''}`}>
              {w}
            </div>
          ))}
          {days.map((day) => {
            const ev = evOn(day);
            const vi = viOn(day);
            const items = [
              ...bdOn(day).map((b) => ({ k: `b${b.name}`, cls: KIND_CLS.bd, t: `🎂 ${b.company ? 'Компанія' : b.name}`, done: false })),
              ...vi.map((v) => ({ k: `v${v.orderId}${v.kind}`, cls: KIND_CLS[v.kind], t: `${v.kind} ${v.num}`, done: false })),
              ...ev.map((e) => ({ k: `e${e.id}`, cls: KIND_CLS[e.kind], t: `${e.timeFrom ? `${e.timeFrom} ` : ''}${e.title}`, done: e.done })),
            ];
            const cls = ['cal-d', day.slice(0, 7) !== month.slice(0, 7) && 'out', day === today && 'today', day === sel && 'sel', wdIdx(day) >= 5 && 'we']
              .filter(Boolean)
              .join(' ');
            return (
              <button type="button" key={day} className={cls} onClick={() => pick(day)} onDoubleClick={() => (pick(day), setEdit('new'))} aria-label={fmtDate(day)}>
                <span className="cal-n num">{Number(day.slice(8))}</span>
                {items.slice(0, 3).map((x) => (
                  <span key={x.k} className={`cal-e ${x.cls}${x.done ? ' done' : ''}`}>
                    {x.t}
                  </span>
                ))}
                {items.length > 3 && <span className="cal-more">ще {items.length - 3}</span>}
              </button>
            );
          })}
        </div>
        <aside className="cal-day">
          <div className="bar" style={{ marginBottom: 8 }}>
            <b className="grow">
              {sel === today ? 'Сьогодні, ' : sel === addDays(today, 1) ? 'Завтра, ' : ''}
              {WD_FULL[new Date(`${sel}T12:00:00Z`).getUTCDay()]}, <span className="num">{fmtDate(sel)}</span>
            </b>
            <button type="button" className="btn sm" onClick={() => setEdit('new')}>
              + Подія
            </button>
          </div>
          {!selEv.length && !selVi.length && !selBd.length && <div className="empty">На цей день нічого немає.</div>}
          {selBd.map((b) => (
            <div key={b.name} className="cal-item k-bd">
              <div>🎂 {bdText(b)}</div>
            </div>
          ))}
          {selVi.map((v) => (
            <div key={`${v.orderId}${v.kind}`} className="cal-item k-visit">
              <div>
                <span className="cal-kind">{v.kind}</span>{' '}
                <a
                  href={`?order=${v.orderId}`}
                  onClick={(e) => {
                    e.preventDefault();
                    openOrder(v.orderId);
                  }}
                >
                  № {v.num}
                </a>{' '}
                · {v.clientName}
              </div>
              {v.address && <small className="muted">{v.address}</small>}
            </div>
          ))}
          {selEv.map((e) => (
            <div key={e.id} className={`cal-item ${KIND_CLS[e.kind]}${e.done ? ' done' : ''}`}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <input type="checkbox" checked={e.done} aria-label="Виконано" onChange={() => done.mutate(e)} style={{ marginTop: 3 }} />
                <div className="grow">
                  <div>
                    <span className="cal-kind">{e.kind}</span> {timeLabel(e) && <b className="num">{timeLabel(e)} </b>}
                    <span className="cal-title">{e.title}</span>
                  </div>
                  {e.place && <small className="muted">📍 {e.place}</small>}
                  {e.orderId && (
                    <div>
                      <small>
                        Замовлення{' '}
                        <a
                          href={`?order=${e.orderId}`}
                          onClick={(ev) => {
                            ev.preventDefault();
                            openOrder(e.orderId!);
                          }}
                        >
                          № {e.orderNum}
                        </a>
                      </small>
                    </div>
                  )}
                  {!!e.participants.length && <small className="muted">Учасники: {e.participants.map(pname).join(', ')}</small>}
                  {e.note && <div className="cal-note">{e.note}</div>}
                  <small className="muted">Додав(ла): {e.authorName}</small>
                </div>
                {canEdit(e) && (
                  <button type="button" className="mini" onClick={() => setEdit(e)}>
                    Змінити
                  </button>
                )}
              </div>
            </div>
          ))}
        </aside>
      </div>
      <div className="note" style={{ marginTop: 12 }}>
        Клікніть день, щоб побачити події; подвійний клік — нова подія на цей день. Заміри й монтажі підтягуються з замовлень (дату змінюють у замовленні).
        {office ? ' Менеджер і власник бачать календар усіх; щоб побачити чийсь — виберіть працівника.' : ' Ви бачите свої події, події, де ви учасник, і свої виїзди.'}
      </div>
      {edit && <EventModal ev={edit === 'new' ? null : edit} date={sel} people={d?.people ?? []} onClose={() => setEdit(null)} onDone={refresh} />}
    </>
  );
}

function EventModal({ ev, date, people, onClose, onDone }: { ev: CalEvent | null; date: string; people: { id: number; name: string }[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const orders = useQuery({ queryKey: ['orders', 'options-all'], queryFn: () => api.get<OrderListItem[]>('/orders') }).data ?? [];
  const [v, setV] = useState({
    title: ev?.title ?? '',
    kind: ev?.kind ?? ('Зустріч' as CalKind),
    date: ev?.date ?? date,
    timeFrom: ev?.timeFrom ?? '',
    timeTo: ev?.timeTo ?? '',
    place: ev?.place ?? '',
    note: ev?.note ?? '',
    orderId: ev?.orderId ?? null,
    participants: ev?.participants ?? [],
    done: ev?.done ?? false,
  });
  const [err, setErr] = useState('');
  const save = useMutation({
    mutationFn: () => (ev ? api.put(`/calendar/${ev.id}`, v) : api.post('/calendar', v)),
    onSuccess: () => (onDone(), toast(ev ? 'Збережено' : 'Додано'), onClose()),
    onError: (e) => setErr(errorText(e)),
  });
  const del = useMutation({
    mutationFn: () => api.del(`/calendar/${ev!.id}`),
    onSuccess: () => (onDone(), toast('Видалено'), onClose()),
    onError: (e) => setErr(errorText(e)),
  });
  const toggle = (id: number) => setV({ ...v, participants: v.participants.includes(id) ? v.participants.filter((x) => x !== id) : [...v.participants, id] });
  const orderOpts = orders.some((o) => o.id === v.orderId) || v.orderId == null ? orders : [{ id: v.orderId, num: ev?.orderNum ?? String(v.orderId), client: { name: '' } } as OrderListItem, ...orders];

  return (
    <Modal onClose={onClose} onSubmit={() => (v.title.trim() ? save.mutate() : setErr('Вкажіть назву.'))} labelledBy="cal-title">
      <h2 id="cal-title">{ev ? 'Подія' : 'Нова подія'}</h2>
      <label className="f">
        Назва *
        <input value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="напр. Зустріч з клієнтом у шоурумі" />
      </label>
      <div className="grid">
        <label className="f">
          Вид
          <select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as CalKind })}>
            {CAL_KINDS.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label className="f">
          Дата
          <input type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />
        </label>
        <label className="f">
          Час з
          <input type="time" value={v.timeFrom} onChange={(e) => setV({ ...v, timeFrom: e.target.value })} />
        </label>
        <label className="f">
          до
          <input type="time" value={v.timeTo} onChange={(e) => setV({ ...v, timeTo: e.target.value })} />
        </label>
      </div>
      <label className="f">
        Місце
        <input value={v.place} onChange={(e) => setV({ ...v, place: e.target.value })} />
      </label>
      <label className="f">
        Замовлення
        <select value={v.orderId ?? ''} onChange={(e) => setV({ ...v, orderId: e.target.value ? Number(e.target.value) : null })}>
          <option value="">— без замовлення —</option>
          {orderOpts.map((o) => (
            <option key={o.id} value={o.id}>
              № {o.num}
              {o.client?.name ? ` · ${o.client.name}` : ''}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="f cal-people">
        <legend>Учасники</legend>
        {people.map((p) => (
          <label key={p.id} className="chk">
            <input type="checkbox" checked={v.participants.includes(p.id)} onChange={() => toggle(p.id)} /> {p.name}
          </label>
        ))}
      </fieldset>
      <label className="f">
        Примітка
        <textarea rows={3} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />
      </label>
      {ev && (
        <label className="chk">
          <input type="checkbox" checked={v.done} onChange={(e) => setV({ ...v, done: e.target.checked })} /> Виконано
        </label>
      )}
      <WarnBox>{err}</WarnBox>
      <div className="act">
        {ev && (
          <ConfirmButton className="btn warn" confirmText="Видалити?" disabled={del.isPending} onConfirm={() => del.mutate()}>
            Видалити
          </ConfirmButton>
        )}
        <span className="grow" />
        <button type="button" className="btn" onClick={onClose}>
          Скасувати
        </button>
        <button type="submit" className="btn pri" disabled={save.isPending}>
          {ev ? 'Зберегти' : 'Додати'}
        </button>
      </div>
    </Modal>
  );
}
