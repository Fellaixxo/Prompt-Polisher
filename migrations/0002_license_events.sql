CREATE TABLE IF NOT EXISTS license_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id TEXT NOT NULL,
  resource_name TEXT NOT NULL,
  license_key TEXT,
  email TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  sig_ok INTEGER NOT NULL DEFAULT 0,
  raw_hash TEXT,
  UNIQUE(sale_id, resource_name)
);
CREATE INDEX IF NOT EXISTS idx_events_key ON license_events(license_key);
