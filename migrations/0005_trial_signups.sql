CREATE TABLE IF NOT EXISTS trial_signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  ip_hash TEXT,
  start_date TEXT NOT NULL,
  day_19_sent INTEGER DEFAULT 0,
  day_20_sent INTEGER DEFAULT 0,
  day_21_sent INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_trial_email ON trial_signups(email);
