import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { parseCashFees } from '../core/Award.js'
import { computeLongestSegmentCabin } from '../core/parserUtils.js'
import { addDays, daysBetween } from '../core/utils.js'
import {
  expandMetroCode,
  expandMultiAirportFilterCodes,
  expandMultiRequestCoverageCodes,
  expandRequestCoverageCodes,
  getMetro
} from '../data/metros.js'
import { getAllAirlines } from '../data/store.js'
import type {
  AwardInput,
  AwardRow,
  AwardWithSegments,
  Cabin,
  CalendarDaySummary,
  CalendarResponse,
  CoverageState,
  DateCoverageEntry,
  DayEngineSummary,
  DbStats,
  LegDirection,
  OfferInput,
  OfferRow,
  OfferStatus,
  RequestInput,
  RequestRow,
  RequestScopeKey,
  RibbonDayItem,
  RibbonEnginePrice,
  RibbonResponse,
  RouteStatRow,
  ScratchpadItemRow,
  ScratchpadItemWithSync,
  ScratchpadRole,
  ScratchpadSyncState,
  ScratchpadUpsertInput,
  SearchFilterParams,
  SearchPageResult,
  SearchParams,
  SegmentInput,
  SegmentRow
} from '../types.js'
import { initializeSchema, type SchemaInitOptions } from './schema.js'

const CABIN_SORT_ORDER: Record<Cabin, number> = {
  first: 0,
  business: 1,
  premium: 2,
  economy: 3
}

function resolveOriginCodes(params: { fromCity: string; fromCities?: readonly string[] }): string[] {
  const raw =
    params.fromCities && params.fromCities.length > 0 ? params.fromCities : [params.fromCity]
  return [...new Set(raw.map((c) => c.trim().toUpperCase()).filter(Boolean))]
}

function resolveDestCodes(params: { toCity: string; toCities?: readonly string[] }): string[] {
  const raw = params.toCities && params.toCities.length > 0 ? params.toCities : [params.toCity]
  return [...new Set(raw.map((c) => c.trim().toUpperCase()).filter(Boolean))]
}

function normalizeFlightDesignatorDb(flight: string, airline?: string): string {
  const cleaned = flight.trim().toUpperCase().replace(/[\s-]+/g, '')
  const match = /^([A-Z0-9]{2})(\d+)$/.exec(cleaned)
  if (match) {
    return `${match[1]}${Number.parseInt(match[2], 10)}`
  }
  if (airline && /^\d+$/.test(cleaned)) {
    return `${airline.trim().toUpperCase()}${Number.parseInt(cleaned, 10)}`
  }
  return cleaned
}

function buildPhysicalFlightKeyFromSegments(segments: readonly SegmentRow[]): string {
  return segments
    .map(
      (s) =>
        `${s.date}:${s.fromCity.toUpperCase()}-${s.toCity.toUpperCase()}:${normalizeFlightDesignatorDb(s.flight, s.airline)}`
    )
    .join('|')
}

function buildScheduleKeyFromSegments(segments: readonly SegmentRow[]): string {
  return segments
    .map(
      (s) =>
        `${s.date}:${s.fromCity.toUpperCase()}-${s.toCity.toUpperCase()}:${s.departure}-${s.arrival}`
    )
    .join('|')
}

const DEFAULT_STALE_AFTER_HOURS = 24 * 7

export function chunkArray<T>(items: readonly T[], chunkSize = 400): T[][] {
  if (items.length === 0) return []
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize))
  }
  return chunks
}

function parseSegmentCabinsJson(raw: string, fallback: Cabin): Cabin[] {
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as Cabin[]
    }
  } catch {
    // ignore malformed JSON
  }
  return [fallback]
}

interface RawOfferDbRow extends Omit<OfferRow, 'segmentCabins'> {
  segmentCabins: string
}

function hydrateOfferRow(raw: RawOfferDbRow): OfferRow {
  return {
    ...raw,
    segmentCabins: parseSegmentCabinsJson(raw.segmentCabins, raw.cabin)
  }
}

interface AwardQueryRow extends AwardRow {
  reqCapturedAt: string | null
  reqStatus: RequestRow['status'] | null
  reqAccountScope: string | null
  reqPartners: number | null
  reqFromCity: string | null
  reqToCity: string | null
  reqDepartDate: string | null
  reqReturnDate: string | null
  reqCabin: string | null
  reqQuantity: number | null
}

export class FlightplanDb {
  private readonly db: DatabaseSync
  private txDepth = 0
  readonly schemaBackupPath: string | null

  constructor(
    dbPath = 'db/database.sqlite3',
    schemaOptions: Omit<SchemaInitOptions, 'isMemory' | 'dbPath'> = {}
  ) {
    const isMemory = dbPath === ':memory:'
    if (!isMemory) {
      const dir = path.dirname(dbPath)
      if (dir && dir !== '.' && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
    }
    this.db = new DatabaseSync(dbPath)
    try {
      const initResult = initializeSchema(this.db, {
        ...schemaOptions,
        isMemory,
        dbPath
      })
      this.schemaBackupPath = initResult.backupPath
    } catch (err) {
      this.db.close()
      throw err
    }
  }

  get raw(): DatabaseSync {
    return this.db
  }

  getSchemaVersion(): number {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    return Number(row.user_version)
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
      this.db.exec('DELETE FROM scratchpad_items;')
      this.db.exec('DELETE FROM offers;')
      this.db.exec('DELETE FROM segments;')
      this.db.exec('DELETE FROM awards;')
      this.db.exec('DELETE FROM requests;')
    })
  }

  insertRequest(input: RequestInput): number {
    const capturedAt = input.capturedAt ?? new Date().toISOString()
    const status = input.status ?? 'success'
    const isLatestSuccess = input.isLatestSuccess ?? (status === 'success')
    const accountScope = input.accountScope ?? 'default'

    const stmt = this.db.prepare(`
      INSERT INTO requests (
        engine, accountScope, partners, fromCity, toCity, departDate, returnDate,
        cabin, quantity, assets, source, status, errorMessage, capturedAt,
        parsedAt, parserVersion, contentHash, offerCount, isLatestSuccess
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const result = stmt.run(
      input.engine.toUpperCase(),
      accountScope,
      input.partners ? 1 : 0,
      input.fromCity.toUpperCase(),
      input.toCity.toUpperCase(),
      input.departDate,
      input.returnDate ?? null,
      input.cabin ?? null,
      input.quantity ?? 1,
      input.assets,
      input.source ?? 'search',
      status,
      input.errorMessage ?? null,
      capturedAt,
      input.parsedAt ?? null,
      input.parserVersion ?? null,
      input.contentHash ?? null,
      input.offerCount ?? 0,
      isLatestSuccess ? 1 : 0
    )
    const id = Number(result.lastInsertRowid)
    if (status === 'success') {
      this.recomputeLatestSuccessForScope({
        engine: input.engine.toUpperCase(),
        accountScope,
        partners: Boolean(input.partners),
        fromCity: input.fromCity.toUpperCase(),
        toCity: input.toCity.toUpperCase(),
        departDate: input.departDate,
        returnDate: input.returnDate ?? null,
        cabin: input.cabin ?? null,
        quantity: input.quantity ?? 1
      })
    }
    return id
  }

  recomputeLatestSuccessForScope(scope: RequestScopeKey): void {
    this.transaction(() => {
      this.db
        .prepare(
          `UPDATE requests
           SET isLatestSuccess = 0
           WHERE engine = ? AND accountScope = ? AND partners = ?
             AND fromCity = ? AND toCity = ? AND departDate = ?
             AND returnDate IS ? AND cabin IS ? AND quantity = ?`
        )
        .run(
          scope.engine.toUpperCase(),
          scope.accountScope,
          scope.partners ? 1 : 0,
          scope.fromCity.toUpperCase(),
          scope.toCity.toUpperCase(),
          scope.departDate,
          scope.returnDate ?? null,
          scope.cabin ?? null,
          scope.quantity
        )

      const winner = this.db
        .prepare(
          `SELECT id FROM requests
           WHERE status = 'success'
             AND engine = ? AND accountScope = ? AND partners = ?
             AND fromCity = ? AND toCity = ? AND departDate = ?
             AND returnDate IS ? AND cabin IS ? AND quantity = ?
           ORDER BY capturedAt DESC, id DESC
           LIMIT 1`
        )
        .get(
          scope.engine.toUpperCase(),
          scope.accountScope,
          scope.partners ? 1 : 0,
          scope.fromCity.toUpperCase(),
          scope.toCity.toUpperCase(),
          scope.departDate,
          scope.returnDate ?? null,
          scope.cabin ?? null,
          scope.quantity
        ) as { id: number } | undefined

      if (winner) {
        this.db.prepare('UPDATE requests SET isLatestSuccess = 1 WHERE id = ?').run(winner.id)
      }
    })
  }

  private getScopeForRequest(requestId: number): RequestScopeKey | null {
    const row = this.db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId) as
      | RequestRow
      | undefined
    if (!row) return null
    return {
      engine: row.engine,
      accountScope: row.accountScope,
      partners: Boolean(row.partners),
      fromCity: row.fromCity,
      toCity: row.toCity,
      departDate: row.departDate,
      returnDate: row.returnDate,
      cabin: (row.cabin as Cabin | null) ?? null,
      quantity: row.quantity
    }
  }

  markRequestSuccess(
    requestId: number,
    meta: { parsedAt?: string; parserVersion?: string | null; offerCount: number }
  ): void {
    const parsedAt = meta.parsedAt ?? new Date().toISOString()
    this.transaction(() => {
      this.db
        .prepare(
          `UPDATE requests
           SET status = 'success',
               errorMessage = NULL,
               parsedAt = ?,
               parserVersion = ?,
               offerCount = ?,
               updatedAt = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(parsedAt, meta.parserVersion ?? null, meta.offerCount, requestId)

      const scope = this.getScopeForRequest(requestId)
      if (scope) {
        this.recomputeLatestSuccessForScope(scope)
      }
    })
  }

  markRequestFailed(requestId: number, errorMessage: string, parsedAt?: string): void {
    const ts = parsedAt ?? new Date().toISOString()
    this.transaction(() => {
      this.db
        .prepare(
          `UPDATE requests
           SET status = 'failed',
               errorMessage = ?,
               parsedAt = ?,
               isLatestSuccess = 0,
               updatedAt = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(errorMessage, ts, requestId)

      const scope = this.getScopeForRequest(requestId)
      if (scope) {
        this.recomputeLatestSuccessForScope(scope)
      }
    })
  }

  findDuplicateRequestByHash(
    scope: RequestScopeKey,
    contentHash: string
  ): RequestRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM requests
         WHERE status = 'success'
           AND contentHash = ?
           AND engine = ? AND accountScope = ? AND partners = ?
           AND fromCity = ? AND toCity = ? AND departDate = ?
           AND returnDate IS ? AND cabin IS ? AND quantity = ?
         ORDER BY id DESC
         LIMIT 1`
      )
      .get(
        contentHash,
        scope.engine.toUpperCase(),
        scope.accountScope,
        scope.partners ? 1 : 0,
        scope.fromCity.toUpperCase(),
        scope.toCity.toUpperCase(),
        scope.departDate,
        scope.returnDate ?? null,
        scope.cabin ?? null,
        scope.quantity
      ) as RequestRow | undefined
  }

  findFreshSuccessfulRequest(
    scope: RequestScopeKey,
    ttlHours: number,
    nowIso = new Date().toISOString()
  ): RequestRow | undefined {
    const cutoffMs = Date.parse(nowIso) - ttlHours * 3600 * 1000
    const cutoffIso = new Date(cutoffMs).toISOString()
    return this.db
      .prepare(
        `SELECT * FROM requests
         WHERE status = 'success'
           AND isLatestSuccess = 1
           AND capturedAt >= ?
           AND engine = ? AND accountScope = ? AND partners = ?
           AND fromCity = ? AND toCity = ? AND departDate = ?
           AND returnDate IS ? AND cabin IS ? AND quantity = ?
         ORDER BY capturedAt DESC, id DESC
         LIMIT 1`
      )
      .get(
        cutoffIso,
        scope.engine.toUpperCase(),
        scope.accountScope,
        scope.partners ? 1 : 0,
        scope.fromCity.toUpperCase(),
        scope.toCity.toUpperCase(),
        scope.departDate,
        scope.returnDate ?? null,
        scope.cabin ?? null,
        scope.quantity
      ) as RequestRow | undefined
  }

  insertAwardWithSegments(
    award: AwardInput,
    segments: SegmentInput[],
    offers?: OfferInput[]
  ): number {
    return this.transaction(() => {
      const normalizedEngine = award.engine.toUpperCase()
      const legDirection: LegDirection = award.legDirection ?? 'outbound'
      const longestCabin =
        award.longestCabin ?? computeLongestSegmentCabin(segments) ?? award.cabin

      const awardStmt = this.db.prepare(`
        INSERT INTO awards (
          requestId, engine, partner, fromCity, toCity, date, cabin, longestCabin,
          mixed, duration, stops, quantity, mileage, fees, fares,
          itineraryKey, legDirection, capturedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const awardResult = awardStmt.run(
        award.requestId ?? null,
        normalizedEngine,
        award.partner ? 1 : 0,
        award.fromCity.toUpperCase(),
        award.toCity.toUpperCase(),
        award.date,
        award.cabin,
        longestCabin,
        award.mixed ? 1 : 0,
        award.duration ?? null,
        award.stops ?? Math.max(0, segments.length - 1),
        award.quantity ?? 1,
        award.mileage ?? null,
        award.fees ?? null,
        award.fares,
        award.itineraryKey ?? null,
        legDirection,
        award.capturedAt ?? null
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

      const offerRows: OfferInput[] =
        offers && offers.length > 0
          ? offers
          : this.synthesizeOffersFromAward(award, segments, longestCabin, legDirection)

      const offerStmt = this.db.prepare(`
        INSERT INTO offers (
          awardId, requestId, engine, legDirection, fareCode, fareName, saver,
          cabin, segmentCabins, longestCabin, mixed, status,
          requestedPassengers, seatsKnown, seatsExact, mileage,
          cashAmount, cashCurrency, fees, pricingBasis, isConfirmedPair
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)

      for (const offer of offerRows) {
        const parsedFees = parseCashFees(offer.fees ?? award.fees ?? null)
        offerStmt.run(
          awardId,
          offer.requestId ?? award.requestId ?? null,
          offer.engine.toUpperCase(),
          offer.legDirection,
          offer.fareCode,
          offer.fareName,
          offer.saver ? 1 : 0,
          offer.cabin,
          JSON.stringify(offer.segmentCabins),
          offer.longestCabin ?? longestCabin,
          offer.mixed ? 1 : 0,
          offer.status,
          offer.requestedPassengers,
          offer.seatsKnown ?? null,
          offer.seatsExact ? 1 : 0,
          offer.mileage ?? null,
          offer.cashAmount !== undefined ? offer.cashAmount : parsedFees.amount,
          offer.cashCurrency !== undefined ? offer.cashCurrency : parsedFees.currency,
          offer.fees ?? null,
          offer.pricingBasis ?? null,
          offer.isConfirmedPair ? 1 : 0
        )
      }

      return awardId
    })
  }

  private synthesizeOffersFromAward(
    award: AwardInput,
    segments: SegmentInput[],
    longestCabin: Cabin,
    legDirection: LegDirection
  ): OfferInput[] {
    const segmentCabins: Cabin[] =
      segments.length > 0
        ? segments.map((s) => (s.cabin ?? award.cabin) as Cabin)
        : [award.cabin]
    const tokens = award.fares
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean)
    const effective = tokens.length > 0 ? tokens : [`${award.cabin[0].toUpperCase()}S+`]
    const qty = award.quantity ?? 1

    return effective.map((raw) => {
      const last = raw.slice(-1)
      const waitlisted = last === '@'
      const code = last === '@' || last === '+' ? raw.slice(0, -1) : raw
      return {
        requestId: award.requestId ?? null,
        engine: award.engine.toUpperCase(),
        legDirection,
        fareCode: code,
        fareName: code,
        saver: !code.endsWith('1'),
        cabin: award.cabin,
        segmentCabins,
        longestCabin,
        mixed: award.mixed,
        status: waitlisted ? 'waitlisted' : 'open',
        requestedPassengers: qty,
        seatsKnown: qty,
        seatsExact: false,
        mileage: award.mileage ?? null,
        fees: award.fees ?? null,
        pricingBasis: null,
        isConfirmedPair: false
      }
    })
  }

  private loadSegmentsByAwardIds(awardIds: number[]): Map<number, SegmentRow[]> {
    const map = new Map<number, SegmentRow[]>()
    for (const chunk of chunkArray(awardIds, 400)) {
      const placeholders = chunk.map(() => '?').join(',')
      const rows = this.db
        .prepare(
          `SELECT * FROM segments
           WHERE awardId IN (${placeholders})
           ORDER BY awardId ASC, position ASC`
        )
        .all(...chunk) as unknown as SegmentRow[]
      for (const seg of rows) {
        let list = map.get(seg.awardId)
        if (!list) {
          list = []
          map.set(seg.awardId, list)
        }
        list.push(seg)
      }
    }
    return map
  }

  private loadOffersByAwardIds(awardIds: number[]): Map<number, OfferRow[]> {
    const map = new Map<number, OfferRow[]>()
    for (const chunk of chunkArray(awardIds, 400)) {
      const placeholders = chunk.map(() => '?').join(',')
      const rows = this.db
        .prepare(
          `SELECT * FROM offers
           WHERE awardId IN (${placeholders})
           ORDER BY awardId ASC, id ASC`
        )
        .all(...chunk) as unknown as RawOfferDbRow[]
      for (const raw of rows) {
        const offer = hydrateOfferRow(raw)
        let list = map.get(offer.awardId)
        if (!list) {
          list = []
          map.set(offer.awardId, list)
        }
        list.push(offer)
      }
    }
    return map
  }

  private getFailedScopeWarningsMap(): Map<string, string> {
    const rows = this.db
      .prepare(
        `SELECT r.engine, r.accountScope, r.partners, r.fromCity, r.toCity,
                r.departDate, r.returnDate, r.cabin, r.quantity, r.errorMessage, r.capturedAt
         FROM requests r
         WHERE r.status = 'failed'
           AND r.id = (
             SELECT r2.id FROM requests r2
             WHERE r2.engine = r.engine AND r2.accountScope = r.accountScope
               AND r2.partners = r.partners AND r2.fromCity = r.fromCity
               AND r2.toCity = r.toCity AND r2.departDate = r.departDate
               AND r2.returnDate IS r.returnDate AND r2.cabin IS r.cabin
               AND r2.quantity = r.quantity
             ORDER BY r2.capturedAt DESC, r2.id DESC
             LIMIT 1
           )`
      )
      .all() as Array<{
      engine: string
      accountScope: string
      partners: number
      fromCity: string
      toCity: string
      departDate: string
      returnDate: string | null
      cabin: string | null
      quantity: number
      errorMessage: string | null
      capturedAt: string
    }>

    const map = new Map<string, string>()
    for (const r of rows) {
      const key = `${r.engine}|${r.accountScope}|${r.partners}|${r.fromCity}|${r.toCity}|${r.departDate}|${r.returnDate ?? ''}|${r.cabin ?? ''}|${r.quantity}`
      map.set(
        key,
        r.errorMessage
          ? `Latest refresh failed (${r.capturedAt}): ${r.errorMessage}`
          : `Latest refresh failed (${r.capturedAt})`
      )
    }
    return map
  }

  private queryFilteredItineraries(params: SearchFilterParams): {
    matched: AwardWithSegments[]
    allPreAirlineMatched: AwardWithSegments[]
  } {
    const origins = resolveOriginCodes(params)
    const dests = resolveDestCodes(params)
    const from = origins[0] ?? params.fromCity.toUpperCase()
    const to = dests[0] ?? params.toCity.toUpperCase()
    const fromCodes = expandMultiAirportFilterCodes(origins)
    const toCodes = expandMultiAirportFilterCodes(dests)
    const fromPlaceholders = fromCodes.map(() => '?').join(',')
    const toPlaceholders = toCodes.map(() => '?').join(',')

    const clauses: string[] = ['(a.requestId IS NULL OR r.isLatestSuccess = 1)']
    const sqlParams: Array<string | number> = []

    if (params.direction === 'roundtrip') {
      clauses.push(
        `((a.fromCity IN (${fromPlaceholders}) AND a.toCity IN (${toPlaceholders})) OR (a.fromCity IN (${toPlaceholders}) AND a.toCity IN (${fromPlaceholders})))`
      )
      sqlParams.push(...fromCodes, ...toCodes, ...toCodes, ...fromCodes)
    } else {
      clauses.push(`(a.fromCity IN (${fromPlaceholders}) AND a.toCity IN (${toPlaceholders}))`)
      sqlParams.push(...fromCodes, ...toCodes)
    }

    if (params.date) {
      clauses.push('a.date = ?')
      sqlParams.push(params.date)
    } else {
      clauses.push('a.date BETWEEN ? AND ?')
      sqlParams.push(params.startDate, params.endDate)
    }

    if (params.engines && params.engines.length > 0) {
      const placeholders = params.engines.map(() => '?').join(',')
      clauses.push(`a.engine IN (${placeholders})`)
      sqlParams.push(...params.engines.map((e) => e.toUpperCase()))
    }

    if (params.showPartner === false) {
      clauses.push('a.partner = 0')
    }

    if (params.maxStops !== undefined && params.maxStops >= 0) {
      clauses.push('a.stops <= ?')
      sqlParams.push(params.maxStops)
    }

    const sql = `
      SELECT a.*,
             r.capturedAt AS reqCapturedAt,
             r.status AS reqStatus,
             r.accountScope AS reqAccountScope,
             r.partners AS reqPartners,
             r.fromCity AS reqFromCity,
             r.toCity AS reqToCity,
             r.departDate AS reqDepartDate,
             r.returnDate AS reqReturnDate,
             r.cabin AS reqCabin,
             r.quantity AS reqQuantity
      FROM awards a
      LEFT JOIN requests r ON a.requestId = r.id
      WHERE ${clauses.join(' AND ')}
      ORDER BY a.date ASC, a.id ASC
    `

    const awardRows = this.db.prepare(sql).all(...sqlParams) as unknown as AwardQueryRow[]
    if (awardRows.length === 0) {
      return { matched: [], allPreAirlineMatched: [] }
    }

    const awardIds = awardRows.map((a) => a.id)
    const segmentsByAward = this.loadSegmentsByAwardIds(awardIds)
    const offersByAward = this.loadOffersByAwardIds(awardIds)
    const failedWarnings = this.getFailedScopeWarningsMap()

    const requestedCabins =
      params.cabins && params.cabins.length > 0 ? new Set<Cabin>(params.cabins) : null
    const allowedAirlines =
      params.airlines && params.airlines.length > 0
        ? new Set(params.airlines.map((a) => a.toUpperCase()))
        : null
    const showWaitlisted = params.showWaitlisted ?? true
    const showNonSaver = params.showNonSaver ?? true
    const showMixedCabin = params.showMixedCabin ?? true

    const preAirline: AwardWithSegments[] = []
    const matched: AwardWithSegments[] = []

    for (const row of awardRows) {
      const allOffers = offersByAward.get(row.id) ?? []
      const matchingOffers = allOffers.filter((offer) => {
        if (!showWaitlisted && offer.status !== 'open') return false
        if (offer.seatsKnown === null || offer.seatsKnown < params.quantity) return false
        if (requestedCabins && !requestedCabins.has(offer.cabin)) return false
        if (!showNonSaver && offer.saver === 0) return false
        if (!showMixedCabin && offer.mixed === 1) return false
        return true
      })

      if (matchingOffers.length === 0) continue

      const segments = segmentsByAward.get(row.id) ?? []
      const scopeFrom = (row.reqFromCity ?? from).toUpperCase()
      const scopeTo = (row.reqToCity ?? to).toUpperCase()
      const scopeKey =
        row.requestId !== null
          ? `${row.engine}|${row.reqAccountScope ?? 'default'}|${row.reqPartners ?? 0}|${scopeFrom}|${scopeTo}|${row.reqDepartDate ?? ''}|${row.reqReturnDate ?? ''}|${row.reqCabin ?? ''}|${row.reqQuantity ?? 1}`
          : ''
      const refreshWarning = scopeKey ? failedWarnings.get(scopeKey) ?? null : null

      const matchingTokens = matchingOffers
        .map((o) => `${o.fareCode}${o.status === 'waitlisted' ? '@' : '+'}`)
        .join(' ')

      const item: AwardWithSegments = {
        id: row.id,
        requestId: row.requestId,
        engine: row.engine,
        partner: row.partner,
        fromCity: row.fromCity,
        toCity: row.toCity,
        date: row.date,
        cabin: matchingOffers[0].cabin,
        longestCabin: matchingOffers[0].longestCabin ?? row.longestCabin,
        mixed: matchingOffers.some((o) => o.mixed === 1) ? 1 : 0,
        duration: row.duration,
        stops: row.stops,
        quantity: Math.max(...matchingOffers.map((o) => o.seatsKnown ?? 0)),
        mileage: matchingOffers.reduce<number | null>((min, o) => {
          if (o.mileage === null) return min
          return min === null ? o.mileage : Math.min(min, o.mileage)
        }, null),
        fees: matchingOffers[0].fees ?? row.fees,
        fares: matchingTokens || row.fares,
        itineraryKey: row.itineraryKey,
        legDirection: row.legDirection,
        capturedAt: row.capturedAt ?? row.reqCapturedAt ?? null,
        updatedAt: row.updatedAt,
        requestStatus: row.reqStatus ?? null,
        refreshWarning,
        segments,
        offers: matchingOffers
      }

      preAirline.push(item)

      if (allowedAirlines) {
        const allAllowed = segments.every((seg) =>
          allowedAirlines.has(seg.airline.toUpperCase())
        )
        if (!allAllowed) continue
      }

      matched.push(item)
    }

    return { matched, allPreAirlineMatched: preAirline }
  }

  searchAwardsPage(params: SearchFilterParams): SearchPageResult {
    const { matched } = this.queryFilteredItineraries(params)
    const offset = Math.max(0, params.offset ?? 0)
    const limit = Math.min(5000, Math.max(1, params.limit ?? 100))
    const items = matched.slice(offset, offset + limit)
    const total = matched.length
    return {
      items,
      total,
      offset,
      limit,
      hasMore: offset + items.length < total,
      truncated: total > items.length
    }
  }

  searchAwards(params: SearchParams & Partial<SearchFilterParams>): AwardWithSegments[] {
    const page = this.searchAwardsPage({
      ...params,
      offset: params.offset ?? 0,
      limit: params.limit ?? 5000
    })
    return page.items
  }

  getCalendarSummary(params: SearchFilterParams): CalendarResponse {
    const { matched, allPreAirlineMatched } = this.queryFilteredItineraries(params)
    const staleAfterHours = params.staleAfterHours ?? DEFAULT_STALE_AFTER_HOURS
    const staleCutoffIso = new Date(Date.now() - staleAfterHours * 3600 * 1000).toISOString()

    // Extract operating airlines from pre-airline-filter matches so airline chips remain selectable
    const airlineNames = new Map<string, string>()
    for (const a of getAllAirlines()) {
      airlineNames.set(a.iata.toUpperCase(), a.name)
    }
    const airlineCodes = new Set<string>()
    for (const item of allPreAirlineMatched) {
      for (const seg of item.segments) {
        if (seg.airline) airlineCodes.add(seg.airline.toUpperCase())
      }
    }
    const operatingAirlines = [...airlineCodes]
      .map((code) => ({ code, name: airlineNames.get(code) ?? code }))
      .sort((a, b) => a.name.localeCompare(b.name))

    // Compute per-date coverage
    const origins = resolveOriginCodes(params)
    const dests = resolveDestCodes(params)
    const coverage = this.getCoverageForRange({
      fromCity: params.fromCity,
      toCity: params.toCity,
      fromCities: origins,
      toCities: dests,
      startDate: params.startDate,
      endDate: params.endDate,
      direction: params.direction,
      engines: params.engines,
      staleAfterHours
    })

    const searchFrom = origins.join(',')
    const searchTo = dests.join(',')
    const searchFromSet = new Set(expandMultiAirportFilterCodes(origins))
    const searchToSet = new Set(expandMultiAirportFilterCodes(dests))

    const byDate = new Map<string, AwardWithSegments[]>()
    let totalMatchingOffers = 0

    for (const item of matched) {
      totalMatchingOffers += item.offers.length
      let list = byDate.get(item.date)
      if (!list) {
        list = []
        byDate.set(item.date, list)
      }
      list.push(item)
    }

    const days: Record<string, CalendarDaySummary> = {}
    for (const [date, dayAwards] of byDate.entries()) {
      const byEngine = new Map<
        string,
        {
          cabins: Set<Cabin>
          longestCabins: Set<Cabin>
          hasMixedCabinMismatch: boolean
          confirmedCount: number
          waitlistedCount: number
          hasOutbound: boolean
          hasInbound: boolean
          confirmedPairCount: number
          latestCapturedAt: string | null
          hasStaleWarning: boolean
          hasRefreshFailureWarning: boolean
        }
      >()

      let dayOfferCount = 0
      for (const award of dayAwards) {
        dayOfferCount += award.offers.length
        const eng = award.engine.toUpperCase()
        let entry = byEngine.get(eng)
        if (!entry) {
          entry = {
            cabins: new Set<Cabin>(),
            longestCabins: new Set<Cabin>(),
            hasMixedCabinMismatch: false,
            confirmedCount: 0,
            waitlistedCount: 0,
            hasOutbound: false,
            hasInbound: false,
            confirmedPairCount: 0,
            latestCapturedAt: null,
            hasStaleWarning: false,
            hasRefreshFailureWarning: false
          }
          byEngine.set(eng, entry)
        }

        const isInbound =
          searchToSet.has(award.fromCity.toUpperCase()) &&
          searchFromSet.has(award.toCity.toUpperCase()) &&
          searchFrom !== searchTo
        if (isInbound) entry.hasInbound = true
        else entry.hasOutbound = true

        const hasOpen = award.offers.some((o) => o.status === 'open')
        const hasWaitlist = award.offers.some((o) => o.status === 'waitlisted')
        if (hasOpen) entry.confirmedCount += 1
        if (hasWaitlist) entry.waitlistedCount += 1
        if (award.offers.some((o) => o.isConfirmedPair === 1)) {
          entry.confirmedPairCount += 1
        }

        for (const o of award.offers) {
          entry.cabins.add(o.cabin)
          const lc = o.longestCabin ?? o.cabin
          entry.longestCabins.add(lc)
          if (o.mixed === 1 && CABIN_SORT_ORDER[lc] > CABIN_SORT_ORDER[o.cabin]) {
            entry.hasMixedCabinMismatch = true
          }
        }

        if (award.capturedAt) {
          if (!entry.latestCapturedAt || award.capturedAt > entry.latestCapturedAt) {
            entry.latestCapturedAt = award.capturedAt
          }
          if (award.capturedAt < staleCutoffIso) {
            entry.hasStaleWarning = true
          }
        }
        if (award.refreshWarning) {
          entry.hasRefreshFailureWarning = true
        }
      }

      // Overlay any failed refresh coverage warning for this date
      for (const cov of coverage[date] ?? []) {
        const entry = byEngine.get(cov.engine)
        if (entry && cov.lastAttemptStatus === 'failed') {
          entry.hasRefreshFailureWarning = true
        }
      }

      const summaries: DayEngineSummary[] = [...byEngine.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([engine, d]) => ({
          engine,
          cabins: [...d.cabins].sort((a, b) => CABIN_SORT_ORDER[a] - CABIN_SORT_ORDER[b]),
          longestCabins: [...d.longestCabins].sort(
            (a, b) => CABIN_SORT_ORDER[a] - CABIN_SORT_ORDER[b]
          ),
          hasMixedCabinMismatch: d.hasMixedCabinMismatch,
          confirmedCount: d.confirmedCount,
          waitlistedCount: d.waitlistedCount,
          hasOutbound: d.hasOutbound,
          hasInbound: d.hasInbound,
          confirmedPairCount: d.confirmedPairCount,
          latestCapturedAt: d.latestCapturedAt,
          hasStaleWarning: d.hasStaleWarning,
          hasRefreshFailureWarning: d.hasRefreshFailureWarning
        }))

      days[date] = {
        date,
        awardCount: dayAwards.length,
        offerCount: dayOfferCount,
        summaries
      }
    }

    return {
      range: { startDate: params.startDate, endDate: params.endDate },
      totalMatchingAwards: matched.length,
      totalMatchingOffers,
      operatingAirlines,
      days,
      coverage
    }
  }

  getCoverageForRange(params: {
    fromCity: string
    toCity: string
    fromCities?: readonly string[]
    toCities?: readonly string[]
    startDate: string
    endDate: string
    direction: SearchParams['direction']
    engines?: string[]
    staleAfterHours?: number
  }): Record<string, DateCoverageEntry[]> {
    const origins = resolveOriginCodes(params)
    const dests = resolveDestCodes(params)
    const from = origins.join(',')
    const to = dests.join(',')
    const reqFromCodes = expandMultiRequestCoverageCodes(origins)
    const reqToCodes = expandMultiRequestCoverageCodes(dests)
    const awardFromCodes = expandMultiAirportFilterCodes(origins)
    const awardToCodes = expandMultiAirportFilterCodes(dests)
    const reqFromSet = new Set(reqFromCodes)
    const reqToSet = new Set(reqToCodes)
    const awardFromSet = new Set(awardFromCodes)
    const awardToSet = new Set(awardToCodes)

    const reqFromPh = reqFromCodes.map(() => '?').join(',')
    const reqToPh = reqToCodes.map(() => '?').join(',')

    const staleAfterHours = params.staleAfterHours ?? DEFAULT_STALE_AFTER_HOURS
    const staleCutoffIso = new Date(Date.now() - staleAfterHours * 3600 * 1000).toISOString()

    const clauses: string[] = [
      `((fromCity IN (${reqFromPh}) AND toCity IN (${reqToPh})) OR (fromCity IN (${reqToPh}) AND toCity IN (${reqFromPh})))`,
      '(departDate BETWEEN ? AND ? OR (returnDate IS NOT NULL AND returnDate BETWEEN ? AND ?))'
    ]
    const sqlParams: Array<string | number> = [
      ...reqFromCodes,
      ...reqToCodes,
      ...reqToCodes,
      ...reqFromCodes,
      params.startDate,
      params.endDate,
      params.startDate,
      params.endDate
    ]

    if (params.engines && params.engines.length > 0) {
      const placeholders = params.engines.map(() => '?').join(',')
      clauses.push(`engine IN (${placeholders})`)
      sqlParams.push(...params.engines.map((e) => e.toUpperCase()))
    }

    const reqRows = this.db
      .prepare(
        `SELECT * FROM requests WHERE ${clauses.join(' AND ')} ORDER BY capturedAt DESC, id DESC`
      )
      .all(...sqlParams) as unknown as RequestRow[]

    if (reqRows.length === 0) {
      return {}
    }

    // Track per-(date, engine, direction) latest success & latest attempt
    const map = new Map<
      string,
      {
        date: string
        engine: string
        direction: LegDirection
        latestSuccess: RequestRow | null
        latestAttempt: RequestRow | null
      }
    >()

    const recordObs = (date: string, engine: string, direction: LegDirection, row: RequestRow) => {
      if (date < params.startDate || date > params.endDate) return
      const key = `${date}|${engine}|${direction}`
      let entry = map.get(key)
      if (!entry) {
        entry = { date, engine, direction, latestSuccess: null, latestAttempt: null }
        map.set(key, entry)
      }
      if (!entry.latestAttempt) {
        entry.latestAttempt = row
      }
      if (row.status === 'success' && !entry.latestSuccess) {
        entry.latestSuccess = row
      }
    }

    for (const row of reqRows) {
      const eng = row.engine.toUpperCase()
      const rowFrom = row.fromCity.toUpperCase()
      const rowTo = row.toCity.toUpperCase()
      if (reqFromSet.has(rowFrom) && reqToSet.has(rowTo)) {
        if (row.source === 'seed' && row.returnDate && row.returnDate > row.departDate) {
          // Seeded range requests represent checks across dates that have awards, plus explicit empty/failed
          const awardDates = this.db
            .prepare(`SELECT DISTINCT date, fromCity, toCity FROM awards WHERE requestId = ?`)
            .all(row.id) as Array<{ date: string; fromCity: string; from_city?: string; toCity: string }>
          for (const ad of awardDates) {
            const dir: LegDirection =
              awardToSet.has(ad.fromCity.toUpperCase()) &&
              awardFromSet.has(ad.toCity.toUpperCase()) &&
              from !== to
                ? 'inbound'
                : 'outbound'
            recordObs(ad.date, eng, dir, row)
          }
        } else {
          recordObs(row.departDate, eng, 'outbound', row)
          if (params.direction === 'roundtrip' && row.returnDate) {
            recordObs(row.returnDate, eng, 'inbound', row)
          }
        }
      } else if (params.direction === 'roundtrip' && reqToSet.has(rowFrom) && reqFromSet.has(rowTo)) {
        recordObs(row.departDate, eng, 'inbound', row)
      }
    }

    const awardFromPh = awardFromCodes.map(() => '?').join(',')
    const awardToPh = awardToCodes.map(() => '?').join(',')

    // Count actual offers on each date per engine/direction
    const outboundOfferCountStmt = this.db.prepare(
      `SELECT COUNT(*) AS count
       FROM offers o
       JOIN awards a ON o.awardId = a.id
       LEFT JOIN requests r ON a.requestId = r.id
       WHERE (a.requestId IS NULL OR r.isLatestSuccess = 1)
         AND a.engine = ? AND a.date = ?
         AND a.fromCity IN (${awardFromPh}) AND a.toCity IN (${awardToPh})`
    )
    const inboundOfferCountStmt = this.db.prepare(
      `SELECT COUNT(*) AS count
       FROM offers o
       JOIN awards a ON o.awardId = a.id
       LEFT JOIN requests r ON a.requestId = r.id
       WHERE (a.requestId IS NULL OR r.isLatestSuccess = 1)
         AND a.engine = ? AND a.date = ?
         AND a.fromCity IN (${awardToPh}) AND a.toCity IN (${awardFromPh})`
    )

    const out: Record<string, DateCoverageEntry[]> = {}
    for (const entry of map.values()) {
      const countRow = (
        entry.direction === 'outbound'
          ? outboundOfferCountStmt.get(entry.engine, entry.date, ...awardFromCodes, ...awardToCodes)
          : inboundOfferCountStmt.get(entry.engine, entry.date, ...awardToCodes, ...awardFromCodes)
      ) as {
        count: number
      }
      const offerCount = Number(countRow.count)

      let state: CoverageState = 'unchecked'
      if (entry.latestSuccess) {
        if (entry.latestSuccess.capturedAt < staleCutoffIso) {
          state = 'stale'
        } else if (offerCount > 0) {
          state = 'available'
        } else {
          state = 'checked-empty'
        }
      } else if (entry.latestAttempt?.status === 'failed') {
        state = 'failed'
      }

      const item: DateCoverageEntry = {
        date: entry.date,
        engine: entry.engine,
        direction: entry.direction,
        state,
        capturedAt: entry.latestSuccess?.capturedAt ?? null,
        lastAttemptAt: entry.latestAttempt?.capturedAt ?? null,
        lastAttemptStatus:
          entry.latestAttempt?.status === 'success' || entry.latestAttempt?.status === 'failed'
            ? entry.latestAttempt.status
            : null,
        lastAttemptError: entry.latestAttempt?.errorMessage ?? null,
        offerCount
      }

      if (!out[entry.date]) out[entry.date] = []
      out[entry.date].push(item)
    }

    return out
  }

  getSevenDayRibbon(params: {
    fromCity: string
    toCity: string
    fromCities?: readonly string[]
    toCities?: readonly string[]
    selectedDate?: string
    startDate?: string
    endDate?: string
    quantity: number
    cabin?: Cabin | null
    engines?: string[]
    showPartner?: boolean
    showWaitlisted?: boolean
    maxStops?: number
    radiusDays?: number
    staleAfterHours?: number
  }): RibbonResponse {
    const origins = resolveOriginCodes(params)
    const dests = resolveDestCodes(params)
    const hasExplicitRange = Boolean(params.startDate)
    let startDate: string
    let endDate: string
    let selectedDate: string
    const targetDates: string[] = []

    if (hasExplicitRange && params.startDate) {
      startDate = params.startDate
      const rawEnd = params.endDate ?? params.startDate
      const clampedSpan = Math.min(30, Math.max(0, daysBetween(startDate, rawEnd)))
      endDate = addDays(startDate, clampedSpan)
      selectedDate = params.selectedDate ?? startDate
      for (let i = 0; i <= clampedSpan; i++) {
        targetDates.push(addDays(startDate, i))
      }
    } else {
      selectedDate = params.selectedDate!
      const radius = Math.min(7, Math.max(0, params.radiusDays ?? 3))
      startDate = addDays(selectedDate, -radius)
      endDate = addDays(selectedDate, radius)
      for (let offset = -radius; offset <= radius; offset++) {
        targetDates.push(addDays(selectedDate, offset))
      }
    }

    const staleAfterHours = params.staleAfterHours ?? DEFAULT_STALE_AFTER_HOURS

    const filterParams: SearchFilterParams = {
      fromCity: origins[0] ?? params.fromCity,
      toCity: dests[0] ?? params.toCity,
      fromCities: origins,
      toCities: dests,
      startDate,
      endDate,
      direction: 'oneway',
      quantity: params.quantity,
      cabins: params.cabin ? [params.cabin] : undefined,
      engines: params.engines,
      showPartner: params.showPartner,
      showWaitlisted: params.showWaitlisted,
      maxStops: params.maxStops,
      staleAfterHours
    }

    const { matched } = this.queryFilteredItineraries(filterParams)
    const coverage = this.getCoverageForRange({
      fromCity: origins[0] ?? params.fromCity,
      toCity: dests[0] ?? params.toCity,
      fromCities: origins,
      toCities: dests,
      startDate,
      endDate,
      direction: 'oneway',
      engines: params.engines,
      staleAfterHours
    })

    const awardsByDate = new Map<string, AwardWithSegments[]>()
    for (const item of matched) {
      let list = awardsByDate.get(item.date)
      if (!list) {
        list = []
        awardsByDate.set(item.date, list)
      }
      list.push(item)
    }

    const days: RibbonDayItem[] = []
    for (const date of targetDates) {
      const dayAwards = awardsByDate.get(date) ?? []
      const dayCoverage = (coverage[date] ?? []).filter((c) => c.direction === 'outbound')

      let lowestMileage: number | null = null
      let lowestFees: string | null = null
      let lowestCabin: Cabin | null = null
      let latestCapturedAt: string | null = null
      let offerCount = 0

      const byEngine = new Map<
        string,
        {
          minMileage: number | null
          fees: string | null
          cabins: Set<Cabin>
          hasOpen: boolean
          hasWaitlisted: boolean
          capturedAt: string | null
          state: CoverageState
        }
      >()

      for (const cov of dayCoverage) {
        byEngine.set(cov.engine.toUpperCase(), {
          minMileage: null,
          fees: null,
          cabins: new Set<Cabin>(),
          hasOpen: false,
          hasWaitlisted: false,
          capturedAt: cov.capturedAt ?? cov.lastAttemptAt,
          state: cov.state
        })
        const ts = cov.capturedAt ?? cov.lastAttemptAt
        if (ts && (!latestCapturedAt || ts > latestCapturedAt)) {
          latestCapturedAt = ts
        }
      }

      for (const award of dayAwards) {
        const eng = award.engine.toUpperCase()
        let engEntry = byEngine.get(eng)
        if (!engEntry) {
          engEntry = {
            minMileage: null,
            fees: null,
            cabins: new Set<Cabin>(),
            hasOpen: false,
            hasWaitlisted: false,
            capturedAt: award.capturedAt,
            state: 'available'
          }
          byEngine.set(eng, engEntry)
        } else {
          engEntry.state = engEntry.state === 'stale' ? 'stale' : 'available'
        }

        if (award.capturedAt) {
          if (!engEntry.capturedAt || award.capturedAt > engEntry.capturedAt) {
            engEntry.capturedAt = award.capturedAt
          }
          if (!latestCapturedAt || award.capturedAt > latestCapturedAt) {
            latestCapturedAt = award.capturedAt
          }
        }

        for (const offer of award.offers) {
          offerCount += 1
          engEntry.cabins.add(offer.cabin)
          if (offer.status === 'open') engEntry.hasOpen = true
          if (offer.status === 'waitlisted') engEntry.hasWaitlisted = true

          if (offer.mileage !== null) {
            if (engEntry.minMileage === null || offer.mileage < engEntry.minMileage) {
              engEntry.minMileage = offer.mileage
              engEntry.fees = offer.fees
            }
            // Prefer open offers when computing day's headline lowestMileage
            const isBetterHeadline =
              lowestMileage === null ||
              offer.mileage < lowestMileage ||
              (offer.mileage === lowestMileage &&
                lowestCabin !== null &&
                CABIN_SORT_ORDER[offer.cabin] < CABIN_SORT_ORDER[lowestCabin])
            if (isBetterHeadline) {
              lowestMileage = offer.mileage
              lowestFees = offer.fees
              lowestCabin = offer.cabin
            }
          } else if (lowestCabin === null) {
            lowestCabin = offer.cabin
          }
        }
      }

      let dayState: CoverageState = 'unchecked'
      if (dayAwards.length > 0) {
        const allStale =
          dayCoverage.length > 0 && dayCoverage.every((c) => c.state === 'stale')
        dayState = allStale ? 'stale' : 'available'
      } else if (dayCoverage.some((c) => c.state === 'checked-empty')) {
        dayState = 'checked-empty'
      } else if (dayCoverage.some((c) => c.state === 'stale')) {
        dayState = 'stale'
      } else if (dayCoverage.some((c) => c.state === 'failed')) {
        dayState = 'failed'
      }

      const engines: RibbonEnginePrice[] = [...byEngine.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([engine, e]) => ({
          engine,
          minMileage: e.minMileage,
          fees: e.fees,
          cabins: [...e.cabins].sort((a, b) => CABIN_SORT_ORDER[a] - CABIN_SORT_ORDER[b]),
          hasOpen: e.hasOpen,
          hasWaitlisted: e.hasWaitlisted,
          capturedAt: e.capturedAt,
          state: e.state
        }))

      days.push({
        date,
        isSelected: date === selectedDate,
        lowestMileage,
        lowestFees,
        lowestCabin,
        awardCount: dayAwards.length,
        offerCount,
        state: dayState,
        latestCapturedAt,
        engines
      })
    }

    return {
      fromCity: origins[0] ?? params.fromCity.toUpperCase(),
      toCity: dests[0] ?? params.toCity.toUpperCase(),
      fromCities: origins,
      toCities: dests,
      selectedDate,
      startDate,
      endDate,
      cabin: params.cabin ?? null,
      quantity: params.quantity,
      days
    }
  }

  /**
   * Checks whether `(engine, fromCity, toCity, departDate)` already has a successful check
   * captured within the last `withinMinutes` (default 60).
   * - Single airport (`HND`) is covered by a recent check for `HND` OR its parent metro `TYO`.
   * - Virtual metro (`TYO`) is covered by a recent check for `TYO`, OR when every member airport (`HND` & `NRT`) has a recent check.
   */
  hasRecentSuccessfulCheck(params: {
    engine: string
    fromCity: string
    toCity: string
    departDate: string
    withinMinutes?: number
    nowMs?: number
  }): boolean {
    const withinMinutes = params.withinMinutes ?? 60
    if (withinMinutes <= 0) return false

    const nowMs = params.nowMs ?? Date.now()
    const cutoffIso = new Date(nowMs - withinMinutes * 60 * 1000).toISOString()
    const engine = params.engine.trim().toUpperCase()
    const fromUpper = params.fromCity.trim().toUpperCase()
    const toUpper = params.toCity.trim().toUpperCase()

    const fromMetro = getMetro(fromUpper)
    const toMetro = getMetro(toUpper)
    const requiredOrigins = fromMetro ? [...fromMetro.airports] : [fromUpper]
    const requiredDests = toMetro ? [...toMetro.airports] : [toUpper]

    const checkSinglePair = (origAirport: string, destAirport: string): boolean => {
      const origCovers = expandRequestCoverageCodes(origAirport)
      const destCovers = expandRequestCoverageCodes(destAirport)
      const oPh = origCovers.map(() => '?').join(',')
      const dPh = destCovers.map(() => '?').join(',')
      const row = this.db
        .prepare(
          `SELECT id FROM requests
           WHERE status = 'success'
             AND engine = ?
             AND departDate = ?
             AND capturedAt >= ?
             AND fromCity IN (${oPh})
             AND toCity IN (${dPh})
           LIMIT 1`
        )
        .get(engine, params.departDate, cutoffIso, ...origCovers, ...destCovers) as
        | { id: number }
        | undefined
      return Boolean(row)
    }

    // Fast check if exact metro/code request itself exists
    const directRow = this.db
      .prepare(
        `SELECT id FROM requests
         WHERE status = 'success'
           AND engine = ?
           AND departDate = ?
           AND capturedAt >= ?
           AND fromCity = ?
           AND toCity = ?
         LIMIT 1`
      )
      .get(engine, params.departDate, cutoffIso, fromUpper, toUpper) as { id: number } | undefined
    if (directRow) return true

    for (const o of requiredOrigins) {
      for (const d of requiredDests) {
        if (!checkSinglePair(o, d)) {
          return false
        }
      }
    }
    return true
  }

  listScratchpadItems(): ScratchpadItemWithSync[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM scratchpad_items
         ORDER BY flightDate ASC, departure ASC, id ASC`
      )
      .all() as unknown as ScratchpadItemRow[]

    if (rows.length === 0) return []

    return rows.map((item) => this.enrichScratchpadItemWithSync(item))
  }

  private enrichScratchpadItemWithSync(item: ScratchpadItemRow): ScratchpadItemWithSync {
    const engine = item.engine.toUpperCase()
    const origCovers = expandRequestCoverageCodes(item.fromCity)
    const destCovers = expandRequestCoverageCodes(item.toCity)
    const oPh = origCovers.map(() => '?').join(',')
    const dPh = destCovers.map(() => '?').join(',')

    const latestReq = this.db
      .prepare(
        `SELECT id, capturedAt FROM requests
         WHERE status = 'success'
           AND engine = ?
           AND departDate = ?
           AND fromCity IN (${oPh})
           AND toCity IN (${dPh})
         ORDER BY capturedAt DESC, id DESC
         LIMIT 1`
      )
      .get(engine, item.flightDate, ...origCovers, ...destCovers) as
      | { id: number; capturedAt: string }
      | undefined

    const activeAwards = this.db
      .prepare(
        `SELECT a.id, COALESCE(a.capturedAt, r.capturedAt) AS effectiveCapturedAt
         FROM awards a
         LEFT JOIN requests r ON a.requestId = r.id
         WHERE (a.requestId IS NULL OR r.isLatestSuccess = 1)
           AND a.engine = ?
           AND a.date = ?
           AND a.fromCity = ?
           AND a.toCity = ?`
      )
      .all(engine, item.flightDate, item.fromCity.toUpperCase(), item.toCity.toUpperCase()) as Array<{
      id: number
      effectiveCapturedAt: string | null
    }>

    let matchedOffer: OfferRow | null = null
    let matchedCapturedAt: string | null = null

    if (activeAwards.length > 0) {
      const awardIds = activeAwards.map((a) => a.id)
      const segsMap = this.loadSegmentsByAwardIds(awardIds)
      const offersMap = this.loadOffersByAwardIds(awardIds)
      const targetScheduleKey = `${item.flightDate}:${item.fromCity.toUpperCase()}-${item.toCity.toUpperCase()}:${item.departure}-${item.arrival}`

      for (const aw of activeAwards) {
        const segs = segsMap.get(aw.id) ?? []
        const physKey = buildPhysicalFlightKeyFromSegments(segs)
        const schedKey = buildScheduleKeyFromSegments(segs)
        if (physKey === item.physicalFlightKey || (segs.length === 1 && schedKey === targetScheduleKey)) {
          const cabinOffers = (offersMap.get(aw.id) ?? []).filter((o) => o.cabin === item.cabin)
          if (cabinOffers.length > 0) {
            const best = [...cabinOffers].sort((a, b) => {
              if (a.status !== b.status) return a.status === 'open' ? -1 : 1
              if (a.mileage !== b.mileage) {
                if (a.mileage === null) return 1
                if (b.mileage === null) return -1
                return a.mileage - b.mileage
              }
              return a.id - b.id
            })[0]
            matchedOffer = best
            matchedCapturedAt = aw.effectiveCapturedAt
            break
          }
        }
      }
    }

    if (matchedOffer) {
      const changed =
        matchedOffer.mileage !== item.snapshotMileage ||
        matchedOffer.seatsKnown !== item.snapshotSeatsKnown ||
        matchedOffer.status !== item.snapshotStatus
      const baselineTs = item.pinnedCapturedAt ?? item.createdAt
      const hasNewerCheck = Boolean(
        matchedCapturedAt && baselineTs && matchedCapturedAt > baselineTs
      )
      const syncState: ScratchpadSyncState = changed
        ? 'changed'
        : hasNewerCheck
          ? 'confirmed'
          : 'snapshot'

      return {
        ...item,
        syncState,
        latestMileage: matchedOffer.mileage,
        latestFees: matchedOffer.fees,
        latestCashAmount: matchedOffer.cashAmount,
        latestCashCurrency: matchedOffer.cashCurrency,
        latestSeatsKnown: matchedOffer.seatsKnown,
        latestSeatsExact: matchedOffer.seatsExact,
        latestStatus: matchedOffer.status,
        latestCapturedAt: matchedCapturedAt ?? item.pinnedCapturedAt
      }
    }

    const baselineTs = item.pinnedCapturedAt ?? item.createdAt
    if (latestReq && baselineTs && latestReq.capturedAt > baselineTs) {
      return {
        ...item,
        syncState: 'gone',
        latestMileage: null,
        latestFees: null,
        latestCashAmount: null,
        latestCashCurrency: null,
        latestSeatsKnown: 0,
        latestSeatsExact: 1,
        latestStatus: null,
        latestCapturedAt: latestReq.capturedAt
      }
    }

    return {
      ...item,
      syncState: 'snapshot',
      latestMileage: item.snapshotMileage,
      latestFees: item.snapshotFees,
      latestCashAmount: item.snapshotCashAmount,
      latestCashCurrency: item.snapshotCashCurrency,
      latestSeatsKnown: item.snapshotSeatsKnown,
      latestSeatsExact: item.snapshotSeatsExact,
      latestStatus: item.snapshotStatus,
      latestCapturedAt: item.pinnedCapturedAt
    }
  }

  upsertScratchpadItem(input: ScratchpadUpsertInput): ScratchpadItemWithSync {
    const now = new Date().toISOString()
    const role: ScratchpadRole = input.role === 'backup' ? 'backup' : 'primary'
    const seatsExact = input.snapshotSeatsExact ? 1 : 0
    const mixed = input.snapshotMixed ? 1 : 0
    const status: OfferStatus = input.snapshotStatus === 'waitlisted' ? 'waitlisted' : 'open'
    const parsedFees = parseCashFees(input.snapshotFees ?? null)
    const cashAmount =
      input.snapshotCashAmount !== undefined ? input.snapshotCashAmount : parsedFees.amount
    const cashCurrency =
      input.snapshotCashCurrency !== undefined ? input.snapshotCashCurrency : parsedFees.currency

    this.db
      .prepare(
        `INSERT INTO scratchpad_items (
          pinKey, role, engine, cabin, flightDate, fromCity, toCity,
          departure, arrival, duration, stops, totalLagDays,
          flightDesignators, carrierLabel, aircraftLabel, physicalFlightKey,
          snapshotMileage, snapshotFees, snapshotCashAmount, snapshotCashCurrency,
          snapshotSeatsKnown, snapshotSeatsExact, snapshotStatus,
          snapshotMixed, snapshotLongestCabin, pinnedCapturedAt,
          createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(pinKey) DO UPDATE SET
          role = excluded.role,
          snapshotMileage = excluded.snapshotMileage,
          snapshotFees = excluded.snapshotFees,
          snapshotCashAmount = excluded.snapshotCashAmount,
          snapshotCashCurrency = excluded.snapshotCashCurrency,
          snapshotSeatsKnown = excluded.snapshotSeatsKnown,
          snapshotSeatsExact = excluded.snapshotSeatsExact,
          snapshotStatus = excluded.snapshotStatus,
          snapshotMixed = excluded.snapshotMixed,
          snapshotLongestCabin = excluded.snapshotLongestCabin,
          pinnedCapturedAt = excluded.pinnedCapturedAt,
          updatedAt = excluded.updatedAt`
      )
      .run(
        input.pinKey.trim(),
        role,
        input.engine.trim().toUpperCase(),
        input.cabin,
        input.flightDate.trim(),
        input.fromCity.trim().toUpperCase(),
        input.toCity.trim().toUpperCase(),
        input.departure.trim(),
        input.arrival.trim(),
        input.duration ?? null,
        input.stops ?? 0,
        input.totalLagDays ?? 0,
        input.flightDesignators.trim(),
        input.carrierLabel.trim(),
        input.aircraftLabel ?? null,
        input.physicalFlightKey.trim(),
        input.snapshotMileage ?? null,
        input.snapshotFees ?? null,
        cashAmount ?? null,
        cashCurrency ?? null,
        input.snapshotSeatsKnown ?? null,
        seatsExact,
        status,
        mixed,
        input.snapshotLongestCabin ?? null,
        input.pinnedCapturedAt ?? null,
        now,
        now
      )

    const row = this.db
      .prepare('SELECT * FROM scratchpad_items WHERE pinKey = ?')
      .get(input.pinKey.trim()) as unknown as ScratchpadItemRow
    return this.enrichScratchpadItemWithSync(row)
  }

  updateScratchpadItemRole(id: number, role: ScratchpadRole): ScratchpadItemWithSync | null {
    const now = new Date().toISOString()
    const res = this.db
      .prepare('UPDATE scratchpad_items SET role = ?, updatedAt = ? WHERE id = ?')
      .run(role === 'backup' ? 'backup' : 'primary', now, id)
    if (Number(res.changes) === 0) return null
    const row = this.db
      .prepare('SELECT * FROM scratchpad_items WHERE id = ?')
      .get(id) as unknown as ScratchpadItemRow | undefined
    return row ? this.enrichScratchpadItemWithSync(row) : null
  }

  deleteScratchpadItem(id: number): boolean {
    const res = this.db.prepare('DELETE FROM scratchpad_items WHERE id = ?').run(id)
    return Number(res.changes) > 0
  }

  deleteScratchpadItemByPinKey(pinKey: string): boolean {
    const res = this.db.prepare('DELETE FROM scratchpad_items WHERE pinKey = ?').run(pinKey.trim())
    return Number(res.changes) > 0
  }

  clearScratchpad(): number {
    const res = this.db.prepare('DELETE FROM scratchpad_items').run()
    return Number(res.changes)
  }

  getStats(): DbStats {
    const reqCountRow = this.db
      .prepare('SELECT COUNT(*) AS count FROM requests')
      .get() as { count: number }
    const awardCountRow = this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM awards a
         LEFT JOIN requests r ON a.requestId = r.id
         WHERE a.requestId IS NULL OR r.isLatestSuccess = 1`
      )
      .get() as { count: number }
    const offerCountRow = this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM offers o
         JOIN awards a ON o.awardId = a.id
         LEFT JOIN requests r ON a.requestId = r.id
         WHERE a.requestId IS NULL OR r.isLatestSuccess = 1`
      )
      .get() as { count: number }

    const routes = this.db
      .prepare(
        `SELECT
          a.engine,
          a.fromCity,
          a.toCity,
          COUNT(DISTINCT a.id) AS awardCount,
          COUNT(o.id) AS offerCount,
          COUNT(DISTINCT a.date) AS checkedDatesCount,
          MIN(a.date) AS minDate,
          MAX(a.date) AS maxDate,
          MAX(COALESCE(a.capturedAt, r.capturedAt)) AS lastCapturedAt,
          MAX(a.updatedAt) AS lastUpdated
        FROM awards a
        LEFT JOIN requests r ON a.requestId = r.id
        LEFT JOIN offers o ON o.awardId = a.id
        WHERE a.requestId IS NULL OR r.isLatestSuccess = 1
        GROUP BY a.engine, a.fromCity, a.toCity
        ORDER BY a.engine ASC, a.fromCity ASC, a.toCity ASC`
      )
      .all() as unknown as RouteStatRow[]

    return {
      totalRequests: Number(reqCountRow.count),
      totalAwards: Number(awardCountRow.count),
      totalOffers: Number(offerCountRow.count),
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
      : "SELECT * FROM requests WHERE status = 'pending'"

    if (engine) {
      sql += force ? ' WHERE engine = ?' : ' AND engine = ?'
      params.push(engine)
    }
    sql += ' ORDER BY id ASC'

    return this.db.prepare(sql).all(...params) as unknown as RequestRow[]
  }

  findExistingRequest(query: {
    engine: string
    accountScope?: string
    partners?: boolean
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
         WHERE status = 'success'
           AND isLatestSuccess = 1
           AND engine = ?
           AND accountScope = ?
           AND fromCity = ? AND toCity = ? AND departDate = ?
           AND (returnDate IS ? OR returnDate = ?)
           AND (cabin IS ? OR cabin = ?)
           AND quantity >= ?
         ORDER BY capturedAt DESC, id DESC
         LIMIT 1`
      )
      .get(
        query.engine.toUpperCase(),
        query.accountScope ?? 'default',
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
    return this.transaction(() => {
      const scope = this.getScopeForRequest(requestId)
      const res = this.db.prepare('DELETE FROM requests WHERE id = ?').run(requestId)
      const deleted = Number(res.changes) > 0
      if (deleted && scope) {
        this.recomputeLatestSuccessForScope(scope)
      }
      return deleted
    })
  }
}

export { addDays }
