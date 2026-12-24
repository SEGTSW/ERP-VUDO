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
export interface TgCallback {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}

export type ReplyMarkup =
  | { keyboard: { text: string; request_contact?: boolean }[][]; resize_keyboard?: boolean; is_persistent?: boolean; one_time_keyboard?: boolean }
  | { remove_keyboard: true }
  | { inline_keyboard: ({ text: string; callback_data: string } | { text: string; web_app: { url: string } })[][] };

/** Надсилання повідомлення: у тестах підміняється. */
export type Send = (chatId: number, html: string, markup?: ReplyMarkup) => Promise<void>;
/** Відповідь на натискання inline-кнопки (прибирає «годинник» на кнопці). */
export type Answer = (callbackId: string) => Promise<void>;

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
  const answer: Answer = async (id) => {
    await call('answerCallbackQuery', { callback_query_id: id });
  };
  return { call, send, answer };
}

/**
 * Long polling: бот сам забирає оновлення з Telegram — не потрібні ні webhook, ні відкриті порти.
 * Повертає функцію зупинки.
 */
export function startPolling(
  token: string,
  onUpdate: (u: TgUpdate, send: Send, answer: Answer) => Promise<void>,
  webAppUrl: string | null = null,
): () => void {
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
          { command: 'orders', description: 'Мої замовлення' },
          { command: 'manager', description: 'Зв’язатися з менеджером' },
          { command: 'phone', description: 'Вказати інший номер' },
        ],
      });
      await api.call('setMyShortDescription', { short_description: 'Тут можна подивитися, на якому етапі ваше замовлення меблів VUDO.' });
      await api.call('setMyDescription', {
        description: 'Вітаємо! Тут можна подивитися, на якому етапі ваше замовлення.\n\nНатисніть «Почати» і поділіться номером телефону, вказаним у договорі.',
      });
      // кнопка меню біля поля вводу: відкриває Mini App «Мої замовлення»
      await api.call('setChatMenuButton', {
        menu_button: webAppUrl ? { type: 'web_app', text: 'Мої замовлення', web_app: { url: webAppUrl } } : { type: 'commands' },
      });
      logger.info(`Telegram-бот запущено: @${me.username}${webAppUrl ? ` (Mini App: ${webAppUrl})` : ''}`);
    } catch (err) {
      logger.error({ err }, 'Telegram-бот: не вдалося запустити (перевірте TELEGRAM_BOT_TOKEN)');
    }
    while (!stopped) {
      try {
        const updates = await api.call<TgUpdate[]>('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }, ac.signal);
        for (const u of updates) {
          offset = u.update_id + 1;
          await onUpdate(u, api.send, api.answer).catch((err) => logger.error({ err }, 'Telegram-бот: помилка обробки повідомлення'));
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
