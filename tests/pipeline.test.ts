import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { Query } from '../src/core/Query.js'
import {
  cleanupOrphanedAssets,
  parseRequestsFromDb,
  saveResultsRequest
} from '../src/db/ingest.js'
import { FlightplanDb } from '../src/db/repository.js'
import { runOfflineMockSearch } from '../src/engines/mock/index.js'
import { createApp } from '../src/server/app.js'

describe('End-to-End Ingestion & Parse Pipeline', () => {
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
    expect(firstPass.awardsSaved).toBe(2) // outbound + return

    // Without force, already-parsed request is skipped
    const secondPass = parseRequestsFromDb(db)
    expect(secondPass.processed).toBe(0)

    // With force, re-parses idempotently without duplicating awards
    const forcePass = parseRequestsFromDb(db, { force: true })
    expect(forcePass.processed).toBe(1)
    expect(forcePass.awardsSaved).toBe(2)

    const dbResults = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-04-01',
      endDate: '2027-04-30',
      direction: 'roundtrip',
      quantity: 2
    })
    expect(dbResults).toHaveLength(2)
    expect(dbResults[0].segments[0].flight).toBe('NH860')
    expect(dbResults[1].segments[0].flight).toBe('NH859')

    // Verify API serves ingested data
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
    expect(res.body).toHaveLength(2)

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
})
