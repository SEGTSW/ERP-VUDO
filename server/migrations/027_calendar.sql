-- Календар: зустрічі, плани, дзвінки, нагадування. Заміри і монтажі з замовлень показуються поруч (не дублюються тут).
CREATE TABLE calendar_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title         text        NOT NULL CHECK (length(btrim(title)) > 0),
  kind          text        NOT NULL DEFAULT 'Зустріч' CHECK (kind IN ('Зустріч', 'План', 'Дзвінок', 'Нагадування', 'Інше')),
  date          date        NOT NULL,
  time_from     text        CHECK (time_from ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  time_to       text        CHECK (time_to ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  place         text        NOT NULL DEFAULT '',
  note          text        NOT NULL DEFAULT '',
  order_id      bigint      REFERENCES orders(id),
  -- учасники (працівники); автор бачить подію завжди
  participants  bigint[]    NOT NULL DEFAULT '{}',
  done          boolean     NOT NULL DEFAULT false,
  created_by    bigint      NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (time_to IS NULL OR time_from IS NOT NULL AND time_to >= time_from)
);
CREATE INDEX calendar_events_date_idx ON calendar_events (date);
