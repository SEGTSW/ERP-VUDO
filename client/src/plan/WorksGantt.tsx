import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { STATUSES, addDays, daysBetween, fmtDate, initials, isOffice } from '@vudo/shared';
import { api } from '../api';
import { useMe } from '../session';
import type { PlanTaskFull } from '../types';
import { useDrawer } from '../orders/hooks';
import { TaskModal } from './TaskModal';

interface WorkTask extends PlanTaskFull {
  /** Дата конструктиву з картки замовлення (як у календарі обʼєктів) */
  constructiveDate: string | null;
}

type Stage = 'Конструктив' | 'Монтаж';
/** Дата з картки замовлення, до якої етап має бути готовий: конструктив — «Дата конструктиву», монтаж — «Дата монтажу». */
const dueOf = (t: WorkTask) => (t.stage === 'Монтаж' ? t.installDate : t.constructiveDate);
/**
 * Нагадування «вкажіть дні» — лише коли замовлення дійшло до відповідного статусу (і далі):
 * конструктив — від «Проєктування», монтаж — від «Монтаж». Закрито / Рекламація / Відмова — без нагадувань.
 */
const REMIND_FROM: Record<Stage, number> = { 'Конструктив': STATUSES.indexOf('Проєктування'), 'Монтаж': STATUSES.indexOf('Монтаж') };
const remindNow = (t: WorkTask) => {
  const i = (STATUSES as readonly string[]).indexOf(t.orderStatus);
  return i >= REMIND_FROM[t.stage as Stage] && t.orderStatus !== 'Закрито';
};
const dueWord = (t: WorkTask) => (t.stage === 'Монтаж' ? 'монтаж' : 'здати');

/** Шкала: 28 днів назад і 70 вперед, клітинка — 28 px. */
const PAST = 28;
const NDAYS = 98;
const DW = 28;
const MONTHS = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];

const dword = (n: number) => {
  const a = n % 10;
  const b = n % 100;
  return a === 1 && b !== 11 ? 'день' : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? 'дні' : 'днів';
};
const ddmm = (d: string | null) => (d ? fmtDate(d).slice(0, 5) : '—');

/** Планування → «Конструктив і монтаж»: діаграма цих двох етапів (адмін, менеджер, конструктор, монтажник). */
export function WorksGantt() {
  const { user } = useMe();
  const { openOrder } = useDrawer();
  const q = useQuery({ queryKey: ['plan', 'works'], queryFn: () => api.get<{ today: string; tasks: WorkTask[] }>('/plan/works'), refetchInterval: 60_000 });
  const [group, setGroup] = useState<'person' | 'order'>('person');
  // Конструктор бачить спершу конструктиви, монтажник — монтажі; офіс — усе
  const [stage, setStage] = useState<'' | Stage>(() =>
    isOffice(user) ? '' : user.roles.includes('Конструктор') && !user.roles.includes('Монтажник') ? 'Конструктив' : !user.roles.includes('Конструктор') ? 'Монтаж' : '',
  );
  const [who, setWho] = useState('');
  const [showDone, setShowDone] = useState(false);
  const [open, setOpen] = useState<WorkTask | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const data = q.data;
  const today = data?.today ?? '';
  const r0 = today ? addDays(today, -PAST) : '';
  const all = data?.tasks ?? [];
  const byId = useMemo(() => new Map(all.map((t) => [t.id, t])), [all]);

  const filtered = all.filter((t) => (!stage || t.stage === stage) && (!who || String(t.assigneeId ?? 0) === who) && (showDone || (t.orderStatus !== 'Закрито' && t.progress < 100)));
  const planned = filtered.filter((t) => t.sched.planned);
  // без днів — лише етапи, що вже «на часі» (те саме правило, що й для нагадування)
  const unplanned = filtered.filter((t) => !t.sched.planned && t.progress < 100 && remindNow(t));
  const mine = all.filter((t) => (t.assigneeId === user.id || t.team.includes(user.id)) && !t.sched.planned && t.progress < 100 && remindNow(t));

  const people = useMemo(() => {
    const m = new Map<number, string>();
    for (const t of all) if (!stage || t.stage === stage) m.set(t.assigneeId ?? 0, t.assigneeName ?? 'Без відповідального');
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'uk'));
  }, [all, stage]);

  const groups = useMemo(() => {
    const sorted = [...planned].sort((a, b) => a.sched.start.localeCompare(b.sched.start) || a.orderNum.localeCompare(b.orderNum));
    if (group === 'order') return [{ k: -1, rows: sorted }];
    const m = new Map<number, WorkTask[]>();
    for (const t of sorted) m.set(t.assigneeId ?? 0, [...(m.get(t.assigneeId ?? 0) ?? []), t]);
    return [...m.entries()].map(([k, rows]) => ({ k, rows })).sort((a, b) => (a.rows[0]!.assigneeName ?? 'я').localeCompare(b.rows[0]!.assigneeName ?? 'я', 'uk'));
  }, [planned, group]);

  // При відкритті шкала прокручена до сьогодні
  useLayoutEffect(() => {
    if (scroller.current && data) scroller.current.scrollLeft = Math.max(0, (PAST - 4) * DW);
  }, [!!data]);

  if (q.isPending) return <div className="empty">Завантаження…</div>;
  if (q.isError) return <div className="warnbox">Не вдалося завантажити план робіт. Оновіть сторінку.</div>;

  const W = `calc(var(--lw) + ${NDAYS * DW}px)`;
  const idx = (d: string) => daysBetween(r0, d);

  const mons: ReactNode[] = [];
  const days: ReactNode[] = [];
  const overlay: ReactNode[] = [];
  let lastM = '';
  for (let i = 0; i < NDAYS; i++) {
    const d = addDays(r0, i);
    const dt = new Date(`${d}T12:00:00Z`);
    const we = dt.getUTCDay() === 0 || dt.getUTCDay() === 6;
    if (d.slice(0, 7) !== lastM) {
      lastM = d.slice(0, 7);
      mons.push(
        <span key={`m${i}`} className="g-mon" style={{ left: i * DW }}>
          {MONTHS[dt.getUTCMonth()]} {dt.getUTCFullYear()}
        </span>,
      );
    }
    days.push(
      <span key={`d${i}`} className={`g-d ${we ? 'we' : ''} ${d === today ? 'td' : ''}`} style={{ left: i * DW }}>
        {dt.getUTCDate()}
      </span>,
    );
    if (we) overlay.push(<div key={`w${i}`} className="g-ov" style={{ left: `calc(var(--lw) + ${i * DW}px)` }} />);
    overlay.push(<div key={`l${i}`} className={`g-vl ${dt.getUTCDate() === 1 ? 'm1' : ''}`} style={{ left: `calc(var(--lw) + ${i * DW + DW / 2}px)` }} />);
  }
  overlay.push(<div key="today" className="g-today" style={{ left: `calc(var(--lw) + ${PAST * DW + DW / 2 - 1}px)` }} />);

  const bar = (t: WorkTask) => {
    const r = t.sched;
    const a = Math.max(0, idx(r.start));
    const endI = Math.min(NDAYS, idx(r.late ? addDays(today, 1) : r.end!));
    if (endI <= 0 || a >= NDAYS) return null;
    const w = Math.max(1, endI - a) * DW - 4;
    const pw = Math.min(100, (((t.days ?? 0) * DW * (t.progress / 100)) / w) * 100);
    const tip = `№${t.orderNum} · ${t.clientName} · ${t.stage}\n${t.assigneeName ?? '—'}\n${fmtDate(r.start)} – ${fmtDate(r.last)}, ${t.days} дн., виконано ${t.progress}%${r.late ? `\nПрострочено на ${r.lateBy} дн.` : ''}`;
    return (
      <button type="button" className={`gb ${r.done ? 'done' : r.late ? 'late' : ''}`} style={{ left: a * DW + 2, width: w }} title={tip} aria-label={tip} onClick={() => setOpen(t)}>
        <i style={{ width: `${r.done ? 100 : pw}%` }} />
      </button>
    );
  };

  const cls = (t: WorkTask) => (t.sched.done ? 'st-done' : t.sched.late ? 'st-late' : 'st-ok');

  const personHead = (rows: WorkTask[]) => {
    const f = rows[0]!;
    const load = rows.filter((t) => !t.sched.done).reduce((s, t) => s + (t.days ?? 0), 0);
    return (
      <div className="g-row grp" key={`p${f.assigneeId ?? 0}`}>
        <div className="g-left">
          <span className="av">{initials(f.assigneeName ?? '—')}</span>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {f.assigneeName ?? 'Без відповідального'}
            <br />
            <small className="muted" style={{ fontWeight: 400 }}>
              обʼєктів: {rows.length} · в роботі {load} {dword(load)}
            </small>
          </span>
        </div>
        <div className="g-track" style={{ width: NDAYS * DW }} />
      </div>
    );
  };

  const row = (t: WorkTask) => {
    const r = t.sched;
    const dd = dueOf(t);
    const due = dd ? idx(dd) : -1;
    return (
      <div className="g-row" key={t.id}>
        <div className="g-left who-row" role="button" tabIndex={0} onClick={() => setOpen(t)} onKeyDown={(e) => e.key === 'Enter' && setOpen(t)}>
          {group === 'order' && <span className="av sm">{initials(t.assigneeName ?? '—')}</span>}
          <span className="wr">
            <span className={`t1 ${cls(t)}`}>
              <button
                type="button"
                className="lnk"
                title="Відкрити замовлення"
                onClick={(e) => {
                  e.stopPropagation();
                  openOrder(t.orderId);
                }}
              >
                №{t.orderNum}
              </button>{' '}
              · {t.clientName}
              {group === 'order' && <span className="muted" style={{ fontWeight: 400 }}> · {t.assigneeName ?? 'без відповідального'}</span>}
            </span>
            <span className="t2">
              {[t.address, t.itemNames.join(', ')].filter(Boolean).join(' · ') || 'вироби ще не додано'}
            </span>
            <span className="t2">
              <span className={`chip ${t.stage === 'Монтаж' ? 'st-mont' : 'st-constr'}`}>{t.stage}</span> {t.days} {dword(t.days ?? 0)} · {ddmm(r.start)}–{ddmm(r.last)}
              {r.done ? ' · готово' : t.progress ? ` · ${t.progress}%` : ''}
              {dd ? ` · ${dueWord(t)} ${t.stage === 'Монтаж' ? '' : 'до '}${ddmm(dd)}` : ''}
              {r.late && <b className="st-late"> · +{r.lateBy}</b>}
            </span>
          </span>
        </div>
        <div className="g-track mid" style={{ width: NDAYS * DW }}>
          {bar(t)}
          {due >= 0 && due < NDAYS && (
            <span title={`${t.stage === 'Монтаж' ? 'Дата монтажу' : 'Дата конструктиву'} із замовлення: ${fmtDate(dd)}`} className="dia" style={{ left: due * DW + 8 }} />
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {!!mine.length && (
        <div className="mine">
          <b>Вкажіть, скільки днів займуть ваші етапи ({mine.length}):</b>
          {mine.map((t) => (
            <button key={t.id} type="button" className="btn sm pri" onClick={() => setOpen(t)}>
              №{t.orderNum} · {t.clientName} · {t.stage.toLowerCase()}
            </button>
          ))}
        </div>
      )}
      <div className="bar">
        <select value={group} onChange={(e) => setGroup(e.target.value as 'person' | 'order')} aria-label="Групування">
          <option value="person">Групувати: за людьми</option>
          <option value="order">Без групування (за датою)</option>
        </select>
        <select value={stage} onChange={(e) => (setStage(e.target.value as '' | Stage), setWho(''))} aria-label="Етап">
          <option value="">Конструктив і монтаж</option>
          <option value="Конструктив">Лише конструктив</option>
          <option value="Монтаж">Лише монтаж</option>
        </select>
        <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Відповідальний">
          <option value="">{stage === 'Конструктив' ? 'Усі конструктори' : stage === 'Монтаж' ? 'Усі монтажники' : 'Усі відповідальні'}</option>
          {people.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <label className="chk">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Показувати виконані
        </label>
        <span className="grow" />
        <div className="legend">
          <span>
            <b style={{ background: 'var(--g)' }} />
            за планом
          </span>
          <span>
            <b style={{ background: 'var(--r)' }} />
            прострочено
          </span>
          <span>
            <b style={{ background: 'var(--dn)' }} />
            виконано
          </span>
          <span>
            <span className="dia" style={{ position: 'static', display: 'inline-block', marginRight: 4 }} />
            дата із замовлення (конструктиву / монтажу)
          </span>
        </div>
      </div>
      {!!unplanned.length && (
        <div className="panel" style={{ padding: '4px 14px', marginBottom: 12 }}>
          <div className="muted" style={{ fontSize: 12, padding: '6px 0 2px' }}>
            Без кількості днів ({unplanned.length}) — на діаграмі їх ще немає:
          </div>
          <div className="list">
            {unplanned.map((t) => (
              <div className="li" key={t.id} style={{ cursor: 'pointer' }} role="button" tabIndex={0} onClick={() => setOpen(t)} onKeyDown={(e) => e.key === 'Enter' && setOpen(t)}>
                <div className="m">
                  №{t.orderNum} · {t.clientName} · {t.stage.toLowerCase()}
                  <small>
                    {t.assigneeName ?? 'без відповідального'}
                    {dueOf(t) ? ` · ${dueWord(t)} ${t.stage === 'Монтаж' ? '' : 'до '}${ddmm(dueOf(t))}` : ''}
                  </small>
                </div>
                <span className="btn sm">Вказати дні</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="gantt" ref={scroller}>
        <div className="g-in" style={{ width: W }}>
          <div className="g-head">
            <div className="g-left">{group === 'person' ? 'Відповідальний / обʼєкт' : 'Обʼєкт / відповідальний'}</div>
            <div className="g-days" style={{ width: NDAYS * DW }}>
              {mons}
              {days}
            </div>
          </div>
          <div className="g-body">
            {overlay}
            {groups.some((g) => g.rows.length) ? (
              groups.map((g) => [group === 'person' ? personHead(g.rows) : null, ...g.rows.map(row)])
            ) : (
              <div className="empty" style={{ position: 'sticky', left: 0, width: 'min(100%, 600px)' }}>
                Немає етапів із запланованими днями. Відповідальний вказує кількість днів у вікні етапу.
              </div>
            )}
          </div>
        </div>
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
        Етапи «Конструктив» і «Монтаж» усіх активних замовлень. Дні календарні; етап починається після попереднього, якщо дату початку не вказано вручну.
        Ромб — дата з картки замовлення: для конструктиву — «Дата конструктиву», для монтажу — «Дата монтажу». Натисніть на рядок, щоб змінити дні, початок чи % виконання; на номер — щоб відкрити замовлення.
      </p>
      {open && (
        <TaskModal
          task={open}
          prev={open.sched.prevId ? byId.get(open.sched.prevId) : null}
          title={`№${open.orderNum} · ${open.clientName}`}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
