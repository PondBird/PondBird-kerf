-- Each account's designs, so they open on any device the account signs in on.
CREATE TABLE designs (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,                   -- made by the browser that started the design
  name TEXT NOT NULL DEFAULT '',
  bodies INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL,           -- when it last changed, ms since 1970; the latest change wins
  size INTEGER NOT NULL DEFAULT 0,    -- length of data
  data TEXT,                          -- the design as the browser packed it; NULL once deleted
  deleted INTEGER NOT NULL DEFAULT 0, -- kept for a while, so other devices delete their copies too
  PRIMARY KEY (user_id, id)
);

-- Links emailed to set a new password. Only a hash of each is kept, and it works once.
CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX password_resets_user ON password_resets (user_id);
