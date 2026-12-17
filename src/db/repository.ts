import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { initializeSchema } from './schema.js'
import type {
  AwardInput,
  AwardRow,
  AwardWithSegments,
  DbStats,
  RequestInput,
  RequestRow,
  RouteStatRow,
  SearchParams,
  SegmentInput,
  SegmentRow
} from '../types.js'

export class FlightplanDb {
  private readonly db: DatabaseSync
  private txDepth = 0

  constructor(dbPath = 'db/database.sqlite3') {
    const isMemory = dbPath === ':memory:'
    if (!isMemory) {
      const dir = path.dirname(dbPath)
      if (dir && dir !== '.' && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
    }
    this.db = new DatabaseSync(dbPath)
    initializeSchema(this.db, isMemory)
  }

  get raw(): DatabaseSync {
    return this.db
  }

  close(): void {
    this.db.close()
  }

  transaction<T>(fn: () => T): T {
    const depth = this.txDepth
    const savepoint = `sp_${depth}`
    this.db.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${savepoint}`)
    this.txDepth += 1
    try {
      const result = fn()
      this.db.exec(depth === 0 ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`)
      return result
    } catch (err) {
      if (depth === 0) {
        this.db.exec('ROLLBACK')
      } else {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};`)
      }
      throw err
    } finally {
      this.txDepth -= 1
    }
  }

  clearAll(): void {
    this.transaction(() => {
      this.db.exec('DELETE FROM segments;')
      this.db.exec('DELETE FROM awards;')
      this.db.exec('DELETE FROM requests;')
    })
  }

  insertRequest(input: RequestInput): number {
    const stmt = this.db.prepare(`
      INSERT INTO requests (
        engine, partners, fromCity, toCity, departDate, returnDate, cabin, quantity, assets
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const result = stmt.run(
      input.engine.toUpperCase(),
      input.partners ? 1 : 0,
      input.fromCity.toUpperCase(),
      input.toCity.toUpperCase(),
      input.departDate,
      input.returnDate ?? null,
      input.cabin ?? null,
      input.quantity ?? 1,
      input.assets
    )
    return Number(result.lastInsertRowid)
  }

  insertAwardWithSegments(award: AwardInput, segments: SegmentInput[]): number {
    return this.transaction(() => {
      const awardStmt = this.db.prepare(`
        INSERT INTO awards (
          requestId, engine, partner, fromCity, toCity, date, cabin, mixed,
          duration, stops, quantity, mileage, fees, fares
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const awardResult = awardStmt.run(
        award.requestId ?? null,
        award.engine.toUpperCase(),
        award.partner ? 1 : 0,
        award.fromCity.toUpperCase(),
        award.toCity.toUpperCase(),
        award.date,
        award.cabin,
        award.mixed ? 1 : 0,
        award.duration ?? null,
        award.stops ?? Math.max(0, segments.length - 1),
        award.quantity ?? 1,
        award.mileage ?? null,
        award.fees ?? null,
        award.fares
      )
      const awardId = Number(awardResult.lastInsertRowid)

      const segStmt = this.db.prepare(`
        INSERT INTO segments (
          awardId, position, airline, flight, aircraft, fromCity, toCity,
          date, departure, arrival, duration, nextConnection, cabin,
          stops, lagDays, bookingCode
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)

      for (const seg of segments) {
        segStmt.run(
          awardId,
          seg.position,
          seg.airline.toUpperCase(),
          seg.flight.toUpperCase(),
          seg.aircraft ?? null,
          seg.fromCity.toUpperCase(),
          seg.toCity.toUpperCase(),
          seg.date,
          seg.departure,
          seg.arrival,
          seg.duration ?? null,
          seg.nextConnection ?? null,
          seg.cabin ?? null,
          seg.stops ?? 0,
          seg.lagDays ?? 0,
          seg.bookingCode ?? null
        )
      }

      return awardId
    })
  }

  searchAwards(params: SearchParams): AwardWithSegments[] {
    const from = params.fromCity.toUpperCase()
    const to = params.toCity.toUpperCase()

    const clauses: string[] = []
    const sqlParams: Array<string | number> = []

    if (params.direction === 'roundtrip') {
      clauses.push('((fromCity = ? AND toCity = ?) OR (fromCity = ? AND toCity = ?))')
      sqlParams.push(from, to, to, from)
    } else {
      clauses.push('(fromCity = ? AND toCity = ?)')
      sqlParams.push(from, to)
    }

    clauses.push('date BETWEEN ? AND ?')
    sqlParams.push(params.startDate, params.endDate)

    clauses.push('quantity >= ?')
    sqlParams.push(params.quantity)

    if (params.cabins && params.cabins.length > 0) {
      const placeholders = params.cabins.map(() => '?').join(',')
      clauses.push(`cabin IN (${placeholders})`)
      sqlParams.push(...params.cabins)
    }

    if (params.engines && params.engines.length > 0) {
      const placeholders = params.engines.map(() => '?').join(',')
      clauses.push(`engine IN (${placeholders})`)
      sqlParams.push(...params.engines.map((e) => e.toUpperCase()))
    }

    let sql = `SELECT * FROM awards WHERE ${clauses.join(' AND ')} ORDER BY date ASC, id ASC`
    if (params.limit !== undefined) {
      sql += ' LIMIT ?'
      sqlParams.push(params.limit)
    }

    const awards = this.db.prepare(sql).all(...sqlParams) as unknown as AwardRow[]
    if (awards.length === 0) {
      return []
    }

    // Batch-load all segments for matched awards to avoid N+1 queries
    const awardIds = awards.map((a) => a.id)
    const idPlaceholders = awardIds.map(() => '?').join(',')
    const segments = this.db
      .prepare(
        `SELECT * FROM segments WHERE awardId IN (${idPlaceholders}) ORDER BY awardId ASC, position ASC`
      )
      .all(...awardIds) as unknown as SegmentRow[]

    const segmentsByAward = new Map<number, SegmentRow[]>()
    for (const seg of segments) {
      let list = segmentsByAward.get(seg.awardId)
      if (!list) {
        list = []
        segmentsByAward.set(seg.awardId, list)
      }
      list.push(seg)
    }

    return awards.map((award) => ({
      ...award,
      segments: segmentsByAward.get(award.id) ?? []
    }))
  }

  getStats(): DbStats {
    const reqCountRow = this.db
      .prepare('SELECT COUNT(*) AS count FROM requests')
      .get() as { count: number }
    const awardCountRow = this.db
      .prepare('SELECT COUNT(*) AS count FROM awards')
      .get() as { count: number }

    const routes = this.db
      .prepare(
        `SELECT
          engine,
          fromCity,
          toCity,
          COUNT(*) AS awardCount,
          MIN(date) AS minDate,
          MAX(date) AS maxDate,
          MAX(updatedAt) AS lastUpdated
        FROM awards
        GROUP BY engine, fromCity, toCity
        ORDER BY engine ASC, fromCity ASC, toCity ASC`
      )
      .all() as unknown as RouteStatRow[]

    return {
      totalRequests: Number(reqCountRow.count),
      totalAwards: Number(awardCountRow.count),
      routes
    }
  }

  listRequests(engine?: string): RequestRow[] {
    if (engine) {
      return this.db
        .prepare('SELECT * FROM requests WHERE engine = ? ORDER BY id ASC')
        .all(engine.toUpperCase()) as unknown as RequestRow[]
    }
    return this.db
      .prepare('SELECT * FROM requests ORDER BY id ASC')
      .all() as unknown as RequestRow[]
  }

  getRequestsToParse(options?: { engine?: string; force?: boolean }): RequestRow[] {
    const force = options?.force ?? false
    const engine = options?.engine?.toUpperCase()
    const params: string[] = []

    let sql = force
      ? 'SELECT * FROM requests'
      : 'SELECT requests.* FROM requests LEFT JOIN awards ON requests.id = awards.requestId WHERE awards.requestId IS NULL'

    if (engine) {
      sql += force ? ' WHERE requests.engine = ?' : ' AND requests.engine = ?'
      params.push(engine)
    }
    sql += ' ORDER BY requests.id ASC'

    return this.db.prepare(sql).all(...params) as unknown as RequestRow[]
  }

  findExistingRequest(query: {
    engine: string
    fromCity: string
    toCity: string
    departDate: string
    returnDate: string | null
    cabin: string | null
    quantity: number
  }): RequestRow | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM requests
         WHERE engine = ? AND fromCity = ? AND toCity = ? AND departDate = ?
           AND (returnDate IS ? OR returnDate = ?)
           AND (cabin IS ? OR cabin = ?)
           AND quantity >= ?
         ORDER BY id DESC
         LIMIT 1`
      )
      .get(
        query.engine.toUpperCase(),
        query.fromCity.toUpperCase(),
        query.toCity.toUpperCase(),
        query.departDate,
        query.returnDate,
        query.returnDate,
        query.cabin,
        query.cabin,
        query.quantity
      ) as unknown as RequestRow | undefined
    return row
  }

  deleteAwardsForRequest(requestId: number): number {
    const res = this.db.prepare('DELETE FROM awards WHERE requestId = ?').run(requestId)
    return Number(res.changes)
  }

  deleteRequest(requestId: number): boolean {
    const res = this.db.prepare('DELETE FROM requests WHERE id = ?').run(requestId)
    return Number(res.changes) > 0
  }
}
