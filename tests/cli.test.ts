import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildCli } from '../src/cli/commands.js'
import { planSearchDates } from '../src/cli/dateRules.js'
import { Award } from '../src/core/Award.js'
import { EngineConfig } from '../src/core/Config.js'
import { CABINS } from '../src/core/consts.js'
import { Engine } from '../src/core/Engine.js'
import { Flight } from '../src/core/Flight.js'
import { acquireProfileLock } from '../src/core/nativeBrowser.js'
import { Parser } from '../src/core/Parser.js'
import type { Query } from '../src/core/Query.js'
import type { Results } from '../src/core/Results.js'
import { LoginFailedError, Searcher } from '../src/core/Searcher.js'
import { FlightplanDb } from '../src/db/repository.js'
import type { EngineModule } from '../src/engines/registry.js'

const testConfig = new EngineConfig({
  id: 'NH',
  name: 'ANA',
  homeURL: 'https://www.ana.co.jp',
  searchURL: 'https://www.ana.co.jp',
  validation: { minDays: 1, maxDays: 355 },
  tripMinDays: 2,
  fares: [{ code: 'CS', cabin: CABINS.business, saver: true, name: 'Business' }]
})

describe('CLI Roundtrip Date Rules & TTL', () => {
  it('requires exactly one return rule and rejects conflicting flags', () => {
    // Missing return rule on roundtrip
    expect(() =>
      planSearchDates({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-01-10',
        oneway: false,
        config: testConfig,
        todayIso: '2027-01-01'
      })
    ).toThrow(/exactly one return rule/)

    // Conflicting returnDate and tripDays
    expect(() =>
      planSearchDates({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-01-10',
        oneway: false,
        returnDate: '2027-01-15',
        tripDays: 5,
        config: testConfig,
        todayIso: '2027-01-01'
      })
    ).toThrow(/exactly one return rule/)

    // Conflicting oneway + tripDays
    expect(() =>
      planSearchDates({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-01-10',
        oneway: true,
        tripDays: 5,
        config: testConfig,
        todayIso: '2027-01-01'
      })
    ).toThrow(/Conflicting options/)
  })

  it('handles month-end, leap day, and rejects returns exceeding booking window', () => {
    // Month-end: Jan 31 + 2d -> Feb 2
    const monthEnd = planSearchDates({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-31',
      endDate: '2027-02-01',
      oneway: false,
      tripDays: 2,
      config: testConfig,
      todayIso: '2027-01-01'
    })
    expect(monthEnd).toEqual([
      { departDate: '2027-01-31', returnDate: '2027-02-02' },
      { departDate: '2027-02-01', returnDate: '2027-02-03' }
    ])

    // Leap day: 2028-02-28 + 2d -> 2028-03-01 (and 2028-02-29 + 2d -> 2028-03-02)
    const leap = planSearchDates({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2028-02-28',
      endDate: '2028-02-29',
      oneway: false,
      tripDays: 2,
      config: testConfig,
      todayIso: '2028-01-01'
    })
    expect(leap).toEqual([
      { departDate: '2028-02-28', returnDate: '2028-03-01' },
      { departDate: '2028-02-29', returnDate: '2028-03-02' }
    ])

    // Final outbound whose return exceeds maxDays (355) is rejected
    expect(() =>
      planSearchDates({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-12-20',
        oneway: false,
        tripDays: 5,
        config: testConfig,
        todayIso: '2027-01-01'
      })
    ).toThrow(/exceeds NH booking window/)
  })

  it('respects fresh empty observations within TTL and re-searches expired positive observations', () => {
    const db = new FlightplanDb(':memory:')
    try {
      const now = '2027-01-10T12:00:00.000Z'
      const freshEmptyTime = '2027-01-10T06:00:00.000Z' // 6h ago (< 24h TTL)
      const expiredTime = '2027-01-08T00:00:00.000Z' // 60h ago (> 24h TTL)

      db.insertRequest({
        engine: 'NH',
        accountScope: 'default',
        partners: false,
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-02-01',
        returnDate: null,
        cabin: 'business',
        quantity: 1,
        assets: '{}',
        status: 'success',
        offerCount: 0,
        capturedAt: freshEmptyTime
      })

      db.insertRequest({
        engine: 'NH',
        accountScope: 'default',
        partners: false,
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-02-02',
        returnDate: null,
        cabin: 'business',
        quantity: 1,
        assets: '{}',
        status: 'success',
        offerCount: 2,
        capturedAt: expiredTime
      })

      const freshSkip = db.findFreshSuccessfulRequest(
        {
          engine: 'NH',
          accountScope: 'default',
          partners: false,
          fromCity: 'HKG',
          toCity: 'HND',
          departDate: '2027-02-01',
          returnDate: null,
          cabin: 'business',
          quantity: 1
        },
        24,
        now
      )
      expect(freshSkip).toBeDefined()

      const expiredHit = db.findFreshSuccessfulRequest(
        {
          engine: 'NH',
          accountScope: 'default',
          partners: false,
          fromCity: 'HKG',
          toCity: 'HND',
          departDate: '2027-02-02',
          returnDate: null,
          cabin: 'business',
          quantity: 1
        },
        24,
        now
      )
      expect(expiredHit).toBeUndefined()
    } finally {
      db.close()
    }
  })
})

class StubParser extends Parser {
  parse(_results: Results): Array<Flight | Award> {
    return []
  }
}

function createStubAuthEngine(hooks: {
  isLoggedIn: (page: Page) => Promise<boolean>
  onSearch?: (page: Page, query: Query, results: Results) => Promise<void>
}): { engine: Engine; fakePage: Page; searchCalls: Query[] } {
  const searchCalls: Query[] = []
  const config = new EngineConfig({
    id: 'NH',
    name: 'ANA',
    homeURL: 'about:blank',
    searchURL: 'about:blank',
    loginRequired: true,
    validation: { minDays: 1, maxDays: 355 },
    fares: [{ code: 'CS', cabin: CABINS.business, saver: true, name: 'Business' }]
  })

  class StubSearcher extends Searcher {
    override async isLoggedIn(page: Page): Promise<boolean> {
      return hooks.isLoggedIn(page)
    }

    async search(page: Page, query: Query, results: Results): Promise<void> {
      searchCalls.push(query)
      if (hooks.onSearch) {
        await hooks.onSearch(page, query, results)
      }
    }
  }

  const mod: EngineModule = {
    config,
    createSearcher: (eng) => new StubSearcher(eng),
    createParser: (cfg) => new StubParser(cfg.id, cfg)
  }

  const engine = new Engine(mod)
  const fakePage = {
    isClosed: () => false,
    setDefaultNavigationTimeout: () => {},
    setDefaultTimeout: () => {}
  } as unknown as Page

  vi.spyOn(
    engine as unknown as { launchContext: () => Promise<void> },
    'launchContext'
  ).mockImplementation(async () => {
    engine.page = fakePage
  })

  return { engine, fakePage, searchCalls }
}

describe('CLI & Engine Interactive Auth Polling & Profile Lock Protection', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-cli-auth-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    process.exitCode = undefined
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('auto-polls isLoggedIn() during Engine.authenticate() without blocking on stdin ENTER', async () => {
    let checks = 0
    const { engine } = createStubAuthEngine({
      isLoggedIn: async () => {
        checks += 1
        return checks >= 3
      }
    })
    const onPrompt = vi.fn()

    try {
      const res = await engine.authenticate({
        profileDir: path.join(makeTempDir(), 'nh-default'),
        pollIntervalMs: 10,
        timeoutMs: 500,
        onPrompt
      })
      expect(res.loggedIn).toBe(true)
      expect(checks).toBeGreaterThanOrEqual(3)
      expect(onPrompt).toHaveBeenCalledTimes(1)
    } finally {
      await engine.close()
    }
  })

  it('honors timeoutMs on Engine.authenticate() and returns loggedIn=false when confirmation check throws', async () => {
    const { engine: timeoutEngine } = createStubAuthEngine({
      isLoggedIn: async () => false
    })
    try {
      const timedOut = await timeoutEngine.authenticate({
        profileDir: path.join(makeTempDir(), 'nh-timeout'),
        pollIntervalMs: 10,
        timeoutMs: 45,
        onPrompt: () => {}
      })
      expect(timedOut.loggedIn).toBe(false)
    } finally {
      await timeoutEngine.close()
    }

    // Regression: waitForUserConfirmation=true must NOT flip loggedIn to true when isLoggedIn throws
    let confirmChecks = 0
    const { engine: confirmEngine } = createStubAuthEngine({
      isLoggedIn: async () => {
        confirmChecks += 1
        if (confirmChecks === 1) return false
        throw new Error('Execution context was destroyed')
      }
    })
    try {
      const confirmed = await confirmEngine.authenticate({
        profileDir: path.join(makeTempDir(), 'nh-confirm-err'),
        waitForUserConfirmation: true,
        onPrompt: async () => {}
      })
      expect(confirmed.loggedIn).toBe(false)
    } finally {
      await confirmEngine.close()
    }
  })

  it('waits inline for interactive login during Engine.search() in headed CLI mode and continues in warm session', async () => {
    let checks = 0
    const { engine, searchCalls } = createStubAuthEngine({
      isLoggedIn: async () => {
        checks += 1
        if (checks === 1) return false
        if (checks === 2) throw new Error('Transient OAuth redirect')
        return true
      }
    })

    const onAuthPrompt = vi.fn()
    const onAuthSuccess = vi.fn()
    const futureDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)

    try {
      await engine.initialize({
        headless: false,
        throttle: false,
        interactiveAuth: true,
        authPollIntervalMs: 10,
        authTimeoutMs: 500,
        onAuthPrompt,
        onAuthSuccess
      })

      const results = await engine.search({
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: futureDate,
        cabin: 'business',
        quantity: 1
      })

      expect(results.ok).toBe(true)
      expect(onAuthPrompt).toHaveBeenCalledTimes(1)
      expect(onAuthSuccess).toHaveBeenCalledTimes(1)
      expect(searchCalls).toHaveLength(1)
    } finally {
      await engine.close()
    }
  })

  it('fails immediately with LoginFailedError without polling when interactiveAuth is false or headless is true', async () => {
    const { engine, searchCalls } = createStubAuthEngine({
      isLoggedIn: async () => false
    })
    const onAuthPrompt = vi.fn()
    const futureDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)

    try {
      await engine.initialize({
        headless: true,
        throttle: false,
        interactiveAuth: true,
        onAuthPrompt
      })

      const results = await engine.search({
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: futureDate,
        cabin: 'business',
        quantity: 1
      })

      expect(results.ok).toBe(false)
      expect(results.error).toBeInstanceOf(LoginFailedError)
      expect(onAuthPrompt).not.toHaveBeenCalled()
      expect(searchCalls).toHaveLength(0)
    } finally {
      await engine.close()
    }
  })

  it('blocks CLI auth and search cleanly when profile directory is locked by a running Flightplan server', async () => {
    const root = makeTempDir()
    const profileDir = path.join(root, 'cx-default')
    const dbPath = path.join(root, 'test.sqlite3')
    const futureDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)

    const serverLease = acquireProfileLock(profileDir, {
      source: 'server',
      engineId: 'CX'
    })

    const errorLogs: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errorLogs.push(args.map(String).join(' '))
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    try {
      await buildCli().parseAsync([
        'node',
        'flightplan',
        'auth',
        'CX',
        '--profile-dir',
        profileDir
      ])
      expect(process.exitCode).toBe(1)
      expect(errorLogs.some((line) => line.includes('Flightplan server'))).toBe(true)

      process.exitCode = undefined
      errorLogs.length = 0

      await buildCli().parseAsync([
        'node',
        'flightplan',
        'search',
        '-w',
        'CX',
        '-f',
        'HKG',
        '-t',
        'HND',
        '-s',
        futureDate,
        '--profile-dir',
        profileDir,
        '--db',
        dbPath
      ])
      expect(process.exitCode).toBe(1)
      expect(errorLogs.some((line) => line.includes('Flightplan server'))).toBe(true)
    } finally {
      serverLease.release()
    }
  })
})
