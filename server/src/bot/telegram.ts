import { logger } from '../logger.js';

/** Мінімальний клієнт Telegram Bot API (без сторонніх бібліотек). */

export interface TgUser {
  id: number;
  first_name?: string;
}
export interface TgContact {
  phone_number: string;
  first_name?: string;
  user_id?: number;
}
export interface TgMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  contact?: TgContact;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
}

export type ReplyMarkup =
  | { keyboard: { text: string; request_contact?: boolean }[][]; resize_keyboard?: boolean; is_persistent?: boolean; one_time_keyboard?: boolean }
  | { remove_keyboard: true };

/** Надсилання повідомлення: у тестах підміняється. */
export type Send = (chatId: number, html: string, markup?: ReplyMarkup) => Promise<void>;

export function telegramApi(token: string) {
  const call = async <T>(method: string, body: object, signal?: AbortSignal): Promise<T> => {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const j = (await r.json()) as { ok: boolean; result: T; description?: string };
    if (!j.ok) throw new Error(`Telegram ${method}: ${j.description ?? r.status}`);
    return j.result;
  };
  const send: Send = async (chatId, html, markup) => {
    await call('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
  };
  return { call, send };
}

/**
 * Long polling: бот сам забирає оновлення з Telegram — не потрібні ні webhook, ні відкриті порти.
 * Повертає функцію зупинки.
 */
export function startPolling(token: string, onUpdate: (u: TgUpdate, send: Send) => Promise<void>): () => void {
  const api = telegramApi(token);
  const ac = new AbortController();
  let stopped = false;
  let offset = 0;

  void (async () => {
    try {
      const me = await api.call<{ username: string }>('getMe', {});
      await api.call('deleteWebhook', {});
      await api.call('setMyCommands', {
        commands: [
          { command: 'start', description: 'Почати / поділитися номером' },
          { command: 'orders', description: 'Мої замовлення' },
          { command: 'manager', description: 'Контакт менеджера' },
        ],
      });
      logger.info(`Telegram-бот запущено: @${me.username}`);
    } catch (err) {
      logger.error({ err }, 'Telegram-бот: не вдалося запустити (перевірте TELEGRAM_BOT_TOKEN)');
    }
    while (!stopped) {
      try {
        const updates = await api.call<TgUpdate[]>('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] }, ac.signal);
        for (const u of updates) {
          offset = u.update_id + 1;
          await onUpdate(u, api.send).catch((err) => logger.error({ err }, 'Telegram-бот: помилка обробки повідомлення'));
        }
      } catch (err) {
        if (stopped) break;
        logger.warn({ err }, 'Telegram-бот: getUpdates — повтор через 5 с');
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();

  return () => {
    stopped = true;
    ac.abort();
  };
}
