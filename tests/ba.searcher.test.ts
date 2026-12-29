import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page, Response } from 'playwright'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Engine } from '../src/core/Engine.js'
import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import {
  BlockedAccessError,
  BotDetectedError,
  BurstLimitError,
  LoginFailedError
} from '../src/core/Searcher.js'
import { baConfig } from '../src/engines/ba/index.js'
import { BASearcher } from '../src/engines/ba/searcher.js'
import { AccountSessionManager } from '../src/server/accounts.js'

const SAMPLE_BA_HTML = fs.readFileSync(
  path.resolve('tests/fixtures/ba/ba-lon-nyc-2026.html'),
  'utf8'
)

interface BaMockPageOptions {
  initialUrl?: string
  cookies?: Array<{ name: string; value: string }>
  visibleSelectors?: string[]
  quoteCandidates?: Array<{ radioId: string; quoteKey: string; baCabinCode: string }>
  onSubmitClick?: (emitResponse: (res: Partial<Response>) => void) => void
}

function createBaMockPage(opts: BaMockPageOptions = {}) {
  const emitter = new EventEmitter()
  let currentUrl =
    opts.initialUrl ??
    'https://www.britishairways.com/travel/redeem/execclub/_gf/en_hk?eId=106019&tab_selected=redeem&redemption_type=STD_RED&gettoken=true'
  const visibleSet = new Set(opts.visibleSelectors ?? [])
  const clickedSelectors: string[] = []
  let submitted = false
  let quoteClickCount = 0

  const emitResponse = (partial: Partial<Response>) => {
    const res = {
      url: () => partial.url?.() ?? currentUrl,
      status: () => partial.status?.() ?? 200
    } as unknown as Response
    emitter.emit('response', res)
  }

  const makeLocator = (selector: string) => {
    const loc: Record<string, unknown> = {
      first: () => loc,
      isVisible: async () => {
        if (visibleSet.has(selector)) return true
        if (selector === '#plan_redeem_trip #departurePoint') return !submitted
        if (selector === '#flt_selection_form') return submitted
        if (selector.startsWith('ul#destChoices > li[id=')) return true
        if (selector.startsWith('button.flight-cabin-detail.seats-available:has(')) return submitted
        if (selector.startsWith('a.date-tabs[title=')) return submitted
        return false
      },
      isChecked: async () => false,
      click: async () => {
        clickedSelectors.push(selector)
        if (selector === '#submitBtn') {
          submitted = true
          currentUrl = 'https://www.britishairways.com/travel/redeem/execclub/_gf/en_hk'
          opts.onSubmitClick?.(emitResponse)
        } else if (selector.startsWith('button.flight-cabin-detail.seats-available:has(')) {
          quoteClickCount += 1
        }
      },
      fill: async () => {},
      type: async () => {},
      selectOption: async () => {},
      getAttribute: async (name: string) => {
        if (name === 'data-formtoken') return String(1000 + quoteClickCount)
        return null
      },
      textContent: async () => {
        if (selector === '#priceDetails .totalPriceAviosTxt') {
          return quoteClickCount > 0 ? '88000 Avios + 5,827.74 HKD' : ''
        }
        if (selector === '#article_0 .orign-date') {
          return 'Thu 11 Mar 2027'
        }
        return ''
      },
      innerText: async () => '',
      allTextContents: async () => []
    }
    return loc
  }

  const page = {
    url: () => currentUrl,
    context: () => ({
      cookies: async () => opts.cookies ?? []
    }),
    on: (event: string, fn: (...args: unknown[]) => void) => emitter.on(event, fn),
    off: (event: string, fn: (...args: unknown[]) => void) => emitter.off(event, fn),
    locator: (selector: string) => makeLocator(selector),
    goto: async (url: string) => {
      currentUrl = url
      return { url: () => currentUrl, status: () => 200 } as unknown as Response
    },
    evaluate: async () =>
      opts.quoteCandidates ?? [
        {
          radioId: 'journey0RadioButton0CabinCodeM',
          quoteKey: 'BA|LHR-JFK|offpeak|M',
          baCabinCode: 'M'
        }
      ],
    content: async () => SAMPLE_BA_HTML,
    _clickedSelectors: clickedSelectors
  }

  return page as unknown as Page & { _clickedSelectors: string[] }
}

function makeFakeEngine(): Engine & { cooldownTriggered: number } {
  const fake = {
    config: baConfig,
    cooldownTriggered: 0,
    _triggerCooldown() {
      fake.cooldownTriggered += 1
    }
  }
  return fake as unknown as Engine & { cooldownTriggered: number }
}

describe('BASearcher & AccountSessionManager (British Airways Club 2026)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  function fastSearcher(engine: Engine, maxBurst?: number): BASearcher {
    const s = new BASearcher(engine, maxBurst)
    vi.spyOn(
      s as unknown as { waitBetween: () => Promise<void> },
      'waitBetween'
    ).mockImplementation(() => new Promise((r) => setTimeout(r, 5)))
    return s
  }

  it('registers BA as login-required with 10/20m burst quota in AccountSessionManager', () => {
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-ba-acc-'))
    tempDirs.push(emptyRoot)

    const accounts = new AccountSessionManager({
      profileDirResolver: (id) => path.join(emptyRoot, id.toLowerCase()),
      notifier: { notify: vi.fn().mockResolvedValue(undefined) } as never
    })

    const baStatus = accounts.getStatus('BA')
    expect(baStatus.state).toBe('signed_out')
    expect(baStatus.quota.limit).toBe(10)
    expect(baStatus.paceHint).toContain('10/20m')
  })

  it('recognizes NextGen auth cookies even when legacy header lacks logout, clicks label[for=oneWay], and collects deduplicated quotes', async () => {
    const engine = makeFakeEngine()
    const searcher = fastSearcher(engine)

    const loginRedirectPage = createBaMockPage({
      initialUrl: 'https://www.britishairways.com/nx/b/account/en/hk/account/pre-login'
    })
    expect(await searcher.isLoggedIn(loginRedirectPage)).toBe(false)

    const authedPage = createBaMockPage({
      cookies: [
        { name: 'token', value: 'present' },
        { name: 'execTier', value: 'Blue' }
      ]
    })
    expect(await searcher.isLoggedIn(authedPage)).toBe(true)

    const query = new Query({
      fromCity: 'LON',
      toCity: 'NYC',
      departDate: '2027-03-10',
      cabin: 'economy',
      quantity: 1,
      partners: true
    })
    const results = new Results('BA', query, null)
    await searcher.search(authedPage, query, results)

    expect(results.ok).toBe(true)
    expect(authedPage._clickedSelectors).toContain('ul#destChoices > li[id="LON"]')
    expect(authedPage._clickedSelectors).toContain('ul#destChoices > li[id="NYC"]')
    expect(authedPage._clickedSelectors).toContain('label[for="oneWay"]')
    expect(authedPage._clickedSelectors).toContain('#submitBtn')
    const quotes = results.contents('json', 'quotes') as {
      byKey: Record<string, unknown>
      byRadioId: Record<string, unknown>
    }
    expect(Object.keys(quotes.byKey).length).toBeLessThanOrEqual(6)
    expect(quotes.byKey['BA|LHR-JFK|offpeak|M']).toEqual({
      avios: 88000,
      cashAmount: 5827.74,
      cashCurrency: 'HKD',
      feesText: '5827.74 HKD',
      totalForPax: 1
    })
    expect(quotes.byRadioId['journey0RadioButton0CabinCodeM']).toEqual({
      avios: 88000,
      cashAmount: 5827.74,
      cashCurrency: 'HKD',
      feesText: '5827.74 HKD',
      totalForPax: 1
    })

    // Sequential 7-day `TabSelection` ribbon modify() for next day
    const nextQuery = new Query({
      fromCity: 'LON',
      toCity: 'NYC',
      departDate: '2027-03-11',
      cabin: 'economy',
      quantity: 1,
      partners: true
    })
    const modResults = new Results('BA', nextQuery, null)
    const modified = await searcher.modify(
      authedPage,
      { departDate: true },
      nextQuery,
      query,
      modResults
    )
    expect(modified).toBe(true)
    expect(authedPage._clickedSelectors).toContain('a.date-tabs[title="Thu 11 Mar"]')
    expect(searcher.getQuotaStatus().used).toBe(2)
  })

  it('halts immediately on unauthenticated session, 403/429 WAF block, Queue-IT/CAPTCHA, and burst ceiling', async () => {
    const engine = makeFakeEngine()
    const q = new Query({ fromCity: 'LON', toCity: 'NYC', departDate: '2027-03-10', quantity: 1 })

    // 1. Signed out -> LoginFailedError
    await expect(
      fastSearcher(engine).search(createBaMockPage({ cookies: [] }), q, new Results('BA', q, null))
    ).rejects.toThrow(LoginFailedError)

    // 2. 429 -> BlockedAccessError
    const page429 = createBaMockPage({
      cookies: [{ name: 'token', value: 'present' }],
      onSubmitClick: (emitResponse) => {
        emitResponse({
          url: () => 'https://www.britishairways.com/travel/redeem/execclub/_gf/en_hk',
          status: () => 429
        })
      }
    })
    await expect(
      fastSearcher(engine).search(page429, q, new Results('BA', q, null))
    ).rejects.toThrow(BlockedAccessError)

    // 3. Queue-IT URL -> BotDetectedError
    const pageQueue = createBaMockPage({
      initialUrl: 'https://ba.queue-it.net/?c=britishairways',
      cookies: [{ name: 'token', value: 'present' }]
    })
    await expect(
      fastSearcher(engine).search(pageQueue, q, new Results('BA', q, null))
    ).rejects.toThrow(BotDetectedError)

    // 4. Burst limit -> BurstLimitError
    const capSearcher = fastSearcher(engine, 1)
    const pageOk = createBaMockPage({ cookies: [{ name: 'token', value: 'present' }] })
    await capSearcher.search(pageOk, q, new Results('BA', q, null))
    await expect(capSearcher.search(pageOk, q, new Results('BA', q, null))).rejects.toThrow(
      BurstLimitError
    )
    expect(engine.cooldownTriggered).toBeGreaterThanOrEqual(3)
  })
})
