-- P&L: свої статті (рядки), додані вручну. План і факт по місяцях вписуються руками:
-- план — у pnl_plan, факт — у pnl_override, з ключем рядка 'u<id>'.
-- section: opex — операційна діяльність (входить у «Результат»), invest — інвестиційна.
-- kind: out — витрата (сума з мінусом), in — надходження (з плюсом).
CREATE TABLE pnl_custom_lines (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  section     text        NOT NULL CHECK (section IN ('opex', 'invest')),
  kind        text        NOT NULL CHECK (kind IN ('out', 'in')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  bigint      REFERENCES users(id)
);

ALTER TABLE pnl_plan DROP CONSTRAINT pnl_plan_line_check;
ALTER TABLE pnl_plan ADD CONSTRAINT pnl_plan_line_check CHECK (
  line IN ('income','orderCost','admin','payroll','other','marketing','tax','logistics','collab',
           'claim','credit','working','invPlus','invMinus','dividends','loan','futureClosed')
  OR line ~ '^u[0-9]+$'
);
