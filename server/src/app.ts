import express, { Router } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool } from './db.js';
import { HttpError, errorHandler } from './errors.js';
import { requireAppHeader, requireAuth } from './auth/middleware.js';
import { authRouter } from './routes/auth.js';
import { usersRouter } from './routes/users.js';
import { profileRouter } from './routes/profile.js';
import { settingsRouter } from './routes/settings.js';
import { logRouter } from './routes/log.js';
import { clientsRouter } from './routes/clients.js';
import { ordersRouter } from './routes/orders.js';
import { filesRouter } from './routes/files.js';
import { planRouter } from './routes/plan.js';
import { planRowsRouter } from './routes/planRows.js';
import { issuesRouter } from './routes/issues.js';
import { stockRouter } from './routes/stock.js';
import { financeRouter } from './routes/finance.js';
import { moneyRouter } from './routes/money.js';
import { statsRouter } from './routes/stats.js';
import { timeRouter } from './routes/time.js';
import { kbRouter } from './routes/kb.js';
import { exportRouter } from './routes/export.js';
import { contractsRouter } from './routes/contracts.js';
import { primaryRouter } from './routes/primary.js';
import { registersRouter } from './routes/registers.js';
import { calendarRouter } from './routes/calendar.js';
import { tgRouter } from './bot/webapp.js';

function clientDist(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const p of [path.resolve(here, '../../client/dist'), path.resolve(here, '../client/dist')]) {
    if (existsSync(path.join(p, 'index.html'))) return p;
  }
  return null;
}

const TG_CSP = [
  "default-src 'self'",
  "script-src 'self' https://telegram.org",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  'frame-ancestors https://web.telegram.org https://*.telegram.org',
].join('; ');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: config.cookieSecure ? [] : null,
        },
      },
      // HSTS вмикається лише за HTTPS
      strictTransportSecurity: config.cookieSecure,
    }),
  );

  const api = Router();
  api.use(express.json({ limit: '1mb' }));
  api.use(cookieParser());
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(requireAppHeader);

  api.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  });

  api.use('/auth', authRouter);
  // Telegram Mini App: доступ за підписом Telegram (initData), без сесії ERP
  api.use('/tg', tgRouter);
  api.use(requireAuth);
  api.use(usersRouter);
  api.use(profileRouter);
  api.use(settingsRouter);
  api.use(logRouter);
  api.use(clientsRouter);
  api.use(ordersRouter);
  api.use(filesRouter);
  api.use(planRowsRouter);
  api.use(planRouter);
  api.use(calendarRouter);
  api.use(issuesRouter);
  api.use(stockRouter);
  api.use(financeRouter);
  api.use(moneyRouter);
  api.use(statsRouter);
  api.use(timeRouter);
  api.use(kbRouter);
  api.use(exportRouter);
  api.use(registersRouter);
  api.use(contractsRouter);
  api.use(primaryRouter);
  api.use(() => {
    throw new HttpError(404, 'Невідомий запит.');
  });

  app.use('/api', api);

  // Зібраний інтерфейс (production): статика + усі інші шляхи віддають index.html.
  const dist = clientDist();
  if (dist) {
    // Mini App відкривається всередині Telegram (у Telegram Web — у фреймі) і підключає скрипт telegram.org
    app.get(['/tg', '/tg/'], (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.set('Content-Security-Policy', TG_CSP);
      res.removeHeader('X-Frame-Options');
      res.sendFile(path.join(dist, 'tg.html'));
    });
    app.use(express.static(dist, { index: false, maxAge: '1y', immutable: true }));
    app.get('/{*path}', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(dist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
