import fs from 'node:fs'
import path from 'node:path'

import type { Award } from '../core/Award.js'
import type { Flight } from '../core/Flight.js'
import { computeLongestSegmentCabin } from '../core/parserUtils.js'
import { Results, type AssetEntry } from '../core/Results.js'
import { matchesAirportOrMetro } from '../data/metros.js'
import '../engines/index.js'
import { getEngineModule } from '../engines/registry.js'
import type {
  AwardInput,
  Cabin,
  LegDirection,
  OfferInput,
  RequestRow,
  RequestSource,
  SegmentInput
} from '../types.js'
import type { FlightplanDb } from './repository.js'

export interface ParseDbOptions {
  engine?: string
  force?: boolean
  pruneFailed?: boolean
  onParsedAward?: (award: Award) => void
}

export interface ParseDbSummary {
  processed: number
  awardsSaved: number
  offersSaved: number
  failed: Array<{ requestId: number; error: string }>
}

export interface CleanupOptions {
  dryRun?: boolean
  olderThan?: string
  pruneFailed?: boolean
  now?: Date
}

export interface CleanupSummary {
  dryRun: boolean
  removedFiles: string[]
  preservedSharedFiles: string[]
  removedRequests: number
  removedRequestIds: number[]
}

export interface SaveRequestOptions {
  accountScope?: string
  source?: RequestSource
  capturedAt?: string
  contentHash?: string | null
}

export interface IngestMeta {
  parserVersion?: string | null
  parsedAt?: string
  requestFromCity?: string
  requestToCity?: string
  capturedAt?: string | null
  /** Test-only hook to verify atomic transaction rollback mid-insert. */
  failAfterFirstInsert?: boolean
}

export function saveResultsRequest(
  db: FlightplanDb,
  results: Results,
  options: SaveRequestOptions = {}
): number {
  const trimmed = results.trimContents()
  const { query } = trimmed
  const capturedAt = options.capturedAt ?? new Date().toISOString()

  return db.insertRequest({
    engine: trimmed.engine,
    accountScope: options.accountScope ?? 'default',
    partners: query.partners,
    fromCity: query.fromCity,
    toCity: query.toCity,
    departDate: query.departDate,
    returnDate: query.returnDate,
    cabin: query.cabin,
    quantity: query.quantity,
    assets: JSON.stringify(trimmed.assets),
    source: options.source ?? 'search',
    status: results.ok ? 'pending' : 'failed',
    errorMessage: results.error?.message ?? null,
    capturedAt,
    parsedAt: results.ok ? null : capturedAt,
    contentHash: options.contentHash ?? null,
    offerCount: 0,
    isLatestSuccess: false
  })
}

export function loadResultsFromRequest(row: RequestRow): Results {
  const parsedAssets = JSON.parse(row.assets) as {
    html?: AssetEntry[]
    json?: AssetEntry[]
    screenshot?: AssetEntry[]
  }
  return Results.fromJSON({
    engine: row.engine,
    query: {
      partners: Boolean(row.partners),
      fromCity: row.fromCity,
      toCity: row.toCity,
      departDate: row.departDate,
      returnDate: row.returnDate,
      cabin: (row.cabin as Cabin | null) ?? null,
      quantity: row.quantity
    },
    html: parsedAssets.html,
    json: parsedAssets.json,
    screenshot: parsedAssets.screenshot
  })
}

function inferLegDirection(
  flightFrom: string,
  flightTo: string,
  reqFrom?: string,
  reqTo?: string
): LegDirection {
  if (
    reqFrom &&
    reqTo &&
    reqFrom.toUpperCase() !== reqTo.toUpperCase() &&
    matchesAirportOrMetro(flightFrom, reqTo) &&
    matchesAirportOrMetro(flightTo, reqFrom)
  ) {
    return 'inbound'
  }
  return 'outbound'
}

export function ingestParsedAwards(
  db: FlightplanDb,
  requestId: number,
  awards: readonly Award[],
  meta: IngestMeta = {}
): number[] {
  // Build and validate all itinerary + offer payloads in memory BEFORE mutating the DB
  const byFlight = new Map<string, { flight: Flight; awards: Award[] }>()
  for (const award of awards) {
    const flight = award.flight
    if (!flight) continue
    const key = flight.key()
    let group = byFlight.get(key)
    if (!group) {
      group = { flight, awards: [] }
      byFlight.set(key, group)
    }
    group.awards.push(award)
  }

  const prepared: Array<{
    awardInput: AwardInput
    segments: SegmentInput[]
    offers: OfferInput[]
  }> = []
  let totalOffers = 0

  for (const [itineraryKey, { flight, awards: groupAwards }] of byFlight.entries()) {
    const primary = groupAwards[0]
    const legDirection = inferLegDirection(
      flight.fromCity,
      flight.toCity,
      meta.requestFromCity,
      meta.requestToCity
    )

    const segments: SegmentInput[] = flight.segments.map((seg, idx) => ({
      position: idx,
      airline: seg.airline,
      flight: seg.flight,
      aircraft: seg.aircraft,
      fromCity: seg.fromCity,
      toCity: seg.toCity,
      date: seg.date,
      departure: seg.departure,
      arrival: seg.arrival,
      duration: seg.duration,
      nextConnection: seg.nextConnection,
      cabin: primary.cabins[idx] ?? seg.cabin,
      stops: seg.stops,
      lagDays: seg.lagDays,
      bookingCode: seg.bookingCode
    }))

    const offers: OfferInput[] = groupAwards.map((award) => {
      const segCabins = [...award.cabins]
      const longestCabin =
        computeLongestSegmentCabin(flight.segments, segCabins) ?? award.fare.cabin
      return {
        requestId,
        engine: award.engine,
        legDirection,
        fareCode: award.fare.code,
        fareName: award.fare.name,
        saver: award.fare.saver,
        cabin: award.fare.cabin,
        segmentCabins: segCabins,
        longestCabin,
        mixed: award.mixedCabin,
        status: award.waitlisted ? 'waitlisted' : 'open',
        requestedPassengers: award.requestedPassengers,
        seatsKnown: award.quantity,
        seatsExact: award.exact,
        mileage: award.mileageCost,
        cashAmount: award.cashAmount,
        cashCurrency: award.cashCurrency,
        fees: award.fees,
        pricingBasis: award.pricingBasis,
        isConfirmedPair: award.confirmedPair
      }
    })

    totalOffers += offers.length

    const fareTokens = [...new Set(groupAwards.map((a) => a.fareToken()))].join(' ')
    const minMileage = groupAwards.reduce<number | null>((min, a) => {
      if (a.mileageCost === null) return min
      return min === null ? a.mileageCost : Math.min(min, a.mileageCost)
    }, null)
    const maxQty = Math.max(...groupAwards.map((a) => a.quantity))
    const longestCabin = offers[0]?.longestCabin ?? primary.fare.cabin

    prepared.push({
      awardInput: {
        requestId,
        engine: primary.engine,
        partner: primary.partner,
        fromCity: flight.fromCity,
        toCity: flight.toCity,
        date: flight.date,
        cabin: primary.fare.cabin,
        longestCabin,
        mixed: groupAwards.some((a) => a.mixedCabin),
        duration: flight.duration,
        stops: flight.stops,
        quantity: maxQty,
        mileage: minMileage,
        fees: primary.fees,
        fares: fareTokens,
        itineraryKey,
        legDirection,
        capturedAt: meta.capturedAt ?? null
      },
      segments,
      offers
    })
  }

  return db.transaction(() => {
    db.deleteAwardsForRequest(requestId)

    const ids: number[] = []
    for (let i = 0; i < prepared.length; i++) {
      const entry = prepared[i]
      const id = db.insertAwardWithSegments(entry.awardInput, entry.segments, entry.offers)
      ids.push(id)
      if (meta.failAfterFirstInsert && i === 0) {
        throw new Error('Simulated failure during itinerary insert')
      }
    }

    db.markRequestSuccess(requestId, {
      parsedAt: meta.parsedAt ?? new Date().toISOString(),
      parserVersion: meta.parserVersion ?? null,
      offerCount: totalOffers
    })

    return ids
  })
}

export function parseRequestsFromDb(
  db: FlightplanDb,
  options: ParseDbOptions = {}
): ParseDbSummary {
  const requests = db.getRequestsToParse({
    engine: options.engine,
    force: options.force
  })

  const summary: ParseDbSummary = {
    processed: 0,
    awardsSaved: 0,
    offersSaved: 0,
    failed: []
  }

  for (const row of requests) {
    summary.processed += 1
    try {
      const results = loadResultsFromRequest(row)
      const awards = results.awards
      if (!results.ok) {
        const message = results.error?.message ?? 'Unknown parser error'
        summary.failed.push({ requestId: row.id, error: message })
        if (row.status !== 'success') {
          db.markRequestFailed(row.id, message)
          if (options.pruneFailed) {
            deleteRequestAndAssets(db, row)
          }
        }
        continue
      }

      if (options.onParsedAward) {
        for (const award of awards) {
          options.onParsedAward(award)
        }
      }

      let parserVersion: string | null = null
      try {
        parserVersion = getEngineModule(row.engine).config.parserVersion
      } catch {
        parserVersion = null
      }

      const inserted = ingestParsedAwards(db, row.id, awards, {
        parserVersion,
        requestFromCity: row.fromCity,
        requestToCity: row.toCity,
        capturedAt: row.capturedAt
      })
      summary.awardsSaved += inserted.length
      summary.offersSaved += awards.filter((a) => a.flight !== null).length
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      summary.failed.push({ requestId: row.id, error: message })
      // Protect last good observation: if row already succeeded, keep its existing awards/offers intact
      if (row.status !== 'success') {
        db.markRequestFailed(row.id, message)
        if (options.pruneFailed) {
          deleteRequestAndAssets(db, row)
        }
      }
    }
  }

  return summary
}

function extractAssetPaths(assetsJson: string): string[] {
  try {
    const parsed = JSON.parse(assetsJson) as {
      html?: AssetEntry[]
      json?: AssetEntry[]
      screenshot?: AssetEntry[]
    }
    return [
      ...(parsed.html ?? []),
      ...(parsed.json ?? []),
      ...(parsed.screenshot ?? [])
    ]
      .map((a) => a.path)
      .filter((p): p is string => typeof p === 'string' && p.length > 0)
  } catch {
    return []
  }
}

function deleteRequestAndAssets(db: FlightplanDb, row: RequestRow): void {
  for (const filePath of extractAssetPaths(row.assets)) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath)
      }
    } catch {
      // ignore missing file during cleanup
    }
  }
  db.deleteRequest(row.id)
}

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full))
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

/**
 * Parses ISO-8601 duration strings (`P30D`, `P2M`, `PT24H`, `P1Y`) or
 * shorthand (`30d`, `24h`, `2w`) into milliseconds.
 */
export function parseRetentionDurationMs(spec: string): number {
  const trimmed = spec.trim().toUpperCase()
  const shortMatch = /^(\d+)\s*([HDWM])$/.exec(trimmed)
  if (shortMatch) {
    const val = Number(shortMatch[1])
    const unit = shortMatch[2]
    const mult =
      unit === 'H'
        ? 3600_000
        : unit === 'D'
          ? 86400_000
          : unit === 'W'
            ? 7 * 86400_000
            : 30 * 86400_000
    return val * mult
  }

  const isoMatch = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    trimmed
  )
  if (!isoMatch || trimmed === 'P' || trimmed === 'PT') {
    throw new Error(`Invalid duration specification: "${spec}". Expected e.g. P30D, P2M, PT24H, or 30d.`)
  }
  const years = Number(isoMatch[1] ?? 0)
  const months = Number(isoMatch[2] ?? 0)
  const weeks = Number(isoMatch[3] ?? 0)
  const days = Number(isoMatch[4] ?? 0)
  const hours = Number(isoMatch[5] ?? 0)
  const mins = Number(isoMatch[6] ?? 0)
  const secs = Number(isoMatch[7] ?? 0)

  const totalDays = years * 365 + months * 30 + weeks * 7 + days
  return totalDays * 86400_000 + hours * 3600_000 + mins * 60_000 + secs * 1000
}

export function cleanupAssets(
  db: FlightplanDb,
  dataDir = 'data',
  options: CleanupOptions = {}
): CleanupSummary {
  const dryRun = options.dryRun ?? false
  const now = options.now ?? new Date()
  const cutoffIso = options.olderThan
    ? new Date(now.getTime() - parseRetentionDurationMs(options.olderThan)).toISOString()
    : null

  const requests = db.listRequests()
  const toRemoveIds = new Set<number>()

  for (const req of requests) {
    const paths = extractAssetPaths(req.assets)
    const missingAssets = paths.length > 0 && paths.every((p) => !fs.existsSync(p))
    const expired = cutoffIso !== null && req.capturedAt < cutoffIso
    const failed = Boolean(options.pruneFailed) && req.status === 'failed'

    if (missingAssets || expired || failed) {
      toRemoveIds.add(req.id)
    }
  }

  // Shared-file protection: keep any file still referenced by at least one retained request
  const stillReferenced = new Set<string>()
  const candidateFilesFromRemoved = new Set<string>()

  for (const req of requests) {
    const paths = extractAssetPaths(req.assets)
    if (toRemoveIds.has(req.id)) {
      for (const p of paths) candidateFilesFromRemoved.add(path.resolve(p))
    } else {
      for (const p of paths) stillReferenced.add(path.resolve(p))
    }
  }

  const preservedSharedFiles: string[] = []
  for (const resolved of candidateFilesFromRemoved) {
    if (stillReferenced.has(resolved)) {
      preservedSharedFiles.push(resolved)
    }
  }

  const removedRequestIds = [...toRemoveIds]
  if (!dryRun && removedRequestIds.length > 0) {
    db.transaction(() => {
      for (const id of removedRequestIds) {
        db.deleteRequest(id)
      }
    })
  }

  const diskFiles = listFilesRecursive(dataDir)
  const removedFiles: string[] = []
  for (const filePath of diskFiles) {
    const resolved = path.resolve(filePath)
    if (!stillReferenced.has(resolved)) {
      removedFiles.push(filePath)
      if (!dryRun) {
        try {
          fs.unlinkSync(filePath)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err
          }
        }
      }
    }
  }

  return {
    dryRun,
    removedFiles,
    preservedSharedFiles,
    removedRequests: removedRequestIds.length,
    removedRequestIds
  }
}

export function cleanupOrphanedAssets(
  db: FlightplanDb,
  dataDir = 'data',
  options?: { dryRun?: boolean }
): CleanupSummary {
  return cleanupAssets(db, dataDir, options)
}
