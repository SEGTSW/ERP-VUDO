-- 10.6 Нарахування ЗП: ставка працівника, грн на місяць, діє з указаного місяця (історія — щоб зміна не переписувала минулі місяці).
CREATE TABLE salary_rates (
  user_id  bigint        NOT NULL REFERENCES users(id),
  since    text          NOT NULL CHECK (since ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  amount   numeric(12,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (user_id, since)
);
