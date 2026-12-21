-- Kerf Pro's monthly assistant allowance, counted from the start of each member's billing period.
ALTER TABLE users ADD COLUMN plan_from INTEGER;   -- start of the period paid for, ms since 1970
ALTER TABLE users ADD COLUMN monthly_usd REAL;    -- the account's own monthly allowance, set by hand; NULL: the plan's
CREATE INDEX usage_user ON usage (user_id, day);
