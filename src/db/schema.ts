import type { DatabaseSync } from 'node:sqlite'

export function initializeSchema(db: DatabaseSync, isMemory = false): void {
  db.exec('PRAGMA foreign_keys = ON;')
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;')
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      engine TEXT NOT NULL,
      partners INTEGER NOT NULL,
      fromCity TEXT NOT NULL,
      toCity TEXT NOT NULL,
      departDate TEXT NOT NULL,
      returnDate TEXT,
      cabin TEXT,
      quantity INTEGER NOT NULL DEFAULT 1,
      assets TEXT NOT NULL,
      updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS awards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requestId INTEGER REFERENCES requests(id) ON DELETE CASCADE,
      engine TEXT NOT NULL,
      partner INTEGER NOT NULL,
      fromCity TEXT NOT NULL,
      toCity TEXT NOT NULL,
      date TEXT NOT NULL,
      cabin TEXT NOT NULL,
      mixed INTEGER NOT NULL,
      duration INTEGER,
      stops INTEGER NOT NULL DEFAULT 0,
      quantity INTEGER NOT NULL DEFAULT 1,
      mileage INTEGER,
      fees TEXT,
      fares TEXT NOT NULL,
      updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      awardId INTEGER NOT NULL REFERENCES awards(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      airline TEXT NOT NULL,
      flight TEXT NOT NULL,
      aircraft TEXT,
      fromCity TEXT NOT NULL,
      toCity TEXT NOT NULL,
      date TEXT NOT NULL,
      departure TEXT NOT NULL,
      arrival TEXT NOT NULL,
      duration INTEGER,
      nextConnection INTEGER,
      cabin TEXT,
      stops INTEGER NOT NULL DEFAULT 0,
      lagDays INTEGER NOT NULL DEFAULT 0,
      bookingCode TEXT,
      updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_awards_route_date
      ON awards(fromCity, toCity, date);

    CREATE INDEX IF NOT EXISTS idx_awards_engine_date
      ON awards(engine, date);

    CREATE INDEX IF NOT EXISTS idx_awards_request
      ON awards(requestId);

    CREATE INDEX IF NOT EXISTS idx_segments_award
      ON segments(awardId, position);

    CREATE INDEX IF NOT EXISTS idx_requests_lookup
      ON requests(engine, fromCity, toCity, departDate);
  `)
}
