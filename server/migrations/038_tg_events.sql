-- Сповіщення клієнтам у Telegram: тригери фіксують зміну статусу / дат заміру й монтажу / нове замовлення,
-- бот розсилає їх (з затримкою, щоб кілька швидких змін ішли одним повідомленням).
CREATE TABLE tg_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    bigint      NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind        text        NOT NULL CHECK (kind IN ('new', 'status', 'measure', 'install')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz
);
CREATE INDEX tg_events_pending_idx ON tg_events (order_id) WHERE sent_at IS NULL;

-- Події пишемо лише для клієнтів, які підключили бота.
CREATE FUNCTION tg_order_events() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.archived OR NOT EXISTS (SELECT 1 FROM tg_chats WHERE client_id = NEW.client_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO tg_events (order_id, kind) VALUES (NEW.id, 'new');
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO tg_events (order_id, kind) VALUES (NEW.id, 'status');
  END IF;
  IF NEW.measure_date IS DISTINCT FROM OLD.measure_date THEN
    INSERT INTO tg_events (order_id, kind) VALUES (NEW.id, 'measure');
  END IF;
  IF NEW.install_date IS DISTINCT FROM OLD.install_date THEN
    INSERT INTO tg_events (order_id, kind) VALUES (NEW.id, 'install');
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER orders_tg_events AFTER INSERT OR UPDATE OF status, measure_date, install_date ON orders
  FOR EACH ROW EXECUTE FUNCTION tg_order_events();

-- Зв'язка чат ↔ клієнт іде за номером: змінили номер у картці — чат відв'язується;
-- з'явився клієнт з номером, яким уже поділилися в боті, — чат прив'язується.
CREATE FUNCTION tg_client_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE tg_chats SET client_id = NULL, updated_at = now()
   WHERE client_id = NEW.id AND (NEW.type = 'дизайнер-партнер' OR phone_key(phone) <> phone_key(NEW.phone));
  IF NEW.type <> 'дизайнер-партнер' AND phone_key(NEW.phone) <> '' THEN
    UPDATE tg_chats SET client_id = NEW.id, updated_at = now()
     WHERE client_id IS NULL AND phone_key(phone) = phone_key(NEW.phone);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER clients_tg_link AFTER INSERT OR UPDATE OF phone, type ON clients
  FOR EACH ROW EXECUTE FUNCTION tg_client_link();
