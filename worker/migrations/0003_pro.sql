-- Kerf Pro: a monthly subscription through Stripe, and the designs gallery that comes with it.

-- The account's Stripe customer and subscription, as Stripe last reported them.
ALTER TABLE users ADD COLUMN stripe_customer TEXT;
ALTER TABLE users ADD COLUMN stripe_subscription TEXT;
ALTER TABLE users ADD COLUMN plan_status TEXT NOT NULL DEFAULT '';  -- Stripe's status: active, past_due, canceled, ...
ALTER TABLE users ADD COLUMN plan_until INTEGER;                    -- end of the period paid for, ms since 1970
ALTER TABLE users ADD COLUMN plan_cancels INTEGER NOT NULL DEFAULT 0; -- 1 when it ends at plan_until instead of renewing
ALTER TABLE users ADD COLUMN pro_grant INTEGER NOT NULL DEFAULT 0;  -- 1: Kerf Pro without paying, set by hand
CREATE INDEX users_customer ON users (stripe_customer);

-- Assistant use on the free plan, so the cap for everyone together counts only that.
ALTER TABLE usage ADD COLUMN free_usd REAL NOT NULL DEFAULT 0;

-- Designs published to the gallery. Each is a copy made when it was published; publishing
-- the same design again updates it.
CREATE TABLE gallery (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  design_id TEXT NOT NULL,            -- the author's design it was published from
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',    -- the name shown with it, chosen when publishing
  bodies INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,                 -- the design as the browser packed it
  size INTEGER NOT NULL DEFAULT 0,
  thumb_type TEXT NOT NULL DEFAULT 'image/jpeg',
  thumb TEXT NOT NULL DEFAULT '',     -- a picture of it, base64
  likes INTEGER NOT NULL DEFAULT 0,
  downloads INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,  -- 1: taken down, shown to no one but its author
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE UNIQUE INDEX gallery_source ON gallery (user_id, design_id);
CREATE INDEX gallery_new ON gallery (hidden, created);
CREATE INDEX gallery_top ON gallery (hidden, likes, created);

-- One thumbs up per account per design.
CREATE TABLE gallery_likes (
  gallery_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (gallery_id, user_id)
);
CREATE INDEX gallery_likes_user ON gallery_likes (user_id);

-- Designs someone reported, for a person to look at (worker/README.md).
CREATE TABLE gallery_reports (
  gallery_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  PRIMARY KEY (gallery_id, user_id)
);
