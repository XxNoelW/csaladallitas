CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username_key TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  email_key TEXT UNIQUE,
  pass_json TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',          -- 'user' | 'admin'
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS slots (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,                          -- YYYY-MM-DD (Europe/Budapest)
  time TEXT NOT NULL,                          -- HH:MM
  type TEXT NOT NULL,                          -- 'single' (alone) | 'group'
  capacity INTEGER NOT NULL DEFAULT 1,
  location TEXT NOT NULL DEFAULT 'both',       -- 'online' | 'home' | 'both'
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_slots_date ON slots(date, time);
CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL,
  user_id TEXT,                                -- NULL for guests
  name TEXT NOT NULL,
  email TEXT,                                -- required for new bookings; NULL on older rows
  contact TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL,                      -- 'online' | 'home'
  mode TEXT NOT NULL,                          -- 'alone' | 'group'
  status TEXT NOT NULL DEFAULT 'pending',      -- 'pending' | 'confirmed' | 'rejected'
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bookings_slot ON bookings(slot_id);
CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id);
CREATE TABLE IF NOT EXISTS rate_events (
  k TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate ON rate_events(k, ts);
