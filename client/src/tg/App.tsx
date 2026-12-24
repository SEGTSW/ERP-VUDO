import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { money } from '@vudo/shared';
import { DEMO } from './demo';

/* ---------- Telegram WebApp (мінімальні типи) ---------- */

interface TgWebApp {
  initData: string;
  colorScheme: 'light' | 'dark';
  ready(): void;
  expand(): void;
  setHeaderColor(c: string): void;
  setBackgroundColor(c: string): void;
  onEvent(e: 'themeChanged', cb: () => void): void;
  requestContact?(cb: (ok: boolean) => void): void;
  HapticFeedback?: { impactOccurred(s: 'light' | 'medium'): void; selectionChanged(): void };
}
const tg = (window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp;

/* ---------- Дані ---------- */

export interface OrderView {
  id: number;
  num: string;
  title: string;
  items: string[];
  address: string | null;
  status: string;
  now: string;
  stage: number;
  done: boolean;
  claim: boolean;
  waiting: boolean;
  measureDate: string | null;
  installDate: string | null;
  closedDate: string | null;
  money: { price: number; paid: number; debt: number; final: boolean } | null;
}
export interface Data {
  linked: boolean;
  stages?: string[];
  hints?: string[];
  orders?: OrderView[];
  manager?: { name: string; phone: string | null } | null;
}

type State = { kind: 'loading' } | { kind: 'outside' } | { kind: 'error'; text: string } | { kind: 'ok'; data: Data };

const demo = import.meta.env.DEV && new URLSearchParams(location.search).has('demo');

async function load(): Promise<State> {
  if (demo) return { kind: 'ok', data: new URLSearchParams(location.search).get('demo') === 'new' ? { linked: false } : DEMO };
  if (!tg?.initData) return { kind: 'outside' };
  const r = await fetch('/api/tg/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-VUDO': '1' },
    body: JSON.stringify({ initData: tg.initData }),
  });
  const j = (await r.json().catch(() => ({}))) as Data & { error?: string };
  if (!r.ok) return { kind: 'error', text: j.error ?? 'Не вдалося завантажити дані.' };
  return { kind: 'ok', data: j };
}

/* ---------- Дати ---------- */

const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
const WEEKDAYS = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота'];
const kyivToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
const dayDiff = (d: string) => Math.round((Date.parse(d) - Date.parse(kyivToday())) / 86_400_000);
function relDay(d: string): string {
  const n = dayDiff(d);
  if (n === 0) return 'сьогодні';
  if (n === 1) return 'завтра';
  if (n < 0) return 'минуло';
  const w = n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дні' : 'днів';
  return `через ${n} ${w}`;
}
const longDate = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

/* ---------- Іконки ---------- */

const Check = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
    <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Phone = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
    <path
      d="M6.6 10.8a15.1 15.1 0 006.6 6.6l2.2-2.2a1 1 0 011-.25 11.4 11.4 0 003.6.57 1 1 0 011 1V20a1 1 0 01-1 1A17 17 0 013 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.57 3.57a1 1 0 01-.25 1l-2.2 2.23z"
      fill="currentColor"
    />
  </svg>
);
const Refresh = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
    <path d="M20 12a8 8 0 11-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/* ---------- Екрани ---------- */

export function App() {
  const [st, setSt] = useState<State>({ kind: 'loading' });
  const [sel, setSel] = useState(0);
  const [scheme, setScheme] = useState<'light' | 'dark'>(tg?.colorScheme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

  const refresh = useCallback(() => {
    load()
      .then(setSt)
      .catch(() => setSt({ kind: 'error', text: 'Немає звʼязку. Спробуйте ще раз.' }));
  }, []);

  useEffect(() => {
    tg?.ready();
    tg?.expand();
    tg?.onEvent('themeChanged', () => setScheme(tg.colorScheme));
    refresh();
    const onVis = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [refresh]);

  useEffect(() => {
    document.documentElement.dataset.scheme = scheme;
    const bg = scheme === 'dark' ? '#111312' : '#f3efe8';
    try {
      tg?.setHeaderColor(bg);
      tg?.setBackgroundColor(bg);
    } catch {
      /* старі клієнти Telegram */
    }
  }, [scheme]);

  return (
    <div className="app">
      <header className="top">
        <img className="logo" src={scheme === 'dark' ? '/logo.png' : '/logo-color.png'} alt="VUDO" />
        <span className="top-t">Мої замовлення</span>
        {st.kind === 'ok' && st.data.linked && (
          <button type="button" className="icon-btn" aria-label="Оновити" onClick={refresh}>
            <Refresh />
          </button>
        )}
      </header>
      {st.kind === 'loading' && <Skeleton />}
      {st.kind === 'outside' && (
        <Empty title="Відкрийте через Telegram" text="Ця сторінка працює всередині бота VUDO: там видно ваші замовлення." />
      )}
      {st.kind === 'error' && (
        <Empty title="Щось пішло не так" text={st.text}>
          <button type="button" className="btn" onClick={refresh}>
            Спробувати ще раз
          </button>
        </Empty>
      )}
      {st.kind === 'ok' && !st.data.linked && <Link onDone={refresh} />}
      {st.kind === 'ok' && st.data.linked && <Orders data={st.data} sel={sel} setSel={setSel} />}
      <footer className="foot">VUDO · меблі на замовлення</footer>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="stack">
      <div className="sk sk-hero" />
      <div className="sk sk-card" />
      <div className="sk sk-card short" />
    </div>
  );
}

function Empty({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-mark" aria-hidden>
        <span />
        <span />
        <span />
      </div>
      <h2>{title}</h2>
      <p>{text}</p>
      {children}
    </div>
  );
}

function Link({ onDone }: { onDone: () => void }) {
  const [wait, setWait] = useState(false);
  const [manual, setManual] = useState(!tg?.requestContact);
  const [phone, setPhone] = useState('');
  const [num, setNum] = useState('');
  const [err, setErr] = useState('');
  const share = () => {
    if (!tg?.requestContact) return;
    tg.requestContact((ok) => {
      if (!ok) return;
      setWait(true);
      // бот отримує номер у чаті й привʼязує клієнта — даємо йому секунду
      setTimeout(onDone, 1500);
      setTimeout(onDone, 4000);
    });
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (demo) return setErr('Демо: тут буде перевірка номера і № замовлення.');
    setWait(true);
    try {
      const r = await fetch('/api/tg/link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-VUDO': '1' },
        body: JSON.stringify({ initData: tg?.initData ?? '', phone, num }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        tg?.HapticFeedback?.impactOccurred('medium');
        setErr(j.error ?? 'Не вдалося перевірити дані.');
        return;
      }
      onDone();
    } catch {
      setErr('Немає звʼязку. Спробуйте ще раз.');
    } finally {
      setWait(false);
    }
  };
  if (manual) {
    return (
      <Empty title="Знайдемо ваші замовлення" text="Вкажіть номер телефону з договору і № замовлення — він є в договорі або в повідомленнях від менеджера.">
        <form className="form" onSubmit={(e) => void submit(e)}>
          <label>
            <span className="lbl">Телефон</span>
            <input inputMode="tel" autoComplete="tel" placeholder="067 123 45 67" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </label>
          <label>
            <span className="lbl">№ замовлення</span>
            <input inputMode="numeric" placeholder="1001" value={num} onChange={(e) => setNum(e.target.value)} />
          </label>
          {err && <div className="err">{err}</div>}
          <button type="submit" className="btn" disabled={wait || !phone.trim() || !num.trim()}>
            {wait ? 'Перевіряємо…' : 'Показати замовлення'}
          </button>
          {tg?.requestContact && (
            <button type="button" className="link-btn" onClick={() => setManual(false)}>
              Поділитися номером з Telegram
            </button>
          )}
        </form>
      </Empty>
    );
  }
  return (
    <Empty title="Підтвердіть номер" text="Поділіться номером телефону, вказаним у договорі, — і тут зʼявляться ваші замовлення.">
      <button type="button" className="btn" disabled={wait} onClick={share}>
        {wait ? 'Шукаємо замовлення…' : 'Поділитися номером'}
      </button>
      <button type="button" className="link-btn" onClick={() => setManual(true)}>
        Ввести номер вручну
      </button>
    </Empty>
  );
}

function Orders({ data, sel, setSel }: { data: Data; sel: number; setSel: (i: number) => void }) {
  const orders = data.orders ?? [];
  const o = orders[Math.min(sel, orders.length - 1)];
  if (!o) {
    return <Empty title="Активних замовлень немає" text="Коли менеджер оформить замовлення на ваш номер, воно зʼявиться тут." />;
  }
  return (
    <div className="stack">
      {orders.length > 1 && (
        <nav className="tabs" aria-label="Замовлення">
          {orders.map((x, i) => (
            <button
              type="button"
              key={x.id}
              className={`tab ${x.id === o.id ? 'on' : ''}`}
              onClick={() => {
                tg?.HapticFeedback?.selectionChanged();
                setSel(i);
              }}
            >
              <span className="tab-n">№{x.num}</span>
              {x.title || 'Замовлення'}
            </button>
          ))}
        </nav>
      )}
      <Hero o={o} total={data.stages?.length ?? 6} stageName={data.stages?.[o.stage] ?? o.now} />
      {o.waiting && (
        <div className="notice">
          <b>Потрібне ваше рішення</b>
          <span>{o.now}. Якщо є питання — зателефонуйте менеджеру.</span>
        </div>
      )}
      <Path o={o} stages={data.stages ?? []} hints={data.hints ?? []} />
      <Dates o={o} />
      {o.money && <Pay m={o.money} />}
      {data.manager && <Manager m={data.manager} />}
    </div>
  );
}

function Ring({ value, total }: { value: number; total: number }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  return (
    <svg className="ring" viewBox="0 0 76 76" aria-hidden>
      <circle cx="38" cy="38" r={r} className="ring-bg" />
      <circle cx="38" cy="38" r={r} className="ring-fg" strokeDasharray={c} strokeDashoffset={c * (1 - value / total)} />
    </svg>
  );
}

function Hero({ o, total, stageName }: { o: OrderView; total: number; stageName: string }) {
  const step = o.done || o.claim ? total : o.stage + 1;
  return (
    <section className="hero">
      <div className="hero-top">
        <span className="mono">ЗАМОВЛЕННЯ № {o.num}</span>
        {o.done && <span className="pill ok">Завершено</span>}
        {o.claim && <span className="pill warn">Гарантія</span>}
      </div>
      <h1>{o.title || 'Меблі на замовлення'}</h1>
      {o.address && <div className="hero-addr">{o.address}</div>}
      <div className="hero-now">
        <div className="ring-wrap">
          <Ring value={step} total={total} />
          <span className="ring-t mono">
            {step}
            <small>/{total}</small>
          </span>
        </div>
        <div>
          <div className="lbl">Зараз</div>
          <div className="now">{o.claim ? 'Гарантійне обслуговування' : stageName}</div>
          {o.now !== stageName && !o.claim && <div className="now-sub">{o.now}</div>}
        </div>
      </div>
      <div className="segs" aria-hidden>
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={i < o.stage || o.done || o.claim ? 'f' : i === o.stage ? 'c' : ''} />
        ))}
      </div>
      {o.items.length > 1 && (
        <div className="items">
          {o.items.map((x, i) => (
            <span key={i}>{x}</span>
          ))}
        </div>
      )}
    </section>
  );
}

function Path({ o, stages, hints }: { o: OrderView; stages: string[]; hints: string[] }) {
  const final = o.done || o.claim;
  return (
    <section className="card">
      <h2 className="card-h">Шлях замовлення</h2>
      <ol className="path">
        {stages.map((s, i) => {
          const state = i < o.stage || (final && i <= o.stage) ? 'done' : i === o.stage ? 'cur' : 'next';
          return (
            <li key={s} className={state}>
              <span className="dot">{state === 'done' && <Check />}</span>
              <div className="path-t">
                <div className="path-n">
                  {s}
                  {state === 'cur' && <span className="pill now-pill">зараз</span>}
                </div>
                {state === 'cur' && <div className="path-h">{o.now !== s ? o.now : hints[i]}</div>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function DateTile({ label, d, doneText }: { label: string; d: string | null; doneText?: string }) {
  return (
    <div className="tile">
      <div className="lbl">{label}</div>
      {d ? (
        <>
          <div className="tile-d mono">{Number(d.slice(8, 10))}</div>
          <div className="tile-m">
            {MONTHS[Number(d.slice(5, 7)) - 1]} {d.slice(0, 4)}
          </div>
          <div className="tile-w">
            {WEEKDAYS[new Date(`${d}T12:00:00`).getDay()]} · {doneText && dayDiff(d) < 0 ? doneText : relDay(d)}
          </div>
        </>
      ) : (
        <div className="tile-none">ще не призначено</div>
      )}
    </div>
  );
}

function Dates({ o }: { o: OrderView }) {
  if (o.done) {
    return o.closedDate ? (
      <section className="card row">
        <span className="lbl">Завершено</span>
        <b>{longDate(o.closedDate)}</b>
      </section>
    ) : null;
  }
  return (
    <section className="tiles">
      <DateTile label="Замір" d={o.measureDate} doneText="виконано" />
      <DateTile label="Монтаж" d={o.installDate} />
    </section>
  );
}

function Pay({ m }: { m: NonNullable<OrderView['money']> }) {
  const pct = useMemo(() => Math.min(100, Math.round((m.paid / m.price) * 100)), [m]);
  return (
    <section className="card">
      <div className="card-hr">
        <h2 className="card-h">Оплата</h2>
        <span className="muted">{m.final ? 'вартість' : 'попередня вартість'}</span>
      </div>
      <div className="pay-big mono">
        {money(m.paid)}
        <small> з {money(m.price)}</small>
      </div>
      <div className="bar">
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="pay-foot">
        {m.debt > 0 ? (
          <>
            <span>Залишок</span>
            <b className="mono">{money(m.debt)}</b>
          </>
        ) : (
          <span className="ok-t">
            <Check /> Оплачено повністю
          </span>
        )}
      </div>
    </section>
  );
}

function Manager({ m }: { m: { name: string; phone: string | null } }) {
  return (
    <section className="card mgr">
      <span className="ava">{m.name.slice(0, 1)}</span>
      <div className="mgr-t">
        <b>{m.name}</b>
        <span className="muted">ваш менеджер</span>
      </div>
      {m.phone && (
        <a className="call" href={`tel:${m.phone.replace(/[^\d+]/g, '')}`} onClick={() => tg?.HapticFeedback?.impactOccurred('light')}>
          <Phone />
          Подзвонити
        </a>
      )}
    </section>
  );
}
