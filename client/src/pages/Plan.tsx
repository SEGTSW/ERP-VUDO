import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { canSeeWorks, daysBetween, fmtDate, monthLabel, planMonths, planStats, planYears, type PlanRowLite } from '@vudo/shared';
import { api, errorText } from '../api';
import { useSearchParams } from 'react-router';
import { useDrawer } from '../orders/hooks';
import { useMe } from '../session';
import { WorksGantt } from '../plan/WorksGantt';
import { useToast } from '../ui/toast';
import { XlButton } from '../ui/bits';

interface PlanRow extends PlanRowLite {
  client: string;
  items: string;
  constructorId: number | null;
  constructorName: string | null;
  orderNum: string | null;
  orderStatus?: string;
  /** Рядок замовлення: обʼєкт, вироби, конструктор — із замовлення; дати — ті самі, що в замовленні */
  fromOrder: boolean;
  note: string;
}

interface PlanRowsData {
  today: string;
  rows: PlanRow[];
  constructors: { id: number; name: string }[];
  canEdit: boolean;
}

type Patch = Partial<Omit<PlanRow, 'id' | 'constructorName' | 'orderNum' | 'orderId' | 'orderStatus' | 'fromOrder'>>;

const DATES = [
  ['measureDate', 'Дата заміру'],
  ['constructiveDate', 'Дата конструктиву'],
  ['kitDate', 'Дата комплектування'],
  ['installDate', 'Дата монтажу'],
] as const;

/** Місяці для ручного вибору розділу: рік назад і рік уперед від сьогодні. */
function monthOptions(today: string): string[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const out: string[] = [];
  for (let k = -12; k <= 12; k++) {
    const d = new Date(Date.UTC(y, m - 1 + k, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/** 8. Планування: два розділи — «Календар обʼєктів» і «Конструктив і монтаж» (діаграма; адмін, менеджер, конструктор, монтажник). */
export function Plan() {
  const { user } = useMe();
  const [params, setParams] = useSearchParams();
  const works = canSeeWorks(user) && params.get('view') === 'works';
  const go = (v: string | null) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (v) n.set('view', v);
      else n.delete('view');
      return n;
    }, { replace: true });
  return (
    <>
      <div className="bar">
        <h1 className="grow">Планування</h1>
        {canSeeWorks(user) && (
          <div className="seg">
            <button type="button" aria-current={!works} onClick={() => go(null)}>
              Календар обʼєктів
            </button>
            <button type="button" aria-current={works} onClick={() => go('works')}>
              Конструктив і монтаж
            </button>
          </div>
        )}
      </div>
      {works ? <WorksGantt /> : <ObjectsCalendar />}
    </>
  );
}

/** Календар обʼєктів: рядок = виріб або група виробів обʼєкта, дати етапів, розділи по місяцях. */
function ObjectsCalendar() {
  const qc = useQueryClient();
  const toast = useToast();
  const { openOrder } = useDrawer();
  const q = useQuery({ queryKey: ['plan'], queryFn: () => api.get<PlanRowsData>('/plan'), refetchInterval: 60_000 });
  const [tab, setTab] = useState<'rows' | 'months'>('rows');
  const [search, setSearch] = useState('');
  const [who, setWho] = useState('');
  const [hidePast, setHidePast] = useState(false);
  const [year, setYear] = useState<number | null>(null);

  const refresh = () => void qc.invalidateQueries({ queryKey: ['plan'] });
  const onError = (e: unknown) => {
    toast(errorText(e), true);
    refresh();
  };
  const add = useMutation({ mutationFn: (b: Patch) => api.post('/plan/rows', b), onSuccess: refresh, onError });
  const patch = useMutation({
    mutationFn: (v: { id: number; b: Patch }) => api.patch(`/plan/rows/${v.id}`, v.b),
    onSuccess: () => {
      refresh();
      // дати рядка замовлення — це дати самого замовлення
      for (const k of ['order', 'orders', 'myday', 'log']) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError,
  });
  const remove = useMutation({ mutationFn: (id: number) => api.del(`/plan/rows/${id}`), onSuccess: () => (refresh(), toast('Рядок видалено')), onError });

  const d = q.data;
  const rows = d?.rows ?? [];
  const today = d?.today ?? '';
  const curMonth = today.slice(0, 7);
  const objects = useMemo(() => [...new Set(rows.map((r) => r.object.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'uk')), [rows]);
  const clients = useMemo(() => [...new Set(rows.map((r) => r.client.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'uk')), [rows]);
  // № обʼєкта рахується по всіх рядках, а фільтр лише ховає зайве
  const groups = useMemo(() => {
    const s = search.trim().toLocaleLowerCase('uk');
    return planMonths(rows)
      .filter((g) => !hidePast || g.month === null || g.month >= curMonth)
      .map((g) => ({
        ...g,
        rows: g.rows.filter(
          (r) =>
            (!who || String(r.constructorId ?? '') === who) &&
            (!s || [r.object, r.client, r.items, r.orderNum ?? '', r.note].some((x) => x.toLocaleLowerCase('uk').includes(s))),
        ),
      }))
      .filter((g) => g.rows.length || (!search && !who));
  }, [rows, search, who, hidePast, curMonth]);

  if (q.isPending) return <div className="empty">Завантаження…</div>;
  if (q.isError || !d) return <div className="warnbox">Не вдалося завантажити планування. Оновіть сторінку.</div>;
  const edit = d.canEdit;
  const months = monthOptions(today);
  const years = planYears(rows);
  const yr = year ?? Number(today.slice(0, 4));
  const yearOpts = [...new Set([...years, Number(today.slice(0, 4))])].sort();
  const stats = planStats(rows, yr);

  const save = (r: PlanRow, b: Patch) => patch.mutate({ id: r.id, b });
  // у рядку замовлення змінюються примітка, місяць і дати (дати пишуться в саме замовлення); решта — у картці замовлення
  const can = (r: PlanRow, k: string) => edit && (!r.fromOrder || k === 'note' || DATES.some((d) => d[0] === k));
  const text = (r: PlanRow, k: 'object' | 'client' | 'items' | 'note', list?: string) =>
    can(r, k) ? (
      <input
        key={`${r.id}-${r[k]}`}
        defaultValue={r[k]}
        list={list}
        aria-label={k}
        onBlur={(e) => e.target.value.trim() !== r[k] && save(r, { [k]: e.target.value.trim() })}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    ) : (
      r[k]
    );
  const date = (r: PlanRow, k: (typeof DATES)[number][0], label: string) =>
    can(r, k) ? (
      <input
        type="date"
        key={`${r.id}-${r[k]}`}
        defaultValue={r[k] ?? ''}
        aria-label={label}
        onBlur={(e) => (e.target.value || null) !== r[k] && save(r, { [k]: e.target.value || null })}
      />
    ) : r[k] ? (
      fmtDate(r[k]!)
    ) : (
      ''
    );

  const untilInstall = (r: PlanRow) => {
    if (!r.installDate) return <td />;
    const n = daysBetween(today, r.installDate);
    if (n < 0) return <td className="pl-done" title="Дата монтажу минула">✓</td>;
    return <td className={n <= 7 ? 'pl-soon' : 'num'}>{n}</td>;
  };

  const rowView = (r: PlanRow & { objNum: number }, k: number, list: (PlanRow & { objNum: number })[]) => {
    const odd = r.objNum % 2 === 0;
    const first = k === 0 || list[k - 1]!.objNum !== r.objNum;
    return (
      <tr key={r.id} className={`${odd ? 'alt' : ''} ${first ? '' : 'same'} ${r.fromOrder ? 'ord' : ''}`}>
        <td className="num">{r.objNum}</td>
        <td className="obj">{text(r, 'object', 'pl-objects')}</td>
        <td>{text(r, 'client', 'pl-clients')}</td>
        <td className="its">{text(r, 'items')}</td>
        <td>{date(r, 'measureDate', 'Дата заміру')}</td>
        <td>
          {can(r, 'constructorId') ? (
            <select key={`${r.id}-${r.constructorId}`} value={r.constructorId ?? ''} aria-label="Конструктор" onChange={(e) => save(r, { constructorId: e.target.value ? Number(e.target.value) : null })}>
              <option value="">—</option>
              {d.constructors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : (
            (r.constructorName ?? '')
          )}
        </td>
        <td>{date(r, 'constructiveDate', 'Дата конструктиву')}</td>
        <td>{date(r, 'kitDate', 'Дата комплектування')}</td>
        <td>{date(r, 'installDate', 'Дата монтажу')}</td>
        {untilInstall(r)}
        <td>
          {r.orderId ? (
            <>
              <button type="button" className="lnk" onClick={() => openOrder(r.orderId!)} title="Відкрити замовлення — дати й вироби змінюються там">
                №{r.orderNum} ↗
              </button>
              <div className="muted" style={{ fontSize: 11 }}>
                {r.orderStatus}
              </div>
            </>
          ) : (
            <span className="muted" title="Вільний рядок — заповнюється вручну">
              вручну
            </span>
          )}
        </td>
        {edit && (
          <td>
            <select value={r.month ?? ''} aria-label="Місяць у плані" title="У якому місяці показувати рядок" onChange={(e) => save(r, { month: e.target.value || null })}>
              <option value="">авто</option>
              {[...new Set([...months, ...(r.month ? [r.month] : [])])].sort().map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </td>
        )}
        <td className="nt">{text(r, 'note')}</td>
        {edit && (
          <td className="act">
            {!r.fromOrder && (
              <>
                <button
                  type="button"
                  className="btn sm"
                  title="Ще один виріб цього обʼєкта"
                  onClick={() => add.mutate({ object: r.object, client: r.client, constructorId: r.constructorId, month: r.month })}
                >
                  ＋
                </button>
                <button type="button" className="btn sm" title="Видалити рядок" onClick={() => confirm('Видалити рядок?') && remove.mutate(r.id)}>
                  ✕
                </button>
              </>
            )}
          </td>
        )}
      </tr>
    );
  };

  const cols = edit ? 14 : 12;

  return (
    <>
      <div className="bar">
        <span className="grow" />
        <div className="seg">
          <button type="button" aria-current={tab === 'rows'} onClick={() => setTab('rows')}>
            Обʼєкти
          </button>
          <button type="button" aria-current={tab === 'months'} onClick={() => setTab('months')}>
            По місяцях
          </button>
        </div>
        <XlButton section="plan" />
      </div>

      {tab === 'rows' ? (
        <>
          <div className="bar">
            <input type="search" placeholder="Пошук: обʼєкт, замовник, вироби" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 260 }} />
            <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Конструктор">
              <option value="">Усі конструктори</option>
              {d.constructors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <label className="chk">
              <input type="checkbox" checked={hidePast} onChange={(e) => setHidePast(e.target.checked)} /> Ховати минулі місяці
            </label>
            <span className="grow" />
            {edit && (
              <button type="button" className="btn pri" onClick={() => add.mutate({})} disabled={add.isPending} title="Обʼєкт, якого немає серед замовлень">
                + Вільний рядок
              </button>
            )}
          </div>
          <datalist id="pl-objects">
            {objects.map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
          <datalist id="pl-clients">
            {clients.map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
          <div className="tbl-wrap">
            <table className="tplan">
              <thead>
                <tr>
                  <th>№</th>
                  <th>Обʼєкт / адреса</th>
                  <th>Замовник</th>
                  <th>Вироби</th>
                  <th>Дата заміру</th>
                  <th>Конструктор</th>
                  <th>Дата конструктиву</th>
                  <th>Дата комплектування</th>
                  <th>Дата монтажу</th>
                  <th title="Скільки днів до монтажу: жовте — 7 днів і менше, ✓ — дата минула">До монтажу</th>
                  <th>Замовлення</th>
                  {edit && <th>Місяць</th>}
                  <th>Примітка</th>
                  {edit && <th />}
                </tr>
              </thead>
              <tbody>
                {groups.length ? (
                  groups.map((g) => [
                    <tr key={`m${g.month}`} className={`secrow ${g.month === curMonth ? 'cur' : ''}`}>
                      <th colSpan={cols}>
                        {g.label}
                        {edit && g.month && (
                          <button type="button" className="lnk" onClick={() => add.mutate({ month: g.month })}>
                            + рядок у цей місяць
                          </button>
                        )}
                      </th>
                    </tr>,
                    ...g.rows.map((r, k) => rowView(r, k, g.rows)),
                  ])
                ) : (
                  <tr>
                    <td colSpan={cols} className="empty">
                      {rows.length ? 'Нічого не знайдено.' : 'Поки порожньо. Замовлення зʼявляться тут, щойно дійдуть до статусу «Замір» або в них проставлять дату.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
            Кожне замовлення від статусу «Замір» (або раніше — як тільки в ньому проставлено будь-яку з дат) потрапляє сюди саме: обʼєкт, замовник, вироби і конструктор беруться із замовлення. Дати заміру,
            конструктиву, комплектування й монтажу — ті самі, що в картці замовлення (вкладка «Загальне»): змінюються і тут, і там. Ще для замовлення тут —
            примітка і місяць. «Вільний рядок» — для обʼєктів поза замовленнями. Рядки з однаковою назвою обʼєкта мають один номер. Рядок стоїть у
            місяці дати монтажу (поки її немає — останньої відомої дати), або в місяці, вибраному вручну.
          </p>
        </>
      ) : (
        <>
          <div className="bar">
            <label>
              Рік:{' '}
              <select value={yr} onChange={(e) => setYear(Number(e.target.value))}>
                {yearOpts.map((y) => (
                  <option key={y}>{y}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="tbl-wrap">
            <table className="tplan-m">
              <thead>
                <tr>
                  <th>Місяць</th>
                  <th>Нових обʼєктів</th>
                  <th>Замірів</th>
                  <th>Конструктивів</th>
                  <th>Комплектувань</th>
                  <th>Монтажів</th>
                </tr>
              </thead>
              <tbody>
                {stats.map((s, i) => (
                  <tr key={s.month} className={i === 12 ? 'tot' : s.month === curMonth ? 'cur' : ''}>
                    <td>{s.label}</td>
                    {([s.newObjects, s.measure, s.constructive, s.kit, s.install] as number[]).map((n, j) => (
                      <td key={j} className="num">
                        {n || (i === 12 ? 0 : '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
            Кількості — за датами етапів, по рядках. Новий обʼєкт рахується в місяці його першого заміру.
          </p>
        </>
      )}
    </>
  );
}
