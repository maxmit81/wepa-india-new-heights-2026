CREATE TABLE IF NOT EXISTS bus_route (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  phase TEXT NOT NULL DEFAULT 'outbound',
  latitude REAL,
  longitude REAL,
  accuracy REAL,
  speed REAL,
  fix_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  arrival_hits INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO bus_route (id, phase) VALUES (1, 'outbound');
