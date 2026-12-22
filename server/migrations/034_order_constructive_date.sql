-- Дата конструктиву замовлення (як у «Календарі обʼєктів»): вписується в картці замовлення, вкладка «Загальне».
ALTER TABLE orders ADD COLUMN constructive_date date;
