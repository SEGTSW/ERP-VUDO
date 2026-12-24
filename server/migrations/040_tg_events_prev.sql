-- Сповіщення: попередній статус — щоб писати клієнту лише коли змінився етап (а не кожен внутрішній статус).
ALTER TABLE tg_events ADD COLUMN prev text;

CREATE OR REPLACE FUNCTION tg_order_events() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.archived OR NOT EXISTS (SELECT 1 FROM tg_chats WHERE client_id = NEW.client_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO tg_events (order_id, kind) VALUES (NEW.id, 'new');
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO tg_events (order_id, kind, prev) VALUES (NEW.id, 'status', OLD.status);
  END IF;
  IF NEW.measure_date IS DISTINCT FROM OLD.measure_date THEN
    INSERT INTO tg_events (order_id, kind) VALUES (NEW.id, 'measure');
  END IF;
  IF NEW.install_date IS DISTINCT FROM OLD.install_date THEN
    INSERT INTO tg_events (order_id, kind) VALUES (NEW.id, 'install');
  END IF;
  RETURN NEW;
END $$;
