ALTER TABLE licenses ADD COLUMN last_checked_at DATETIME;
CREATE INDEX IF NOT EXISTS idx_licenses_last_checked ON licenses(last_checked_at);
