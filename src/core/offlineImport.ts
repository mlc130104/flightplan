import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import { getEngineModule } from '../engines/registry.js'
import { ingestParsedAwards, saveResultsRequest } from '../db/ingest.js'
import type { FlightplanDb } from '../db/repository.js'
import type { Cabin, RequestScopeKey } from '../types.js'
import { Query } from './Query.js'
import { Results } from './Results.js'
import { validAirportCode, validDate } from './utils.js'

export interface OfflineImportOptions {
  engine: string
  fromCity: string
  toCity: string
  departDate: string
  returnDate?: string | null
  cabin?: Cabin | null
  quantity?: number
  partners?: boolean
  accountScope?: string
  capturedAt?: string
  dataDir?: string
  assetName?: string
  assetType?: 'json' | 'html'
  inputPath?: string
  harPath?: string
  urlMatch?: string
}

export interface OfflineImportResult {
  requestId: number
  skippedDuplicate: boolean
  awardsSaved: number
  offersSaved: number
  capturedAt: string
  contentHash: string
}

interface HarEntry {
  request?: { url?: string }
  response?: {
    content?: {
      mimeType?: string
      text?: string
      encoding?: string
    }
  }
}

interface HarArchive {
  log?: { entries?: HarEntry[] }
}

const ALLOWED_TEXT_MIME_PREFIXES = [
  'application/json',
  'text/json',
  'text/html',
  'application/xhtml+xml',
  'text/plain'
]

function isAllowedMimeType(mime: string | undefined): boolean {
  if (!mime) return true
  const lower = mime.toLowerCase().split(';')[0].trim()
  return ALLOWED_TEXT_MIME_PREFIXES.some((prefix) => lower === prefix || lower.endsWith('+json'))
}

function readSinglePayloadFromFile(inputPath: string): {
  rawBuffer: Buffer
  inferredType: 'json' | 'html'
  mtimeIso: string
} {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Offline import file not found: ${inputPath}`)
  }
  const stat = fs.statSync(inputPath)
  let rawBuffer = fs.readFileSync(inputPath)
  const lower = inputPath.toLowerCase()
  const isGz = lower.endsWith('.gz')
  if (isGz) {
    rawBuffer = zlib.gunzipSync(rawBuffer)
  }
  const base = isGz ? lower.slice(0, -3) : lower
  const inferredType: 'json' | 'html' = base.endsWith('.html') || base.endsWith('.htm')
    ? 'html'
    : 'json'

  return {
    rawBuffer,
    inferredType,
    mtimeIso: stat.mtime.toISOString()
  }
}

function extractSinglePayloadFromHar(
  harPath: string,
  urlMatch: string
): {
  rawBuffer: Buffer
  inferredType: 'json' | 'html'
  mtimeIso: string
} {
  if (!fs.existsSync(harPath)) {
    throw new Error(`HAR file not found: ${harPath}`)
  }
  if (!urlMatch.trim()) {
    throw new Error('HAR import requires --url-match to select a single target response')
  }
  const stat = fs.statSync(harPath)
  const parsed = JSON.parse(fs.readFileSync(harPath, 'utf8')) as HarArchive
  const entries = parsed.log?.entries ?? []
  const matches = entries.filter((e) => (e.request?.url ?? '').includes(urlMatch))

  if (matches.length === 0) {
    throw new Error(`No HAR entry matched URL pattern: ${urlMatch}`)
  }

  // Prefer the last matching entry with a non-empty response body; discard all other entries/headers/cookies
  const selected = [...matches]
    .reverse()
    .find((e) => typeof e.response?.content?.text === 'string' && e.response.content.text.length > 0)

  if (!selected?.response?.content?.text) {
    throw new Error(`Matched HAR entry for "${urlMatch}" has no response body`)
  }

  const content = selected.response.content
  if (!isAllowedMimeType(content.mimeType)) {
    throw new Error(`Unsupported HAR response MIME type: ${content.mimeType}`)
  }

  const text =
    content.encoding === 'base64'
      ? Buffer.from(content.text!, 'base64').toString('utf8')
      : content.text!

  const mimeLower = (content.mimeType ?? '').toLowerCase()
  const trimmed = text.trimStart()
  const inferredType: 'json' | 'html' =
    mimeLower.includes('html') || trimmed.startsWith('<') ? 'html' : 'json'

  return {
    rawBuffer: Buffer.from(text, 'utf8'),
    inferredType,
    mtimeIso: stat.mtime.toISOString()
  }
}

export async function importOfflineCapture(
  db: FlightplanDb,
  options: OfflineImportOptions
): Promise<OfflineImportResult> {
  const engineId = options.engine.trim().toUpperCase()
  const mod = getEngineModule(engineId)
  const fromCity = options.fromCity.trim().toUpperCase()
  const toCity = options.toCity.trim().toUpperCase()
  const departDate = options.departDate.trim()
  const returnDate = options.returnDate ? options.returnDate.trim() : null
  const cabin = options.cabin ?? null
  const quantity = options.quantity ?? 1
  const partners = Boolean(options.partners)
  const accountScope = options.accountScope ?? 'imported'
  const dataDir = options.dataDir ?? 'data'
  const assetName = options.assetName ?? 'results'

  if (!validAirportCode(fromCity) || !validAirportCode(toCity)) {
    throw new Error(`Invalid airport codes: ${fromCity} -> ${toCity}`)
  }
  if (!validDate(departDate)) {
    throw new Error(`Invalid departDate: ${departDate}`)
  }
  if (returnDate !== null && (!validDate(returnDate) || returnDate < departDate)) {
    throw new Error(`Invalid returnDate: ${returnDate}`)
  }

  if (Boolean(options.inputPath) === Boolean(options.harPath)) {
    throw new Error('Specify exactly one of inputPath or harPath for offline import')
  }

  const extracted = options.inputPath
    ? readSinglePayloadFromFile(options.inputPath)
    : extractSinglePayloadFromHar(options.harPath!, options.urlMatch ?? '')

  const assetType = options.assetType ?? extracted.inferredType
  const capturedAt = options.capturedAt ?? extracted.mtimeIso
  const contentHash = crypto.createHash('sha256').update(extracted.rawBuffer).digest('hex')

  const scope: RequestScopeKey = {
    engine: engineId,
    accountScope,
    partners,
    fromCity,
    toCity,
    departDate,
    returnDate,
    cabin,
    quantity
  }

  const duplicate = db.findDuplicateRequestByHash(scope, contentHash)
  if (duplicate) {
    return {
      requestId: duplicate.id,
      skippedDuplicate: true,
      awardsSaved: 0,
      offersSaved: 0,
      capturedAt: duplicate.capturedAt,
      contentHash
    }
  }

  const stem = `${engineId}-${fromCity}-${toCity}-${departDate}-import-${contentHash.slice(0, 10)}`
  const query = new Query({
    partners,
    cabin,
    quantity,
    fromCity,
    toCity,
    departDate,
    returnDate,
    ...(assetType === 'json'
      ? { json: { path: path.join(dataDir, `${stem}.json`), gzip: true } }
      : { html: { path: path.join(dataDir, `${stem}.html`), gzip: true } })
  })

  const results = new Results(engineId, query, null)
  if (assetType === 'json') {
    const parsedJson = JSON.parse(extracted.rawBuffer.toString('utf8'))
    await results.saveJSON(assetName, parsedJson)
  } else {
    await results.saveHTML(assetName, extracted.rawBuffer.toString('utf8'))
  }

  const requestId = saveResultsRequest(db, results, {
    accountScope,
    source: 'import',
    capturedAt,
    contentHash
  })

  try {
    const awards = results.awards
    if (!results.ok) {
      const msg = results.error?.message ?? 'Offline import parse failed'
      db.markRequestFailed(requestId, msg)
      throw new Error(msg)
    }

    const ids = ingestParsedAwards(db, requestId, awards, {
      parserVersion: mod.config.parserVersion,
      requestFromCity: fromCity,
      requestToCity: toCity,
      capturedAt
    })

    return {
      requestId,
      skippedDuplicate: false,
      awardsSaved: ids.length,
      offersSaved: awards.filter((a) => a.flight !== null).length,
      capturedAt,
      contentHash
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    db.markRequestFailed(requestId, msg)
    throw err
  }
}
