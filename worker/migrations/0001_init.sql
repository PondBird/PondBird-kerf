-- Kerf accounts, sign-in sessions and assistant usage.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,         -- lower case; the account's sign-in name
  name TEXT NOT NULL DEFAULT '',
  -- The browser stretches the password (PBKDF2, 600,000 rounds, salted with the email)
  -- and sends only the result; this is that result hashed again with a random salt.
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_rounds INTEGER NOT NULL,
  recovery_hash TEXT NOT NULL,        -- the one-time recovery code, hashed
  blocked INTEGER NOT NULL DEFAULT 0,
  daily_usd REAL,                     -- this account's own allowance, in place of USER_DAILY_USD
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

-- Only a hash of each session token is kept.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE usage (
  day TEXT NOT NULL,                  -- UTC date, YYYY-MM-DD
  user_id TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);

-- Rate limits: requests a minute, failed sign-ins, new accounts from one address.
CREATE TABLE counters (
  key TEXT NOT NULL,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, window)
);
