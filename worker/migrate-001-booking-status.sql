-- Add booking confirmation status. Safe for existing rows: they become 'pending'.
-- Re-running this file fails with "duplicate column name" if the column already exists; that is OK.
ALTER TABLE bookings ADD COLUMN status TEXT NOT NULL DEFAULT 'pending';
