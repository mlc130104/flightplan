import fs from 'node:fs'
import path from 'node:path'

import type { Award } from '../core/Award.js'
import type { Flight } from '../core/Flight.js'
import { Results, type AssetEntry } from '../core/Results.js'
import '../engines/index.js'
import type { Cabin, RequestRow, SegmentInput } from '../types.js'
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
  failed: Array<{ requestId: number; error: string }>
}

export interface CleanupSummary {
  removedFiles: string[]
  removedRequests: number
}

export function saveResultsRequest(db: FlightplanDb, results: Results): number {
  const trimmed = results.trimContents()
  const { query } = trimmed
  return db.insertRequest({
    engine: trimmed.engine,
    partners: query.partners,
    fromCity: query.fromCity,
    toCity: query.toCity,
    departDate: query.departDate,
    returnDate: query.returnDate,
    cabin: query.cabin,
    quantity: query.quantity,
    assets: JSON.stringify(trimmed.assets)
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

export function ingestParsedAwards(
  db: FlightplanDb,
  requestId: number,
  awards: readonly Award[]
): number[] {
  return db.transaction(() => {
    db.deleteAwardsForRequest(requestId)

    // Group awards by their deduplicated flight key so one flight row can carry multiple fare tokens
    const byFlight = new Map<string, { flight: Flight; awards: Award[] }>()
    for (const award of awards) {
      const flight = award.flight
      if (!flight) continue
      const key = `${flight.key()}::${award.fare.cabin}`
      let group = byFlight.get(key)
      if (!group) {
        group = { flight, awards: [] }
        byFlight.set(key, group)
      }
      group.awards.push(award)
    }

    // Group all awards for the same flight & primary cabin into consolidated DB award rows
    const ids: number[] = []
    for (const { flight, awards: groupAwards } of byFlight.values()) {
      const primary = groupAwards[0]
      const fareTokens = [...new Set(groupAwards.map((a) => a.fareToken()))].join(' ')
      const minMileage = groupAwards.reduce<number | null>((min, a) => {
        if (a.mileageCost === null) return min
        return min === null ? a.mileageCost : Math.min(min, a.mileageCost)
      }, null)
      const maxQty = Math.max(...groupAwards.map((a) => a.quantity))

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

      const id = db.insertAwardWithSegments(
        {
          requestId,
          engine: primary.engine,
          partner: primary.partner,
          fromCity: flight.fromCity,
          toCity: flight.toCity,
          date: flight.date,
          cabin: primary.fare.cabin,
          mixed: primary.mixedCabin,
          duration: flight.duration,
          stops: flight.stops,
          quantity: maxQty,
          mileage: minMileage,
          fees: primary.fees,
          fares: fareTokens
        },
        segments
      )
      ids.push(id)
    }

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
        if (options.pruneFailed) {
          deleteRequestAndAssets(db, row)
        }
        continue
      }

      if (options.onParsedAward) {
        for (const award of awards) {
          options.onParsedAward(award)
        }
      }

      const inserted = ingestParsedAwards(db, row.id, awards)
      summary.awardsSaved += inserted.length
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      summary.failed.push({ requestId: row.id, error: message })
      if (options.pruneFailed) {
        deleteRequestAndAssets(db, row)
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
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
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

export function cleanupOrphanedAssets(
  db: FlightplanDb,
  dataDir = 'data',
  options?: { dryRun?: boolean }
): CleanupSummary {
  const dryRun = options?.dryRun ?? false
  const requests = db.listRequests()
  const referenced = new Set<string>()
  let removedRequests = 0

  for (const req of requests) {
    const paths = extractAssetPaths(req.assets)
    const missingAny = paths.length > 0 && paths.every((p) => !fs.existsSync(p))
    if (missingAny) {
      removedRequests += 1
      if (!dryRun) {
        db.deleteRequest(req.id)
      }
    } else {
      for (const p of paths) {
        referenced.add(path.resolve(p))
      }
    }
  }

  const diskFiles = listFilesRecursive(dataDir)
  const removedFiles: string[] = []
  for (const filePath of diskFiles) {
    if (!referenced.has(path.resolve(filePath))) {
      removedFiles.push(filePath)
      if (!dryRun) {
        fs.unlinkSync(filePath)
      }
    }
  }

  return { removedFiles, removedRequests }
}
