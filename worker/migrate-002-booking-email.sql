-- Add booking email. Safe for existing rows: they stay NULL.
-- Re-running this file fails with "duplicate column name" if the column already exists; that is OK.
ALTER TABLE bookings ADD COLUMN email TEXT;
