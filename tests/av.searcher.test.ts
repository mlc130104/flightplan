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
import { avConfig } from '../src/engines/av/index.js'
import { AVSearcher, sanitizeAvPayload } from '../src/engines/av/searcher.js'
import { AccountSessionManager } from '../src/server/accounts.js'

interface AvMockPageOptions {
  initialUrl?: string
  cookies?: Array<{ name: string; value: string }>
  visibleSelectors?: string[]
  titleText?: string
  onSubmitClick?: (emitResponse: (res: Partial<Response>) => void) => void
}

function createAvMockPage(opts: AvMockPageOptions = {}) {
  const emitter = new EventEmitter()
  let currentUrl = opts.initialUrl ?? 'https://www.lifemiles.com/fly/find'
  const visibleSet = new Set(opts.visibleSelectors ?? [])
  const typedValues: string[] = []

  const emitResponse = (partial: Partial<Response>) => {
    const res = {
      url: () => partial.url?.() ?? currentUrl,
      status: () => partial.status?.() ?? 200,
      json: partial.json ?? (async () => ({})),
      request: () => ({
        postData: () =>
          (partial as unknown as { _postData?: string })._postData ?? null
      })
    } as unknown as Response
    emitter.emit('response', res)
  }

  const makeLocator = (selector: string) => {
    const loc: Record<string, unknown> = {
      filter: () => loc,
      locator: (child: string) => makeLocator(child),
      first: () => loc,
      isVisible: async () =>
        visibleSet.has(selector) ||
        selector.includes('waru-BookerContent_nonMobileTripTypeButton') ||
        selector.includes('waru-MetropolisAirportsDropdown_airportsDropdownButton') ||
        selector.includes('waru-CalendarAvContent_wrapper') ||
        selector.includes('waru-Month_wrapper') ||
        selector.includes('waru-Day_day'),
      click: async () => {
        if (selector.includes('waru-BookerContent_bookerActionButtonLarge')) {
          currentUrl = 'https://www.lifemiles.com/air-redemption'
          opts.onSubmitClick?.(emitResponse)
        }
      },
      fill: async () => {},
      type: async (val: string) => {
        typedValues.push(val)
      },
      allTextContents: async () => (opts.titleText ? [opts.titleText] : [])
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
    _typedValues: typedValues
  }

  return page as unknown as Page & { _typedValues: string[] }
}

function makeFakeEngine(): Engine & { cooldownTriggered: number } {
  const fake = {
    config: avConfig,
    cooldownTriggered: 0,
    _triggerCooldown() {
      fake.cooldownTriggered += 1
    }
  }
  return fake as unknown as Engine & { cooldownTriggered: number }
}

describe('AVSearcher & AccountSessionManager (Avianca LifeMiles 2026)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  function fastSearcher(engine: Engine, maxBurst?: number): AVSearcher {
    const s = new AVSearcher(engine, maxBurst)
    vi.spyOn(
      s as unknown as { waitBetween: () => Promise<void> },
      'waitBetween'
    ).mockImplementation(() => new Promise((r) => setTimeout(r, 5)))
    return s
  }

  it('registers AV as login-required with 10/20m burst quota in AccountSessionManager', () => {
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-av-acc-'))
    tempDirs.push(emptyRoot)

    const accounts = new AccountSessionManager({
      profileDirResolver: (id) => path.join(emptyRoot, id.toLowerCase()),
      notifier: { notify: vi.fn().mockResolvedValue(undefined) } as never
    })

    const avStatus = accounts.getStatus('AV')
    expect(avStatus.state).toBe('signed_out')
    expect(avStatus.quota.limit).toBe(10)
    expect(avStatus.paceHint).toContain('10/20m')
  })

  it('strips session/signature fields (`sch`, `idCotizacion`, `ftNum`) before persisting JSON', () => {
    const sanitized = sanitizeAvPayload({
      status: 'success',
      idCotizacion: '123456789012345678',
      sch: { schHcfltrc: 'secret-sig' },
      tripsList: [
        {
          departingCityCode: 'BOG',
          products: [
            {
              id: 14,
              totalMiles: '16490',
              sch: { schFc: 'secret-sig-2' },
              flights: [{ id: 'AV210', sch: 'secret-flight-sig' }]
            }
          ]
        }
      ]
    }) as Record<string, unknown>

    expect(sanitized.idCotizacion).toBeUndefined()
    expect(sanitized.sch).toBeUndefined()
    const serialized = JSON.stringify(sanitized)
    expect(serialized).not.toContain('secret-sig')
    expect(serialized).toContain('AV210')
  })

  it('detects logged-in cookies vs Keycloak SSO redirect and captures sanitized find-flight-private JSON', async () => {
    const engine = makeFakeEngine()
    const searcher = fastSearcher(engine)

    const ssoPage = createAvMockPage({
      initialUrl: 'https://sso.lifemiles.com/auth/realms/lifemiles/protocol/openid-connect/auth'
    })
    expect(await searcher.isLoggedIn(ssoPage)).toBe(false)

    const authedPage = createAvMockPage({
      cookies: [{ name: 'rfhtkn', value: 'present' }],
      onSubmitClick: (emitResponse) => {
        setTimeout(() => {
          emitResponse({
            url: () => 'https://api.lifemiles.com/svc/air-redemption-find-flight-private',
            status: () => 200,
            json: async () => ({
              status: 'success',
              sch: { schHcfltrc: 'should-strip' },
              tripsList: null
            }),
            ...({ _postData: JSON.stringify({ od: { depDate: '2027-01-20' } }) } as object)
          })
        }, 10)
      }
    })
    expect(await searcher.isLoggedIn(authedPage)).toBe(true)

    const query = new Query({
      fromCity: 'BOG',
      toCity: 'JFK',
      departDate: '2027-01-20',
      quantity: 1,
      partners: true
    })
    const results = new Results('AV', query, null)
    await searcher.search(authedPage, query, results)

    expect(results.ok).toBe(true)
    const saved = results.contents('json', 'results') as Record<string, unknown>
    expect(saved.status).toBe('success')
    expect(saved.tripsList).toBeNull()
    expect(saved.sch).toBeUndefined()
    expect(searcher.getQuotaStatus().used).toBe(1)
    expect(authedPage._typedValues).toEqual(['BOG', 'JFK'])
  })

  it('halts immediately on 401 session expiry, 403/429 WAF block, CAPTCHA, and burst ceiling', async () => {
    const engine = makeFakeEngine()

    // 1. 401 -> LoginFailedError
    const searcher401 = fastSearcher(engine)
    const page401 = createAvMockPage({
      cookies: [{ name: 'rfhtkn', value: 'present' }],
      onSubmitClick: (emitResponse) => {
        setTimeout(() => {
          emitResponse({
            url: () => 'https://api.lifemiles.com/svc/air-redemption-find-flight-private',
            status: () => 401
          })
        }, 10)
      }
    })
    await expect(
      searcher401.search(
        page401,
        new Query({ fromCity: 'BOG', toCity: 'JFK', departDate: '2027-01-20', quantity: 1 }),
        new Results('AV', new Query({ fromCity: 'BOG', toCity: 'JFK', departDate: '2027-01-20', quantity: 1 }), null)
      )
    ).rejects.toThrow(LoginFailedError)

    // 2. 429 -> BlockedAccessError + cooldown
    const searcher429 = fastSearcher(engine)
    const page429 = createAvMockPage({
      cookies: [{ name: 'rfhtkn', value: 'present' }],
      onSubmitClick: (emitResponse) => {
        setTimeout(() => {
          emitResponse({
            url: () => 'https://api.lifemiles.com/svc/air-redemption-find-flight-private',
            status: () => 429
          })
        }, 10)
      }
    })
    await expect(
      searcher429.search(
        page429,
        new Query({ fromCity: 'BOG', toCity: 'JFK', departDate: '2027-01-20', quantity: 1 }),
        new Results('AV', new Query({ fromCity: 'BOG', toCity: 'JFK', departDate: '2027-01-20', quantity: 1 }), null)
      )
    ).rejects.toThrow(BlockedAccessError)

    // 3. CAPTCHA -> BotDetectedError
    const searcherBot = fastSearcher(engine)
    const pageBot = createAvMockPage({
      cookies: [{ name: 'rfhtkn', value: 'present' }],
      visibleSelectors: ['#akamai-challenge']
    })
    await expect(
      searcherBot.search(
        pageBot,
        new Query({ fromCity: 'BOG', toCity: 'JFK', departDate: '2027-01-20', quantity: 1 }),
        new Results('AV', new Query({ fromCity: 'BOG', toCity: 'JFK', departDate: '2027-01-20', quantity: 1 }), null)
      )
    ).rejects.toThrow(BotDetectedError)

    // 4. Burst cap -> BurstLimitError
    const searcherCap = fastSearcher(engine, 1)
    const pageOk = createAvMockPage({
      cookies: [{ name: 'rfhtkn', value: 'present' }],
      onSubmitClick: (emitResponse) => {
        setTimeout(() => {
          emitResponse({
            url: () => 'https://api.lifemiles.com/svc/air-redemption-find-flight-private',
            status: () => 200,
            json: async () => ({ status: 'success', tripsList: null })
          })
        }, 10)
      }
    })
    const q = new Query({ fromCity: 'BOG', toCity: 'JFK', departDate: '2027-01-20', quantity: 1 })
    await searcherCap.search(pageOk, q, new Results('AV', q, null))
    await expect(searcherCap.search(pageOk, q, new Results('AV', q, null))).rejects.toThrow(
      BurstLimitError
    )
    expect(engine.cooldownTriggered).toBeGreaterThanOrEqual(3)
  })
})
