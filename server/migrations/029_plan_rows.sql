-- Планування як «Календар обʼєктів»: один рядок — виріб або група виробів обʼєкта зі своїми датами етапів.
-- Рядки вільні (обʼєкт, замовник, вироби вписуються вручну); привʼязка до замовлення — необовʼязкова.
CREATE TABLE plan_rows (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  object             text        COLLATE ukr NOT NULL DEFAULT '',
  client             text        NOT NULL DEFAULT '',
  items              text        NOT NULL DEFAULT '',
  measure_date       date,
  constructor_id     bigint      REFERENCES users(id),
  constructive_date  date,
  kit_date           date,
  install_date       date,
  -- місяць розділу вручну (РРРР-ММ); без нього — за датою монтажу (або останньою відомою датою)
  month              text        CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  order_id           bigint      REFERENCES orders(id) ON DELETE SET NULL,
  note               text        NOT NULL DEFAULT '',
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         bigint      REFERENCES users(id),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         bigint      REFERENCES users(id)
);
CREATE INDEX plan_rows_order_idx ON plan_rows (order_id) WHERE order_id IS NOT NULL;
