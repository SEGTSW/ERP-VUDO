import { useRef, useState } from 'react';
import { FILE_EXTENSIONS, MAX_FILE_MB, fmtDate } from '@vudo/shared';
import { api } from '../../api';
import type { OrderCard, OrderFile, OrderLink } from '../../types';
import { mb } from '../../ui/bits';
import { ConfirmButton } from '../../ui/common';
import { useMe } from '../../session';
import { useToast } from '../../ui/toast';
import { useOrderAction } from '../hooks';

type Cat = OrderFile['category'];
const CATS: [Cat, string][] = [
  ['design', 'Дизайн-проєкт'],
  ['spec', 'Прорахунки / специфікації'],
  ['tz', 'ТЗ'],
  ['constr', 'Конструктив'],
  ['other', 'Інші файли'],
];
const HINT: Record<Cat, string> = {
  design: 'Файли від дизайнера: PDF, візуалізації, креслення, .dwg/.dxf/.skp/.3ds/.max, архіви.',
  spec: 'Прорахунки, специфікації матеріалів і фурнітури, КП.',
  tz: 'Технічне завдання для конструктора: PDF ТЗ, накидки, побажання клієнта.',
  constr: 'Креслення, деталювання, файли Базис / PRO100 / dwg.',
  other: 'Фото заміру, накидки, фото монтажу, файли з телеграму тощо.',
};
const ACCEPT = ['image/*', ...FILE_EXTENSIONS.map((e) => `.${e}`)].join(',');

/** Лічильник «Файли (N)»: виконавцям файли «Прорахунки / специфікації» не рахуються (і не передаються сервером). */
export const visibleFileCount = (files: OrderFile[], office: boolean, links: OrderLink[] = []) =>
  files.filter((f) => office || f.category !== 'spec').length + links.filter((l) => office || l.category !== 'spec').length;

/** Підпис посилання: назва, а без неї — сайт (drive.google.com тощо). */
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** 6.4 Вкладка «Файли»: підвкладки з лічильниками; файл потрапляє в ту, де його додали. */
export function FilesTab({
  id,
  files,
  links,
  office,
  designer,
  isDesign,
}: {
  id: number;
  files: OrderFile[];
  links: OrderLink[];
  office: boolean;
  designer: { name: string; company: string | null } | null;
  isDesign: boolean;
}) {
  const toast = useToast();
  const { user } = useMe();
  const input = useRef<HTMLInputElement>(null);
  const cats = CATS.filter(([k]) => (k !== 'design' || isDesign || files.some((f) => f.category === 'design')) && (k !== 'spec' || office));
  const [sel, setSel] = useState<Cat>(cats[0]![0]);
  const cur = cats.some((c) => c[0] === sel) ? sel : cats[0]![0];
  const list = files.filter((f) => f.category === cur);
  const linkList = links.filter((l) => l.category === cur);
  const [linkForm, setLinkForm] = useState(false);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const addLink = useOrderAction(id, (v: { url: string; title: string }) => api.post<OrderCard>(`/orders/${id}/links`, { category: cur, ...v }), 'Посилання додано');
  const removeLink = useOrderAction(id, (linkId: number) => api.del<OrderCard>(`/links/${linkId}`), 'Посилання видалено');
  function submitLink() {
    const u = url.trim();
    if (!/^https?:\/\/\S+$/i.test(u)) return toast('Вставте повне посилання, що починається з https://', true);
    addLink.mutate({ url: u, title: title.trim() }, { onSuccess: () => (setUrl(''), setTitle(''), setLinkForm(false)) });
  }

  const upload = useOrderAction(
    id,
    (picked: File[]) => {
      const form = new FormData();
      form.append('category', cur);
      for (const f of picked) form.append('files', f, f.name);
      return api.upload<OrderCard>(`/orders/${id}/files`, form);
    },
    (picked) => (picked.length > 1 ? `Додано файлів: ${picked.length}` : 'Файл додано'),
  );
  const remove = useOrderAction(id, (fileId: number) => api.del<OrderCard>(`/files/${fileId}`), 'Файл видалено');

  function pick(list: FileList | null) {
    if (!list?.length) return;
    const all = [...list];
    const big = all.filter((f) => f.size > MAX_FILE_MB * 1024 * 1024);
    const ok = all.filter((f) => f.size <= MAX_FILE_MB * 1024 * 1024);
    if (big.length) toast(`Більше ${MAX_FILE_MB} МБ, не додано: ${big.map((f) => f.name).join(', ')}`, true);
    if (ok.length) upload.mutate(ok);
    if (input.current) input.current.value = '';
  }

  return (
    <>
      <div className="seg" style={{ alignSelf: 'flex-start' }}>
        {cats.map(([k, l]) => (
          <button key={k} type="button" aria-current={cur === k} onClick={() => setSel(k)}>
            {l} <small>{files.filter((f) => f.category === k).length + links.filter((x) => x.category === k).length}</small>
          </button>
        ))}
      </div>
      <div className="sec">
        <div className="hd">
          <div>
            <h2>{CATS.find((c) => c[0] === cur)![1]}</h2>
            {cur === 'design' && (
              <small className="muted">{designer ? `від дизайнера «${designer.company ? `${designer.name} · ${designer.company}` : designer.name}»` : 'дизайнера не вибрано'}</small>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn sm" aria-expanded={linkForm} onClick={() => setLinkForm((v) => !v)}>
              + Посилання
            </button>
            <label className="btn sm pri" style={{ cursor: 'pointer' }} aria-disabled={upload.isPending}>
              {upload.isPending ? 'Завантаження…' : '+ Прикріпити'}
              <input ref={input} type="file" multiple hidden accept={ACCEPT} disabled={upload.isPending} onChange={(e) => pick(e.target.files)} />
            </label>
          </div>
        </div>
        {linkForm && (
          <div className="fgrid" style={{ alignItems: 'end' }}>
            <label className="f span2">
              Посилання (Google Диск тощо)
              <input
                type="url"
                autoFocus
                value={url}
                placeholder="https://drive.google.com/…"
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), submitLink())}
              />
            </label>
            <label className="f">
              Назва (необовʼязково)
              <input value={title} placeholder="напр.: Візуалізації кухні" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), submitLink())} />
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn pri" disabled={addLink.isPending} onClick={submitLink}>
                Додати
              </button>
              <button type="button" className="btn" onClick={() => setLinkForm(false)}>
                Скасувати
              </button>
            </div>
          </div>
        )}
        {list.length || linkList.length ? (
          <div className="list">
            {linkList.map((l) => (
              <div key={`l${l.id}`} className="li" style={{ alignItems: 'center' }}>
                <a href={l.url} target="_blank" rel="noreferrer noopener" className="file-a">
                  <div className="m">
                    🔗 {l.title ?? host(l.url)}
                    <small>
                      {l.title ? `${host(l.url)} · ` : ''}
                      {fmtDate(l.createdAt)} · {l.byName}
                    </small>
                  </div>
                  <small className="muted">посилання</small>
                </a>
                {(office || (l.createdBy != null && l.createdBy === user?.id)) && (
                  <ConfirmButton className="mini" confirmText="Видалити?" disabled={removeLink.isPending} onConfirm={() => removeLink.mutate(l.id)}>
                    ✕
                  </ConfirmButton>
                )}
              </div>
            ))}
            {list.map((f) => (
              <div key={f.id} className="li" style={{ alignItems: 'center' }}>
                <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" className="file-a">
                  <div className="m">
                    {f.name}
                    <small>
                      {fmtDate(f.createdAt)} · {f.byName}
                    </small>
                  </div>
                  {f.mime?.startsWith('image/') && f.mime !== 'image/svg+xml' && (
                    <img src={`/api/files/${f.id}`} alt="" loading="lazy" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 6 }} />
                  )}
                  <small className="num">{mb(f.size)}</small>
                </a>
                {(office || (f.createdBy != null && f.createdBy === user?.id)) && (
                  <ConfirmButton className="mini" confirmText="Видалити?" disabled={remove.isPending} onConfirm={() => remove.mutate(f.id)}>
                    ✕
                  </ConfirmButton>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="empty" style={{ padding: 18 }}>
            {HINT[cur]} До {MAX_FILE_MB} МБ на файл. Великі папки — посиланням на Google Диск («+ Посилання»).
          </div>
        )}
        {office && <div className="note">Вкладку «Прорахунки / специфікації» бачать лише менеджер і власник.</div>}
      </div>
    </>
  );
}
