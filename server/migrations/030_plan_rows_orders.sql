-- Календар обʼєктів: кожне замовлення від статусу «Замір» має рівно один рядок (створюється автоматично).
-- Обʼєкт, замовник, вироби, конструктор і дати такого рядка беруться із замовлення; у рядку — лише примітка і місяць.
-- Якщо до одного замовлення вручну привʼязали кілька рядків — лишається перший, решта відвʼязуються (стають вільними).
UPDATE plan_rows r SET order_id = NULL
 WHERE order_id IS NOT NULL
   AND id <> (SELECT min(id) FROM plan_rows x WHERE x.order_id = r.order_id);
DROP INDEX plan_rows_order_idx;
CREATE UNIQUE INDEX plan_rows_order_idx ON plan_rows (order_id) WHERE order_id IS NOT NULL;
