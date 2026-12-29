import fs from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'

import { parseCashFees } from '../core/Award.js'
import { computeLongestSegmentCabin } from '../core/parserUtils.js'
import type { Cabin } from '../types.js'

export const LATEST_SCHEMA_VERSION = 3

export class UnsupportedSchemaVersionError extends Error {
  constructor(
    public readonly foundVersion: number,
    public readonly supportedVersion: number
  ) {
    super(
      `Database schema version ${foundVersion} is newer than supported version ${supportedVersion}.`
    )
    this.name = 'UnsupportedSchemaVersionError'
  }
}

export interface SchemaInitOptions {
  isMemory?: boolean
  dbPath?: string
  failMigrationForTest?: boolean
}

export interface SchemaInitResult {
  fromVersion: number
  toVersion: number
  backupPath: string | null
}

function getUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  return Number(row.user_version)
}

function getExistingTables(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all() as Array<{ name: string }>
  return new Set(rows.map((r) => r.name))
}

function getTableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return new Set(rows.map((r) => r.name))
}

const V2_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    engine TEXT NOT NULL,
    accountScope TEXT NOT NULL DEFAULT 'default',
    partners INTEGER NOT NULL,
    fromCity TEXT NOT NULL,
    toCity TEXT NOT NULL,
    departDate TEXT NOT NULL,
    returnDate TEXT,
    cabin TEXT,
    quantity INTEGER NOT NULL DEFAULT 1,
    assets TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'search',
    status TEXT NOT NULL DEFAULT 'success',
    errorMessage TEXT,
    capturedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    parsedAt TEXT,
    parserVersion TEXT,
    contentHash TEXT,
    offerCount INTEGER NOT NULL DEFAULT 0,
    isLatestSuccess INTEGER NOT NULL DEFAULT 0,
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
    longestCabin TEXT,
    mixed INTEGER NOT NULL,
    duration INTEGER,
    stops INTEGER NOT NULL DEFAULT 0,
    quantity INTEGER NOT NULL DEFAULT 1,
    mileage INTEGER,
    fees TEXT,
    fares TEXT NOT NULL,
    itineraryKey TEXT,
    legDirection TEXT NOT NULL DEFAULT 'outbound',
    capturedAt TEXT,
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

  CREATE TABLE IF NOT EXISTS offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    awardId INTEGER NOT NULL REFERENCES awards(id) ON DELETE CASCADE,
    requestId INTEGER REFERENCES requests(id) ON DELETE CASCADE,
    engine TEXT NOT NULL,
    legDirection TEXT NOT NULL DEFAULT 'outbound',
    fareCode TEXT NOT NULL,
    fareName TEXT NOT NULL,
    saver INTEGER NOT NULL DEFAULT 1,
    cabin TEXT NOT NULL,
    segmentCabins TEXT NOT NULL,
    longestCabin TEXT,
    mixed INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',
    requestedPassengers INTEGER NOT NULL DEFAULT 1,
    seatsKnown INTEGER,
    seatsExact INTEGER NOT NULL DEFAULT 0,
    mileage INTEGER,
    cashAmount REAL,
    cashCurrency TEXT,
    fees TEXT,
    pricingBasis TEXT,
    isConfirmedPair INTEGER NOT NULL DEFAULT 0,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS scratchpad_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pinKey TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'primary',
    engine TEXT NOT NULL,
    cabin TEXT NOT NULL,
    flightDate TEXT NOT NULL,
    fromCity TEXT NOT NULL,
    toCity TEXT NOT NULL,
    departure TEXT NOT NULL,
    arrival TEXT NOT NULL,
    duration INTEGER,
    stops INTEGER NOT NULL DEFAULT 0,
    totalLagDays INTEGER NOT NULL DEFAULT 0,
    flightDesignators TEXT NOT NULL,
    carrierLabel TEXT NOT NULL,
    aircraftLabel TEXT,
    physicalFlightKey TEXT NOT NULL,
    snapshotMileage INTEGER,
    snapshotFees TEXT,
    snapshotCashAmount REAL,
    snapshotCashCurrency TEXT,
    snapshotSeatsKnown INTEGER,
    snapshotSeatsExact INTEGER NOT NULL DEFAULT 0,
    snapshotStatus TEXT NOT NULL DEFAULT 'open',
    snapshotMixed INTEGER NOT NULL DEFAULT 0,
    snapshotLongestCabin TEXT,
    pinnedCapturedAt TEXT,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`

const V2_INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS idx_awards_route_date
    ON awards(fromCity, toCity, date);

  CREATE INDEX IF NOT EXISTS idx_awards_engine_date
    ON awards(engine, date);

  CREATE INDEX IF NOT EXISTS idx_awards_request
    ON awards(requestId);

  CREATE INDEX IF NOT EXISTS idx_segments_award
    ON segments(awardId, position);

  CREATE INDEX IF NOT EXISTS idx_offers_award
    ON offers(awardId, id);

  CREATE INDEX IF NOT EXISTS idx_offers_request
    ON offers(requestId);

  CREATE INDEX IF NOT EXISTS idx_offers_filter
    ON offers(status, cabin, saver, mixed, seatsKnown);

  CREATE INDEX IF NOT EXISTS idx_requests_lookup
    ON requests(engine, fromCity, toCity, departDate);

  CREATE INDEX IF NOT EXISTS idx_requests_scope
    ON requests(engine, accountScope, partners, fromCity, toCity, departDate, returnDate, cabin, quantity);

  CREATE INDEX IF NOT EXISTS idx_requests_latest
    ON requests(isLatestSuccess, status, capturedAt);

  CREATE INDEX IF NOT EXISTS idx_scratchpad_date_dep
    ON scratchpad_items(flightDate, departure, id);
`

function addMissingColumn(
  db: DatabaseSync,
  table: string,
  existingCols: Set<string>,
  colName: string,
  definitionSql: string
): void {
  if (!existingCols.has(colName)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${definitionSql};`)
    existingCols.add(colName)
  }
}

function backfillLegacyAwardsToOffers(db: DatabaseSync): void {
  const existingOffersCount = (
    db.prepare('SELECT COUNT(*) AS count FROM offers').get() as { count: number }
  ).count
  if (existingOffersCount > 0) return

  const legacyAwards = db
    .prepare(
      `SELECT id, requestId, engine, legDirection, cabin, longestCabin, mixed, quantity, mileage, fees, fares
       FROM awards ORDER BY id ASC`
    )
    .all() as Array<{
    id: number
    requestId: number | null
    engine: string
    legDirection: string
    cabin: Cabin
    longestCabin: Cabin | null
    mixed: number
    quantity: number
    mileage: number | null
    fees: string | null
    fares: string
  }>

  const segStmt = db.prepare(
    `SELECT duration, cabin FROM segments WHERE awardId = ? ORDER BY position ASC`
  )
  const updateAwardLongest = db.prepare(
    `UPDATE awards SET longestCabin = COALESCE(longestCabin, ?) WHERE id = ?`
  )
  const insertOffer = db.prepare(`
    INSERT INTO offers (
      awardId, requestId, engine, legDirection, fareCode, fareName, saver,
      cabin, segmentCabins, longestCabin, mixed, status,
      requestedPassengers, seatsKnown, seatsExact, mileage,
      cashAmount, cashCurrency, fees, pricingBasis, isConfirmedPair
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  for (const award of legacyAwards) {
    const segs = segStmt.all(award.id) as Array<{
      duration: number | null
      cabin: Cabin | null
    }>
    const segmentCabins: Cabin[] =
      segs.length > 0 ? segs.map((s) => (s.cabin ?? award.cabin) as Cabin) : [award.cabin]
    const longestCabin =
      award.longestCabin ?? computeLongestSegmentCabin(segs, segmentCabins) ?? award.cabin
    updateAwardLongest.run(longestCabin, award.id)

    const parsedFees = parseCashFees(award.fees)
    const tokens = award.fares
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean)
    const effectiveTokens = tokens.length > 0 ? tokens : [`${award.cabin[0].toUpperCase()}S+`]

    for (const raw of effectiveTokens) {
      const last = raw.slice(-1)
      const waitlisted = last === '@'
      const code = last === '@' || last === '+' ? raw.slice(0, -1) : raw
      const saver = !code.endsWith('1') ? 1 : 0
      insertOffer.run(
        award.id,
        award.requestId,
        award.engine.toUpperCase(),
        award.legDirection || 'outbound',
        code,
        code,
        saver,
        award.cabin,
        JSON.stringify(segmentCabins),
        longestCabin,
        award.mixed,
        waitlisted ? 'waitlisted' : 'open',
        award.quantity,
        award.quantity,
        0,
        award.mileage,
        parsedFees.amount,
        parsedFees.currency,
        award.fees,
        null,
        0
      )
    }
  }
}

export function initializeSchema(
  db: DatabaseSync,
  options: SchemaInitOptions = {}
): SchemaInitResult {
  const isMemory = options.isMemory ?? false
  db.exec('PRAGMA foreign_keys = ON;')
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;')
  }

  const fromVersion = getUserVersion(db)
  if (fromVersion > LATEST_SCHEMA_VERSION) {
    throw new UnsupportedSchemaVersionError(fromVersion, LATEST_SCHEMA_VERSION)
  }

  if (fromVersion === LATEST_SCHEMA_VERSION) {
    return { fromVersion, toVersion: LATEST_SCHEMA_VERSION, backupPath: null }
  }

  const existingTables = getExistingTables(db)
  const isFresh =
    fromVersion === 0 && !existingTables.has('requests') && !existingTables.has('awards')

  if (isFresh) {
    db.exec('BEGIN;')
    try {
      db.exec(V2_TABLES_SQL)
      db.exec(V2_INDEXES_SQL)
      db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION};`)
      db.exec('COMMIT;')
    } catch (err) {
      db.exec('ROLLBACK;')
      throw err
    }
    return { fromVersion, toVersion: LATEST_SCHEMA_VERSION, backupPath: null }
  }

  // Legacy unversioned (v0 with existing tables) or v1 -> v2 migration
  let backupPath: string | null = null
  if (!isMemory && options.dbPath && fs.existsSync(options.dbPath)) {
    backupPath = `${options.dbPath}.v${fromVersion}.bak.${Date.now()}`
    fs.copyFileSync(options.dbPath, backupPath)
  }

  // Fast additive v2 -> v3 migration (creates scratchpad_items without touching requests/awards/offers)
  if (fromVersion === 2) {
    db.exec('BEGIN;')
    try {
      db.exec(V2_TABLES_SQL)
      db.exec(V2_INDEXES_SQL)
      if (options.failMigrationForTest) {
        throw new Error('Simulated migration failure for rollback verification')
      }
      db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION};`)
      db.exec('COMMIT;')
    } catch (err) {
      db.exec('ROLLBACK;')
      throw err
    }
    return { fromVersion, toVersion: LATEST_SCHEMA_VERSION, backupPath }
  }

  db.exec('BEGIN;')
  try {
    if (existingTables.has('requests')) {
      const reqCols = getTableColumns(db, 'requests')
      addMissingColumn(db, 'requests', reqCols, 'accountScope', "TEXT NOT NULL DEFAULT 'default'")
      addMissingColumn(db, 'requests', reqCols, 'source', "TEXT NOT NULL DEFAULT 'search'")
      addMissingColumn(db, 'requests', reqCols, 'status', "TEXT NOT NULL DEFAULT 'success'")
      addMissingColumn(db, 'requests', reqCols, 'errorMessage', 'TEXT')
      addMissingColumn(db, 'requests', reqCols, 'capturedAt', 'TEXT')
      addMissingColumn(db, 'requests', reqCols, 'parsedAt', 'TEXT')
      addMissingColumn(db, 'requests', reqCols, 'parserVersion', 'TEXT')
      addMissingColumn(db, 'requests', reqCols, 'contentHash', 'TEXT')
      addMissingColumn(db, 'requests', reqCols, 'offerCount', 'INTEGER NOT NULL DEFAULT 0')
      addMissingColumn(db, 'requests', reqCols, 'isLatestSuccess', 'INTEGER NOT NULL DEFAULT 0')

      db.exec(`
        UPDATE requests
        SET capturedAt = COALESCE(capturedAt, updatedAt, CURRENT_TIMESTAMP),
            parsedAt = COALESCE(parsedAt, updatedAt, CURRENT_TIMESTAMP),
            status = COALESCE(status, 'success')
        WHERE capturedAt IS NULL OR parsedAt IS NULL;
      `)
    }

    if (existingTables.has('awards')) {
      const awardCols = getTableColumns(db, 'awards')
      addMissingColumn(db, 'awards', awardCols, 'longestCabin', 'TEXT')
      addMissingColumn(db, 'awards', awardCols, 'itineraryKey', 'TEXT')
      addMissingColumn(db, 'awards', awardCols, 'legDirection', "TEXT NOT NULL DEFAULT 'outbound'")
      addMissingColumn(db, 'awards', awardCols, 'capturedAt', 'TEXT')
    }

    db.exec(V2_TABLES_SQL)
    backfillLegacyAwardsToOffers(db)

    // Recompute offerCount & isLatestSuccess for legacy migrated requests
    db.exec(`
      UPDATE requests
      SET offerCount = (SELECT COUNT(*) FROM offers WHERE offers.requestId = requests.id)
      WHERE status = 'success';
    `)
    db.exec(`UPDATE requests SET isLatestSuccess = 0;`)
    db.exec(`
      UPDATE requests
      SET isLatestSuccess = 1
      WHERE id IN (
        SELECT r1.id
        FROM requests r1
        WHERE r1.status = 'success'
          AND r1.id = (
            SELECT r2.id
            FROM requests r2
            WHERE r2.status = 'success'
              AND r2.engine = r1.engine
              AND r2.accountScope = r1.accountScope
              AND r2.partners = r1.partners
              AND r2.fromCity = r1.fromCity
              AND r2.toCity = r1.toCity
              AND r2.departDate = r1.departDate
              AND r2.returnDate IS r1.returnDate
              AND r2.cabin IS r1.cabin
              AND r2.quantity = r1.quantity
            ORDER BY r2.capturedAt DESC, r2.id DESC
            LIMIT 1
          )
      );
    `)

    if (options.failMigrationForTest) {
      throw new Error('Simulated migration failure for rollback verification')
    }

    db.exec(V2_INDEXES_SQL)
    db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION};`)
    db.exec('COMMIT;')
  } catch (err) {
    db.exec('ROLLBACK;')
    throw err
  }

  return { fromVersion, toVersion: LATEST_SCHEMA_VERSION, backupPath }
}
