-- Новий статус «Очікує рішення по прорахунку» (після «Прорахунок», без норми днів);
-- «Очікує рішення клієнта» (після «Проєктування») → «Очікує рішення по проєкту». Журнал не переписуємо.
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
UPDATE orders SET status = 'Очікує рішення по проєкту' WHERE status = 'Очікує рішення клієнта';
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('Звернення','Прорахунок','Очікує рішення по прорахунку','Замір',
  'Проєктування','Очікує рішення по проєкту','Проєкт погоджено','Договір / аванс отримано','Комплектування','Збирання','Монтаж','Закрито',
  'Відмова','Рекламація'));

-- Норма днів: стара назва → нова
UPDATE settings
   SET value = jsonb_set(value, '{norms}',
         ((value->'norms') - 'Очікує рішення клієнта')
         || jsonb_strip_nulls(jsonb_build_object('Очікує рішення по проєкту', value->'norms'->'Очікує рішення клієнта')))
 WHERE key = 'main' AND jsonb_typeof(value->'norms') = 'object';
