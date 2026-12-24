-- Посилання у вкладці «Файли» замовлення (Google Диск тощо): у тих самих розділах, що й файли.
CREATE TABLE order_links (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    bigint      NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  category    text        NOT NULL CHECK (category IN ('design', 'spec', 'tz', 'constr', 'other')),
  url         text        NOT NULL CHECK (url ~ '^https?://'),
  title       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  bigint      REFERENCES users(id)
);
CREATE INDEX order_links_order_idx ON order_links (order_id);
