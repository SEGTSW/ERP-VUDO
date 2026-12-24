import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { logger } from './logger.js';
import { migrate } from './migrate.js';
import { purgeExpiredSessions } from './auth/sessions.js';
import { ensureAllPlans } from './orders/plan.js';
import { startPolling, telegramApi } from './bot/telegram.js';
import { drainEvents, handleUpdate } from './bot/clientBot.js';

async function main() {
  await migrate(pool, (m) => logger.info(m));
  const planned = await ensureAllPlans(pool);
  if (planned) logger.info(`Створено план етапів для замовлень без плану: ${planned}`);

  const server = createApp().listen(config.port, () => {
    logger.info(`VUDO ERP API: http://localhost:${config.port} (${config.env})`);
  });

  const purge = setInterval(() => purgeExpiredSessions(pool).catch((err) => logger.error({ err }, 'purge sessions')), 3_600_000);
  purge.unref();

  // Telegram-бот для клієнтів — у тому ж процесі, якщо задано токен.
  const stopBot = config.telegramToken ? startPolling(config.telegramToken, (u, send, answer) => handleUpdate(pool, u, send, answer), config.telegramWebAppUrl) : null;
  // сповіщення клієнтам про статус і дати — кожні 30 с
  let draining = false;
  const notify = config.telegramToken
    ? setInterval(() => {
        if (draining) return;
        draining = true;
        drainEvents(pool, telegramApi(config.telegramToken!).send)
          .catch((err) => logger.error({ err }, 'Telegram-бот: розсилка сповіщень'))
          .finally(() => (draining = false));
      }, 30_000)
    : null;
  notify?.unref();

  const shutdown = (sig: string) => {
    logger.info(`${sig}: зупинка сервера`);
    stopBot?.();
    server.close(() => {
      pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'Сервер не запустився');
  process.exit(1);
});
