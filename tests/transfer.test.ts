import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { buildCli } from '../src/cli/commands.js'
import {
  FLIGHTPLAN_BUNDLE_SCHEMA,
  exportBundle,
  exportCsv,
  importBundle,
  serializeExportTransfer
} from '../src/core/bundleTransfer.js'
import {
  DEFAULT_EXPORT_SETTINGS,
  DEFAULT_HAR_URL_MATCH_BY_ENGINE,
  DEFAULT_SEARCH_SETTINGS
} from '../src/core/defaults.js'
import { FlightplanDb } from '../src/db/repository.js'
import { createApp } from '../src/server/app.js'

const AV_FIXTURE_PATH = path.resolve('tests/fixtures/av/av-bog-jfk-2pax-2026.json')

function seedSampleDb(db: FlightplanDb): void {
  const reqCx = db.insertRequest({
    engine: 'CX',
    accountScope: 'default',
    partners: true,
    fromCity: 'HKG',
    toCity: 'NRT',
    departDate: '2027-05-04',
    cabin: 'economy',
    quantity: 1,
    source: 'search',
    status: 'success',
    capturedAt: '2027-04-01T08:00:00.000Z',
    parsedAt: '2027-04-01T08:00:05.000Z',
    parserVersion: 'cx@2.0',
    assets: '{"results":"data/cx-sample.json.gz"}',
    contentHash: 'cx-hash-00000001'
  })

  db.insertAwardWithSegments(
    {
      requestId: reqCx,
      engine: 'CX',
      partner: false,
      fromCity: 'HKG',
      toCity: 'NRT',
      date: '2027-05-04',
      cabin: 'business',
      longestCabin: 'business',
      mixed: false,
      duration: 275,
      stops: 0,
      quantity: 1,
      mileage: 32000,
      fees: '485 HKD',
      fares: 'YS+ CS+',
      itineraryKey: 'cx-520-2027-05-04',
      legDirection: 'outbound',
      capturedAt: '2027-04-01T08:00:00.000Z'
    },
    [
      {
        position: 0,
        airline: 'CX',
        flight: 'CX520',
        aircraft: '351',
        fromCity: 'HKG',
        toCity: 'NRT',
        date: '2027-05-04',
        departure: '10:30',
        arrival: '16:05',
        duration: 275,
        cabin: 'business',
        bookingCode: 'U'
      }
    ],
    [
      {
        requestId: reqCx,
        engine: 'CX',
        legDirection: 'outbound',
        fareCode: 'YS',
        fareName: 'Economy Standard',
        saver: true,
        cabin: 'economy',
        segmentCabins: ['economy'],
        longestCabin: 'economy',
        mixed: false,
        status: 'open',
        requestedPassengers: 1,
        seatsKnown: 4,
        seatsExact: false,
        mileage: 12500,
        cashAmount: 485,
        cashCurrency: 'HKD',
        fees: '485 HKD',
        pricingBasis: 'per_passenger',
        isConfirmedPair: false
      },
      {
        requestId: reqCx,
        engine: 'CX',
        legDirection: 'outbound',
        fareCode: 'CS',
        fareName: 'Business Standard',
        saver: true,
        cabin: 'business',
        segmentCabins: ['business'],
        longestCabin: 'business',
        mixed: false,
        status: 'open',
        requestedPassengers: 1,
        seatsKnown: 2,
        seatsExact: true,
        mileage: 32000,
        cashAmount: 485,
        cashCurrency: 'HKD',
        fees: '485 HKD',
        pricingBasis: 'per_passenger',
        isConfirmedPair: false
      }
    ]
  )

  const reqNh = db.insertRequest({
    engine: 'NH',
    accountScope: 'default',
    partners: true,
    fromCity: 'HKG',
    toCity: 'HND',
    departDate: '2027-05-05',
    cabin: 'business',
    quantity: 1,
    source: 'search',
    status: 'success',
    capturedAt: '2027-04-01T09:00:00.000Z',
    parsedAt: '2027-04-01T09:00:05.000Z',
    parserVersion: 'nh@2.0',
    assets: '{"results":"data/nh-sample.html.gz"}',
    contentHash: 'nh-hash-00000002'
  })

  db.insertAwardWithSegments(
    {
      requestId: reqNh,
      engine: 'NH',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-05-05',
      cabin: 'business',
      longestCabin: 'business',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 1,
      mileage: 24000,
      fees: '25990 JPY',
      fares: 'CS@',
      itineraryKey: 'nh-860-2027-05-05',
      legDirection: 'outbound',
      capturedAt: '2027-04-01T09:00:00.000Z'
    },
    [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH860',
        aircraft: '789',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-05-05',
        departure: '14:25',
        arrival: '19:30',
        duration: 245,
        cabin: 'business',
        bookingCode: 'I'
      }
    ],
    [
      {
        requestId: reqNh,
        engine: 'NH',
        legDirection: 'outbound',
        fareCode: 'CS',
        fareName: 'Business Saver',
        saver: true,
        cabin: 'business',
        segmentCabins: ['business'],
        longestCabin: 'business',
        mixed: false,
        status: 'waitlisted',
        requestedPassengers: 1,
        seatsKnown: null,
        seatsExact: false,
        mileage: 24000,
        cashAmount: 25990,
        cashCurrency: 'JPY',
        fees: '25990 JPY',
        pricingBasis: 'per_passenger',
        isConfirmedPair: false
      }
    ]
  )

  db.upsertScratchpadItem({
    pinKey: '2027-05-04:HKG-NRT:CX520|CX|business',
    role: 'primary',
    engine: 'CX',
    cabin: 'business',
    flightDate: '2027-05-04',
    fromCity: 'HKG',
    toCity: 'NRT',
    departure: '10:30',
    arrival: '16:05',
    duration: 275,
    stops: 0,
    totalLagDays: 0,
    flightDesignators: 'CX520',
    carrierLabel: 'Cathay Pacific',
    aircraftLabel: 'Airbus A350-1000',
    physicalFlightKey: '2027-05-04:HKG-NRT:CX520',
    snapshotMileage: 32000,
    snapshotFees: '485 HKD',
    snapshotCashAmount: 485,
    snapshotCashCurrency: 'HKD',
    snapshotSeatsKnown: 2,
    snapshotSeatsExact: true,
    snapshotStatus: 'open',
    snapshotMixed: false,
    snapshotLongestCabin: 'business',
    pinnedCapturedAt: '2027-04-01T08:00:00.000Z'
  })
}

describe('Shared Defaults, Export/Import Parity & Transfer APIs', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-transfer-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exposes aligned search & export defaults across defaults.ts, /api/config, and CLI options', async () => {
    const db = new FlightplanDb(':memory:')
    try {
      const app = createApp(db)
      const res = await request(app).get('/api/config')
      expect(res.status).toBe(200)
      expect(res.body.defaults).toEqual({
        search: DEFAULT_SEARCH_SETTINGS,
        export: DEFAULT_EXPORT_SETTINGS,
        harUrlMatchByEngine: DEFAULT_HAR_URL_MATCH_BY_ENGINE
      })
      expect(DEFAULT_SEARCH_SETTINGS.oneWay).toBe(true)
      expect(DEFAULT_SEARCH_SETTINGS.partners).toBe(true)
      expect(DEFAULT_SEARCH_SETTINGS.cabin).toBe('economy')
      expect(DEFAULT_SEARCH_SETTINGS.freshnessTtlHours).toBe(6)
      expect(DEFAULT_EXPORT_SETTINGS).toEqual({
        scope: 'all',
        format: 'json',
        includeWaitlisted: true,
        includeScratchpad: true,
        gzip: false
      })

      // Verify CLI default option values align with DEFAULT_SEARCH_SETTINGS / DEFAULT_EXPORT_SETTINGS
      const cli = buildCli()
      const searchCmd = cli.commands.find((c) => c.name() === 'search')!
      searchCmd.parseOptions([
        '-w',
        'CX',
        '-f',
        'HKG',
        '-t',
        'TYO',
        '-s',
        '2027-05-04'
      ])
      const sOpts = searchCmd.opts()
      expect(sOpts.cabin).toBe('economy')
      expect(sOpts.oneway).toBe(true)
      expect(sOpts.roundtrip).toBe(false)
      expect(sOpts.partners).toBe(true)
      expect(sOpts.ttlHours).toBe(6)
      expect(sOpts.quantity).toBe(1)

      // Verify --no-partners flips partners to false
      const cli2 = buildCli()
      const searchCmd2 = cli2.commands.find((c) => c.name() === 'search')!
      searchCmd2.parseOptions([
        '-w',
        'CX',
        '-f',
        'HKG',
        '-t',
        'TYO',
        '-s',
        '2027-05-04',
        '--no-partners'
      ])
      expect(searchCmd2.opts().partners).toBe(false)

      const exportCmd = cli.commands.find((c) => c.name() === 'export')!
      exportCmd.parseOptions([])
      const eOpts = exportCmd.opts()
      expect(eOpts.format).toBe('json')
      expect(eOpts.openOnly).toBe(false)
      expect(eOpts.scratchpad !== false).toBe(true)
      expect(eOpts.gzip).toBe(false)

      const cli3 = buildCli()
      const exportCmdNoPad = cli3.commands.find((c) => c.name() === 'export')!
      exportCmdNoPad.parseOptions(['--no-scratchpad', '--open-only', '--gzip'])
      expect(exportCmdNoPad.opts().scratchpad).toBe(false)
      expect(exportCmdNoPad.opts().openOnly).toBe(true)
      expect(exportCmdNoPad.opts().gzip).toBe(true)
    } finally {
      db.close()
    }
  })

  it('produces byte-for-byte identical JSON, CSV, filtered, and gzip exports across CLI serializer and HTTP endpoint', async () => {
    const db = new FlightplanDb(':memory:')
    seedSampleDb(db)
    const app = createApp(db)
    const fixedTs = '2027-05-01T12:00:00.000Z'

    try {
      // 1. Default full JSON bundle
      const cliJson = serializeExportTransfer(db, { exportedAt: fixedTs })
      const httpJson = await request(app)
        .get('/api/transfer/export')
        .query({ exportedAt: fixedTs })
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => cb(null, Buffer.concat(chunks)))
        })

      expect(httpJson.status).toBe(200)
      expect(Buffer.compare(cliJson.buffer, httpJson.body as Buffer)).toBe(0)
      expect(httpJson.headers['x-flightplan-export-awards']).toBe('2')
      expect(httpJson.headers['x-flightplan-export-offers']).toBe('3')
      expect(httpJson.headers['x-flightplan-export-scratchpad']).toBe('1')

      // Verify portable bundle contains zero file paths or PII fields
      const parsedBundle = JSON.parse(cliJson.buffer.toString('utf8'))
      expect(parsedBundle.schema).toBe(FLIGHTPLAN_BUNDLE_SCHEMA)
      expect(JSON.stringify(parsedBundle)).not.toContain('data/cx-sample')

      // 2. Long-format CSV (1 row per flight x cabin offer)
      const cliCsv = serializeExportTransfer(db, { format: 'csv', exportedAt: fixedTs })
      const httpCsv = await request(app)
        .get('/api/transfer/export')
        .query({ format: 'csv', exportedAt: fixedTs })
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => cb(null, Buffer.concat(chunks)))
        })

      expect(httpCsv.status).toBe(200)
      expect(Buffer.compare(cliCsv.buffer, httpCsv.body as Buffer)).toBe(0)

      const csvLines = cliCsv.buffer.toString('utf8').trim().split('\n')
      expect(csvLines).toHaveLength(4) // header + 2 CX offers (economy, business) + 1 NH offer (business waitlisted)
      expect(csvLines[0].split(',')).toHaveLength(22)
      expect(csvLines[1]).toContain('2027-05-04,CX,HKG,NRT')
      expect(csvLines[1]).toContain('economy')
      expect(csvLines[2]).toContain('business')
      expect(csvLines[3]).toContain('2027-05-05,NH,HKG,HND')

      // 3. Filtered + open-only (exclude waitlisted) CSV
      const cliOpenOnly = serializeExportTransfer(db, {
        format: 'csv',
        includeWaitlisted: false,
        toCities: ['TYO'], // metro expands to HND+NRT
        exportedAt: fixedTs
      })
      const httpOpenOnly = await request(app)
        .get('/api/transfer/export')
        .query({
          format: 'csv',
          includeWaitlisted: 'false',
          toCities: 'TYO',
          exportedAt: fixedTs
        })
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => cb(null, Buffer.concat(chunks)))
        })
      expect(httpOpenOnly.status).toBe(200)
      expect(Buffer.compare(cliOpenOnly.buffer, httpOpenOnly.body as Buffer)).toBe(0)
      const openLines = cliOpenOnly.buffer.toString('utf8').trim().split('\n')
      expect(openLines).toHaveLength(3) // NH waitlisted excluded, CX 2 open offers remain
      expect(openLines.join('\n')).not.toContain('waitlisted')

      // 4. Gzip compressed JSON round-trip matches CLI uncompressed payload identically
      const httpGz = await request(app)
        .get('/api/transfer/export')
        .query({ format: 'json', gzip: 'true', exportedAt: fixedTs })
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => cb(null, Buffer.concat(chunks)))
        })
      expect(httpGz.status).toBe(200)
      expect(httpGz.headers['content-type']).toContain('application/gzip')
      const gunzipped = zlib.gunzipSync(httpGz.body as Buffer)
      expect(Buffer.compare(gunzipped, cliJson.buffer)).toBe(0)

      // Direct exportCsv helper matches serializeExportTransfer CSV body
      const csvObj = exportCsv(db, { includeWaitlisted: true })
      expect(csvObj.csv).toBe(cliCsv.buffer.toString('utf8'))
      expect(csvObj.awardCount).toBe(2)
      expect(csvObj.offerRowCount).toBe(3)
    } finally {
      db.close()
    }
  })

  it('losslessly round-trips a bundle into a fresh DB via HTTP and is idempotent on re-import', async () => {
    const srcDb = new FlightplanDb(':memory:')
    const destDb = new FlightplanDb(':memory:')
    seedSampleDb(srcDb)

    try {
      const fixedTs = '2027-05-01T12:00:00.000Z'
      const exported = serializeExportTransfer(srcDb, {
        format: 'json',
        gzip: true,
        exportedAt: fixedTs
      })
      const destApp = createApp(destDb)

      // First import via HTTP (gzipped base64 payload, identical to browser upload)
      const res1 = await request(destApp)
        .post('/api/transfer/import-bundle')
        .send({ contentBase64: exported.buffer.toString('base64') })
      expect(res1.status).toBe(201)
      expect(res1.body.kind).toBe('bundle')
      expect(res1.body.summary).toEqual({
        schema: FLIGHTPLAN_BUNDLE_SCHEMA,
        importedRequests: 2,
        skippedRequests: 0,
        awardsSaved: 2,
        offersSaved: 3,
        scratchpadUpserted: 1
      })

      // Re-exporting from destDb yields identical awards, segments, offers, scratchpad, and request metadata (with provenance source='import')
      const bundleFromSrc = exportBundle(srcDb, { exportedAt: fixedTs })
      const bundleFromDest = exportBundle(destDb, { exportedAt: fixedTs })
      expect(bundleFromDest.awards).toEqual(bundleFromSrc.awards)
      expect(bundleFromDest.scratchpad).toEqual(bundleFromSrc.scratchpad)
      expect(bundleFromDest.requests.every((r) => r.source === 'import')).toBe(true)
      expect(bundleFromDest.requests.map((r) => ({ ...r, source: 'import' }))).toEqual(
        bundleFromSrc.requests.map((r) => ({ ...r, source: 'import' }))
      )

      // Second import into destDb is idempotent (no duplicate requests or awards)
      const res2 = await request(destApp)
        .post('/api/transfer/import-bundle')
        .send(bundleFromSrc)
      expect(res2.status).toBe(201)
      expect(res2.body.summary.importedRequests).toBe(0)
      expect(res2.body.summary.skippedRequests).toBe(2)
      expect(res2.body.summary.awardsSaved).toBe(0)
      expect(res2.body.summary.offersSaved).toBe(0)
      expect(res2.body.summary.scratchpadUpserted).toBe(1)

      const stats = destDb.getStats()
      expect(stats.totalRequests).toBe(2)
      expect(stats.totalAwards).toBe(2)
      expect(stats.totalOffers).toBe(3)
      expect(destDb.listScratchpadItems()).toHaveLength(1)
    } finally {
      srcDb.close()
      destDb.close()
    }
  })

  it('imports raw airline captures over HTTP via /api/transfer/import-capture and deduplicates repeats', async () => {
    const db = new FlightplanDb(':memory:')
    const app = createApp(db)

    try {
      const fixtureBytes = fs.readFileSync(AV_FIXTURE_PATH)
      const payload = {
        engine: 'AV',
        fromCity: 'BOG',
        toCity: 'JFK',
        departDate: '2026-06-15',
        quantity: 2,
        partners: true,
        filename: 'av-bog-jfk-2pax-2026.json',
        contentBase64: fixtureBytes.toString('base64')
      }

      const res1 = await request(app).post('/api/transfer/import-capture').send(payload)
      expect(res1.status).toBe(201)
      expect(res1.body.kind).toBe('capture')
      expect(res1.body.summary.skippedDuplicate).toBe(false)
      expect(res1.body.summary.awardsSaved).toBeGreaterThan(0)
      expect(res1.body.summary.offersSaved).toBeGreaterThan(0)

      // Re-uploading the exact same capture is skipped by contentHash dedup
      const res2 = await request(app).post('/api/transfer/import-capture').send(payload)
      expect(res2.status).toBe(201)
      expect(res2.body.summary.skippedDuplicate).toBe(true)
      expect(res2.body.summary.awardsSaved).toBe(0)
    } finally {
      db.close()
    }
  })

  it('CLI export -> CLI import auto-detects flightplan-bundle/v1 on disk', async () => {
    const dir = makeTempDir()
    const srcDbPath = path.join(dir, 'src.sqlite3')
    const destDbPath = path.join(dir, 'dest.sqlite3')
    const bundlePath = path.join(dir, 'backup.json.gz')

    const srcDb = new FlightplanDb(srcDbPath)
    seedSampleDb(srcDb)
    srcDb.close()

    const cli1 = buildCli()
    await cli1.parseAsync(['node', 'flightplan', 'export', '--db', srcDbPath, '--out', bundlePath])
    expect(fs.existsSync(bundlePath)).toBe(true)

    // Import via `--file` (auto-detects gzipped flightplan-bundle/v1 without needing --bundle or -w/-f/-t/-s)
    const cli2 = buildCli()
    await cli2.parseAsync(['node', 'flightplan', 'import', '--db', destDbPath, '--file', bundlePath])

    const destDb = new FlightplanDb(destDbPath)
    try {
      const stats = destDb.getStats()
      expect(stats.totalRequests).toBe(2)
      expect(stats.totalAwards).toBe(2)
      expect(stats.totalOffers).toBe(3)
      expect(destDb.listScratchpadItems()).toHaveLength(1)

      // Also verify direct importBundle rejects malformed bundle cleanly
      expect(() => importBundle(destDb, { schema: 'wrong/v1' })).toThrow(/Invalid Flightplan bundle/)
    } finally {
      destDb.close()
    }
  })
})
