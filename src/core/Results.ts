import * as cheerio from 'cheerio'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import type { Page } from 'playwright'

import { getEngineModule } from '../engines/registry.js'
import { Award } from './Award.js'
import { Flight } from './Flight.js'
import { ParserError } from './Parser.js'
import { Query, type QueryParams } from './Query.js'
import { Segment } from './Segment.js'
import { appendPath } from './utils.js'

export type AssetType = 'html' | 'json' | 'screenshot'

export interface AssetEntry {
  name: string
  path?: string
  contents?: unknown
}

export interface ResultsJson {
  engine: string
  query: QueryParams
  error?: string
  html?: AssetEntry[]
  json?: AssetEntry[]
  screenshot?: AssetEntry[]
  flights?: Array<ReturnType<Flight['toJSON']>> | null
}

export interface ResultsPageHost {
  page: Page | null
}

const ASSET_TYPES: readonly AssetType[] = ['html', 'json', 'screenshot']

export class Results {
  readonly engine: string
  readonly query: Query
  private readonly host: ResultsPageHost | null
  private readonly assetsMap: Record<AssetType, AssetEntry[]> = {
    html: [],
    json: [],
    screenshot: []
  }
  private readonly cheerioCache = new Map<string, cheerio.CheerioAPI>()
  private _error: Error | null = null
  private _flights?: readonly Flight[] | null
  private _awards?: readonly Award[] | null

  constructor(engineId: string, query: Query, host: ResultsPageHost | null = null) {
    this.engine = engineId.trim().toUpperCase()
    this.query = query
    this.host = host
  }

  get ok(): boolean {
    return this._error === null
  }

  get error(): Error | null {
    return this._error
  }

  setError(err: Error): void {
    this._error = err
  }

  get assets(): Record<AssetType, readonly AssetEntry[]> {
    return {
      html: this.assetsMap.html,
      json: this.assetsMap.json,
      screenshot: this.assetsMap.screenshot
    }
  }

  get flights(): readonly Flight[] {
    if (this._flights === undefined) {
      this.parseAwards()
    }
    return this._flights ?? []
  }

  get awards(): readonly Award[] {
    if (this._awards === undefined) {
      this.parseAwards()
    }
    return this._awards ?? []
  }

  async saveHTML(name = 'default', htmlContents?: string): Promise<void> {
    this.assertMutable()
    let data = htmlContents
    if (data === undefined) {
      if (!this.host?.page) {
        throw new Error('Cannot capture HTML: no active browser page')
      }
      data = await this.host.page.content()
    }
    await this.saveAsset('html', name, data)
  }

  async saveJSON(name = 'default', data: unknown): Promise<void> {
    this.assertMutable()
    if (data === undefined || data === null) {
      throw new Error(`Results cannot save empty JSON asset (${name})`)
    }
    await this.saveAsset('json', name, data)
  }

  async saveScreenshot(name = 'default', buffer?: Buffer): Promise<void> {
    this.assertMutable()
    await this.saveAsset('screenshot', name, buffer ?? null)
  }

  contents(type: AssetType, name = 'default'): unknown {
    const entry = this.assetsMap[type].find((x) => x.name === name)
    if (!entry) return null
    if (entry.contents !== undefined && entry.contents !== null) {
      return entry.contents
    }
    if (!entry.path || !fs.existsSync(entry.path)) {
      return null
    }

    let raw: Buffer | string = fs.readFileSync(entry.path)
    if (path.extname(entry.path) === '.gz') {
      raw = zlib.gunzipSync(raw)
    }

    let parsed: unknown = raw
    if (type === 'html') {
      parsed = raw.toString('utf8')
    } else if (type === 'json') {
      parsed = JSON.parse(raw.toString('utf8'))
    }

    entry.contents = parsed
    return parsed
  }

  $(name = 'default'): cheerio.CheerioAPI | null {
    const cached = this.cheerioCache.get(name)
    if (cached) return cached

    const html = this.contents('html', name)
    if (typeof html !== 'string') return null

    const api = cheerio.load(html)
    this.cheerioCache.set(name, api)
    return api
  }

  trimContents(): this {
    for (const type of ASSET_TYPES) {
      for (const asset of this.assetsMap[type]) {
        delete asset.contents
      }
    }
    return this
  }

  toJSON(includeAwards = false): ResultsJson {
    const out: ResultsJson = {
      engine: this.engine,
      query: this.query.toJSON()
    }
    if (this._error) {
      out.error = this._error.message
    }
    for (const type of ASSET_TYPES) {
      const list = this.assetsMap[type]
      if (list.length > 0) {
        out[type] = list.map((item) => {
          const copy: AssetEntry = { name: item.name }
          if (item.path) copy.path = item.path
          if (item.contents !== undefined && item.contents !== null) {
            copy.contents =
              type === 'screenshot' && Buffer.isBuffer(item.contents)
                ? item.contents.toString('base64')
                : item.contents
          }
          return copy
        })
      }
    }
    if (includeAwards) {
      out.flights = this.ok ? this.flights.map((f) => f.toJSON(true)) : null
    }
    return out
  }

  static fromJSON(json: ResultsJson): Results {
    if (!json.query) {
      throw new Error('The "query" field is required to parse Results from JSON')
    }
    const query = new Query(json.query)
    const results = new Results(json.engine, query, null)
    if (json.error) {
      results.setError(new Error(json.error))
    }

    for (const type of ASSET_TYPES) {
      const entries = json[type] ?? []
      for (const entry of entries) {
        const copy: AssetEntry = { name: entry.name }
        if (entry.path) copy.path = entry.path
        if (entry.contents !== undefined && entry.contents !== null) {
          copy.contents =
            type === 'screenshot' && typeof entry.contents === 'string'
              ? Buffer.from(entry.contents, 'base64')
              : entry.contents
        }
        results.assetsMap[type].push(copy)
      }
    }

    if (json.flights) {
      const mod = getEngineModule(results.engine)
      const flights: Flight[] = []
      const awards: Award[] = []
      for (const flightJson of json.flights) {
        const segments = flightJson.segments.map((s) => new Segment(s))
        const flight = new Flight(segments)
        for (const awardJson of flightJson.awards ?? []) {
          const award = new Award(
            {
              engine: awardJson.engine,
              partner: awardJson.partner,
              cabins: awardJson.cabins,
              fare: awardJson.fare,
              quantity: awardJson.quantity,
              requestedPassengers: awardJson.requestedPassengers,
              exact: awardJson.exact,
              waitlisted: awardJson.waitlisted,
              mileageCost: awardJson.mileageCost,
              fees: awardJson.fees,
              cashAmount: awardJson.cashAmount,
              cashCurrency: awardJson.cashCurrency,
              pricingBasis: awardJson.pricingBasis,
              confirmedPair: awardJson.confirmedPair
            },
            flight,
            mod.config
          )
          awards.push(award)
        }
        flights.push(flight)
      }
      results._flights = Object.freeze(flights)
      results._awards = Object.freeze(awards)
    }

    return results
  }

  private assertMutable(): void {
    if (!this.host && this.assetsMap.html.length + this.assetsMap.json.length + this.assetsMap.screenshot.length > 0 && this._flights !== undefined) {
      throw new Error('Cannot mutate parsed Results')
    }
  }

  private async saveAsset(type: AssetType, name: string, contents: unknown): Promise<void> {
    const options = this.query[type]
    const list = this.assetsMap[type]

    if (type === 'screenshot' && !options.enabled && !contents) {
      return
    }

    const entry: AssetEntry = { name, contents }

    if (options.path) {
      const idx = list.length
      let filePath = idx > 0 ? appendPath(options.path, `-${idx}`) : options.path

      if (type === 'screenshot') {
        const dir = path.dirname(filePath)
        if (dir && dir !== '.') fs.mkdirSync(dir, { recursive: true })
        if (Buffer.isBuffer(contents)) {
          fs.writeFileSync(filePath, contents)
          entry.contents = contents
        } else if (this.host?.page) {
          entry.contents = await this.host.page.screenshot({ path: filePath })
        }
      } else {
        let serialized =
          type === 'json' ? JSON.stringify(contents, null, 2) : String(contents)
        let payload: Buffer | string = serialized
        if (options.gzip) {
          if (path.extname(filePath) !== '.gz') {
            filePath += '.gz'
          }
          payload = zlib.gzipSync(serialized)
        }
        const dir = path.dirname(filePath)
        if (dir && dir !== '.') fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(filePath, payload)
      }

      entry.path = filePath
    } else if (type === 'screenshot' && !Buffer.isBuffer(contents) && this.host?.page) {
      entry.contents = await this.host.page.screenshot()
    }

    list.push(entry)
  }

  private parseAwards(): void {
    if (this._error) {
      this._flights = null
      this._awards = null
      return
    }

    const mod = getEngineModule(this.engine)
    const parser = mod.createParser(mod.config)
    parser._initialize(this)

    let parsed: Array<Flight | Award>
    try {
      parsed = parser.parse(this)
    } catch (err) {
      this._flights = null
      this._awards = null
      if (err instanceof ParserError) {
        this._error = err
        return
      }
      throw err
    }

    if (!Array.isArray(parsed)) {
      throw new Error(`Expected Array<Flight | Award> from Parser.parse(), got: ${typeof parsed}`)
    }

    const directFlights: Flight[] = []
    const awardFlights: Flight[] = []

    for (const item of parsed) {
      if (item instanceof Flight) {
        if (item.awards.length === 0) {
          throw new Error(`Orphaned Flight detected with no awards: ${item.key()}`)
        }
        directFlights.push(item)
      } else if (item instanceof Award) {
        if (!item.flight) {
          throw new Error(`Orphaned Award detected with no flight: ${item.toString()}`)
        }
        awardFlights.push(item.flight)
      }
    }

    const uniqueFlights = Flight.dedupe([...directFlights, ...awardFlights])
    const allAwards = uniqueFlights.flatMap((f) => [...f.awards])

    // Trigger duration and nextConnection validation on all segments
    for (const flight of uniqueFlights) {
      for (const seg of flight.segments) {
        void seg.duration
        void seg.nextConnection
      }
    }

    this._flights = Object.freeze(uniqueFlights)
    this._awards = Object.freeze(allAwards)
  }
}
