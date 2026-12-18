import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { importOfflineCapture } from '../src/core/offlineImport.js'
import { Query } from '../src/core/Query.js'
import {
  cleanupAssets,
  cleanupOrphanedAssets,
  parseRequestsFromDb,
  saveResultsRequest
} from '../src/db/ingest.js'
import { FlightplanDb } from '../src/db/repository.js'
import { buildDefaultMockPayload, runOfflineMockSearch } from '../src/engines/mock/index.js'
import { createApp } from '../src/server/app.js'

describe('End-to-End Ingestion, Offline Import, Parse & Cleanup Pipeline', () => {
  const tempDirs: string[] = []
  const dbs: FlightplanDb[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-pipe-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close()
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('captures mock search, parses from disk to SQLite, serves via API, and cleans up orphans', async () => {
    const dir = makeTempDir()
    const dataDir = path.join(dir, 'data')
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-04-10',
      returnDate: '2027-04-17',
      cabin: 'business',
      quantity: 2,
      json: { path: path.join(dataDir, 'mock-hkg-hnd.json'), gzip: true }
    })

    const results = await runOfflineMockSearch(query)
    const requestId = saveResultsRequest(db, results)
    expect(requestId).toBeGreaterThan(0)

    // Parse pending requests
    const firstPass = parseRequestsFromDb(db)
    expect(firstPass.failed).toEqual([])
    expect(firstPass.processed).toBe(1)
    expect(firstPass.awardsSaved).toBe(2)

    // Without force, already-parsed request is skipped
    const secondPass = parseRequestsFromDb(db)
    expect(secondPass.processed).toBe(0)

    // With force, re-parses idempotently without duplicating awards
    const forcePass = parseRequestsFromDb(db, { force: true })
    expect(forcePass.processed).toBe(1)
    expect(forcePass.awardsSaved).toBe(2)

    const app = createApp(db)
    const res = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-04-01',
      endDate: '2027-04-30',
      direction: 'roundtrip',
      quantity: '2'
    })
    expect(res.status).toBe(200)
    expect(res.body.items).toHaveLength(2)

    // Verify orphan file cleanup
    const orphanPath = path.join(dataDir, 'orphan-file.json.gz')
    fs.writeFileSync(orphanPath, 'junk')

    const dryRun = cleanupOrphanedAssets(db, dataDir, { dryRun: true })
    expect(dryRun.removedFiles).toEqual([orphanPath])
    expect(fs.existsSync(orphanPath)).toBe(true)

    const actual = cleanupOrphanedAssets(db, dataDir)
    expect(actual.removedFiles).toEqual([orphanPath])
    expect(fs.existsSync(orphanPath)).toBe(false)
    expect(fs.existsSync(path.join(dataDir, 'mock-hkg-hnd.json.gz'))).toBe(true)
  })

  it('Review 07: imports authorized single JSON and HAR body offline, idempotently, and serves calendar', async () => {
    const dir = makeTempDir()
    const dataDir = path.join(dir, 'data')
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-06-10',
      cabin: 'business',
      quantity: 2
    })
    const payload = buildDefaultMockPayload(query)
    const harFile = path.join(dir, 'capture.har')
    fs.writeFileSync(
      harFile,
      JSON.stringify({
        log: {
          entries: [
            {
              request: { url: 'https://example.com/unrelated', cookies: [{ name: 'secret', value: 'x' }] },
              response: { content: { mimeType: 'text/html', text: '<html>ignore</html>' } }
            },
            {
              request: { url: 'https://example.com/api/award-search', cookies: [{ name: 'session', value: 'secret' }] },
              response: { content: { mimeType: 'application/json', text: JSON.stringify(payload) } }
            }
          ]
        }
      })
    )

    const first = await importOfflineCapture(db, {
      engine: 'MOCK',
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-06-10',
      cabin: 'business',
      quantity: 2,
      harPath: harFile,
      urlMatch: '/api/award-search',
      capturedAt: '2027-06-01T09:00:00.000Z',
      dataDir
    })
    expect(first.skippedDuplicate).toBe(false)
    expect(first.awardsSaved).toBe(1)
    expect(first.offersSaved).toBe(1)

    // Re-importing the exact same capture is idempotent (no count inflation, no timestamp change)
    const second = await importOfflineCapture(db, {
      engine: 'MOCK',
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-06-10',
      cabin: 'business',
      quantity: 2,
      harPath: harFile,
      urlMatch: '/api/award-search',
      capturedAt: '2027-06-05T12:00:00.000Z',
      dataDir
    })
    expect(second.skippedDuplicate).toBe(true)
    expect(second.capturedAt).toBe('2027-06-01T09:00:00.000Z')

    const app = createApp(db)
    const cal = await request(app).get('/api/calendar').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-06-01',
      endDate: '2027-06-30',
      direction: 'oneway',
      quantity: '2'
    })
    expect(cal.status).toBe(200)
    expect(cal.body.totalMatchingAwards).toBe(1)
    expect(cal.body.days['2027-06-10'].summaries[0].engine).toBe('MOCK')
  })

  it('Review 08.3: cleanup --older-than preserves shared files and supports dry-run', () => {
    const dir = makeTempDir()
    const dataDir = path.join(dir, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const sharedFile = path.join(dataDir, 'shared.json.gz')
    const oldOnlyFile = path.join(dataDir, 'old-only.json.gz')
    fs.writeFileSync(sharedFile, 'shared')
    fs.writeFileSync(oldOnlyFile, 'old')

    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const oldIso = new Date(Date.now() - 90 * 86400_000).toISOString()
    const freshIso = new Date().toISOString()

    db.insertRequest({
      engine: 'NH',
      partners: false,
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-01',
      assets: JSON.stringify({ json: [{ name: 'results', path: oldOnlyFile }] }),
      capturedAt: oldIso
    })
    db.insertRequest({
      engine: 'NH',
      partners: false,
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-02',
      assets: JSON.stringify({ json: [{ name: 'results', path: sharedFile }] }),
      capturedAt: oldIso
    })
    db.insertRequest({
      engine: 'NH',
      partners: false,
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-03',
      assets: JSON.stringify({ json: [{ name: 'results', path: sharedFile }] }),
      capturedAt: freshIso
    })

    const preview = cleanupAssets(db, dataDir, { dryRun: true, olderThan: 'P60D' })
    expect(preview.removedRequests).toBe(2)
    expect(preview.removedFiles).toEqual([oldOnlyFile])
    expect(preview.preservedSharedFiles).toEqual([path.resolve(sharedFile)])
    expect(fs.existsSync(oldOnlyFile)).toBe(true)

    const actual = cleanupAssets(db, dataDir, { olderThan: 'P60D' })
    expect(actual.removedRequests).toBe(2)
    expect(fs.existsSync(oldOnlyFile)).toBe(false)
    expect(fs.existsSync(sharedFile)).toBe(true)
  })
})
