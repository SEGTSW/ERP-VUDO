-- видалене замовлення забирає свій рядок (а не лишає порожній вільний)
ALTER TABLE plan_rows DROP CONSTRAINT plan_rows_order_id_fkey,
  ADD CONSTRAINT plan_rows_order_id_fkey FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE;
