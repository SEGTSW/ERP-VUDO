-- Бот: номер можна ввести вручну — тоді підтвердження № замовлення; обмеження кількості спроб.
CREATE TABLE tg_pending (
  chat_id     bigint      PRIMARY KEY,
  phone       text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tg_attempts (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chat_id     bigint      NOT NULL,
  phone_key   text        NOT NULL,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tg_attempts_chat_idx ON tg_attempts (chat_id, at);
CREATE INDEX tg_attempts_phone_idx ON tg_attempts (phone_key, at);
