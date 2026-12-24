-- Telegram-бот для клієнтів: чат ↔ підтверджений номер телефону ↔ клієнт ERP.
CREATE TABLE tg_chats (
  chat_id     bigint      PRIMARY KEY,
  tg_user_id  bigint      NOT NULL,
  phone       text        NOT NULL,
  client_id   bigint      REFERENCES clients(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tg_chats_client_idx ON tg_chats (client_id);
