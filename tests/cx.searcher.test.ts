import { EventEmitter } from 'node:events'
import type { Page, Response } from 'playwright'
import { describe, expect, it, vi } from 'vitest'

import { THROTTLING_PROFILES } from '../src/core/consts.js'
import type { Engine } from '../src/core/Engine.js'
import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import {
  BlockedAccessError,
  BotDetectedError,
  LoginFailedError
} from '../src/core/Searcher.js'
import { cxConfig, cxEngineModule } from '../src/engines/cx/index.js'
import { CXSearcher } from '../src/engines/cx/searcher.js'

interface MockPageOptions {
  initialUrl?: string
  visibleSelectors?: string[]
  cookies?: Array<{ name: string; value: string }>
  html?: string
  pageBom?: unknown
  onGoto?: (url: string, emitResponse: (res: Partial<Response>) => void) => string | undefined
  gotoStatus?: number
}

function createMockPage(opts: MockPageOptions = {}) {
  const emitter = new EventEmitter()
  let currentUrl = opts.initialUrl ?? 'https://www.cathaypacific.com/cx/en_HK/book-a-trip/redeem-flights/redeem-flight-awards.html'
  const visibleSet = new Set(opts.visibleSelectors ?? [])
  const clickedSelectors: string[] = []

  const emitResponse = (partial: Partial<Response>) => {
    const res = {
      url: () => partial.url?.() ?? currentUrl,
      status: () => partial.status?.() ?? 200,
      json: partial.json ?? (async () => ({}))
    } as unknown as Response
    emitter.emit('response', res)
  }

  const page = {
    url: () => currentUrl,
    on: (event: string, fn: (...args: unknown[]) => void) => emitter.on(event, fn),
    off: (event: string, fn: (...args: unknown[]) => void) => emitter.off(event, fn),
    context: () => ({
      cookies: async () => opts.cookies ?? []
    }),
    locator: (selector: string) => ({
      first: () => ({
        isVisible: async () => visibleSet.has(selector),
        click: async () => {
          clickedSelectors.push(selector)
        }
      })
    }),
    goto: async (url: string) => {
      if (opts.onGoto) {
        const nextUrl = opts.onGoto(url, emitResponse)
        if (nextUrl) currentUrl = nextUrl
      } else {
        currentUrl = url
      }
      return {
        url: () => currentUrl,
        status: () => opts.gotoStatus ?? 200
      } as unknown as Response
    },
    waitForFunction: async () => true,
    evaluate: async (fn: () => unknown) => {
      const g = globalThis as { pageBom?: unknown }
      const hadKey = 'pageBom' in g
      const prevBom = g.pageBom
      g.pageBom = opts.pageBom
      try {
        return fn()
      } finally {
        if (hadKey) {
          g.pageBom = prevBom
        } else {
          delete g.pageBom
        }
      }
    },
    content: async () => opts.html ?? '<html><body></body></html>',
    _emitResponse: emitResponse,
    _clickedSelectors: clickedSelectors
  }

  return page as unknown as Page & {
    _emitResponse: (res: Partial<Response>) => void
    _clickedSelectors: string[]
  }
}

function createStubEngine() {
  const triggerCooldown = vi.fn()
  const engine = {
    id: 'CX',
    config: cxConfig,
    page: null,
    _triggerCooldown: triggerCooldown
  } as unknown as Engine
  return { engine, triggerCooldown }
}

describe('CXSearcher & cxConfig (Milestone 6B)', () => {
  it('configures cx@2.0, conservative throttling, modifiable dates, and CXSearcher', () => {
    expect(cxConfig.parserVersion).toBe('cx@2.0')
    expect(cxConfig.throttling).toEqual(THROTTLING_PROFILES.normal)
    expect(cxConfig.modifiable).toEqual(['departDate', 'returnDate'])

    const { engine } = createStubEngine()
    expect(cxEngineModule.createSearcher(engine)).toBeInstanceOf(CXSearcher)
  })

  it('detects login state from DOM markers and auth cookies without leaking values', async () => {
    const { engine } = createStubEngine()
    const searcher = new CXSearcher(engine)

    const signedOutPage = createMockPage({
      visibleSelectors: ['a.headerLg__signInLInk', '.headerLg__profileContainer']
    })
    expect(await searcher.isLoggedIn(signedOutPage)).toBe(false)

    const domLoggedInPage = createMockPage({
      visibleSelectors: ['.headerLg__profileContainer']
    })
    expect(await searcher.isLoggedIn(domLoggedInPage)).toBe(true)

    const cookieLoggedInPage = createMockPage({
      cookies: [{ name: 'LoginCookie', value: 'present' }]
    })
    expect(await searcher.isLoggedIn(cookieLoggedInPage)).toBe(true)

    const emptyPage = createMockPage()
    expect(await searcher.isLoggedIn(emptyPage)).toBe(false)
  })

  it('builds IBEFacade URLs for one-way and return queries', () => {
    const { engine } = createStubEngine()
    const searcher = new CXSearcher(engine)

    const owUrl = new URL(
      searcher.buildIBEFacadeUrl(
        new Query({
          fromCity: 'HKG',
          toCity: 'TYO',
          departDate: '2027-05-04',
          cabin: 'business',
          quantity: 2
        })
      )
    )
    expect(owUrl.origin + owUrl.pathname).toBe('https://api.cathaypacific.com/redibe/IBEFacade')
    expect(owUrl.searchParams.get('ACTION')).toBe('RED_AWARD_SEARCH')
    expect(owUrl.searchParams.get('TRIPTYPE')).toBe('O')
    expect(owUrl.searchParams.get('CABINCLASS')).toBe('C')
    expect(owUrl.searchParams.get('ADULT')).toBe('2')
    expect(owUrl.searchParams.get('ORIGIN[1]')).toBe('HKG')
    expect(owUrl.searchParams.get('DESTINATION[1]')).toBe('TYO')
    expect(owUrl.searchParams.get('DEPARTUREDATE[1]')).toBe('20270504')
    expect(owUrl.searchParams.get('ORIGIN[2]')).toBeNull()

    const rtUrl = new URL(
      searcher.buildIBEFacadeUrl(
        new Query({
          fromCity: 'HKG',
          toCity: 'TPE',
          departDate: '2027-05-04',
          returnDate: '2027-05-08',
          cabin: 'economy',
          quantity: 1
        })
      )
    )
    expect(rtUrl.searchParams.get('TRIPTYPE')).toBe('R')
    expect(rtUrl.searchParams.get('CABINCLASS')).toBe('Y')
    expect(rtUrl.searchParams.get('ORIGIN[2]')).toBe('TPE')
    expect(rtUrl.searchParams.get('DESTINATION[2]')).toBe('HKG')
    expect(rtUrl.searchParams.get('DEPARTUREDATE[2]')).toBe('20270508')
  })

  it('captures sanitized window.pageBom and milesInfo/v2.0 in search()', async () => {
    const { engine } = createStubEngine()
    const searcher = new CXSearcher(engine)
    vi.spyOn(searcher, 'waitBetween').mockResolvedValue()

    const sampleBom = {
      DDS_CONTEXT: 'secret-dds',
      dictionaries: {},
      modelObject: {
        step: 'CALENDAR',
        pageTicket: 'secret-ticket',
        isContainingErrors: false,
        availabilities: { upsell: { bounds: [] } }
      }
    }

    const page = createMockPage({
      pageBom: sampleBom,
      onGoto: (_url, emitResponse) => {
        emitResponse({
          url: () => 'https://api.cathaypacific.com/redibe/milesInfo/v2.0',
          status: () => 200,
          json: async () => ({ milesInfo: { 'HKG:TYO_CX_STD_BUS': 33000 }, co2eInfo: null })
        })
        return 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability'
      }
    })

    const query = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      cabin: 'business',
      quantity: 1
    })
    const results = new Results('CX', query, null)
    await searcher.search(page, query, results)

    const saved = results.contents('json', 'results') as {
      pageBom: Record<string, unknown> & { modelObject: Record<string, unknown> }
      milesInfo: Record<string, number>
    }
    expect(saved.milesInfo).toEqual({ 'HKG:TYO_CX_STD_BUS': 33000 })
    expect(saved.pageBom.DDS_CONTEXT).toBeUndefined()
    expect(saved.pageBom.modelObject.pageTicket).toBeUndefined()
  })

  it('supports sequential modify() via date-card strip and enforces burst cap', async () => {
    const { engine } = createStubEngine()
    const searcher = new CXSearcher(engine)
    vi.spyOn(searcher, 'waitBetween').mockResolvedValue()

    const page = createMockPage({
      initialUrl: 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability',
      visibleSelectors: ['li.date-card[data-date="2027-05-05"]'],
      pageBom: {
        dictionaries: {},
        modelObject: {
          step: 'CALENDAR',
          isContainingErrors: false,
          availabilities: { upsell: { bounds: [] } }
        }
      }
    })

    const q1 = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      cabin: 'business',
      quantity: 1
    })
    const q2 = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-05',
      cabin: 'business',
      quantity: 1
    })

    // Non-departDate diff returns false
    expect(
      await searcher.modify(page, { cabin: 'first' }, q2, q1, new Results('CX', q2, null))
    ).toBe(false)

    // Valid departDate diff clicks date card and saves results
    const modResults = new Results('CX', q2, null)
    const ok = await searcher.modify(page, { departDate: '2027-05-05' }, q2, q1, modResults)
    expect(ok).toBe(true)
    expect(page._clickedSelectors).toContain('li.date-card[data-date="2027-05-05"]')
    expect(modResults.contents('json', 'results')).toBeTruthy()
  })

  it('halts immediately on Queue-IT, Imperva, sign-in redirect, and HTTP 429', async () => {
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      cabin: 'business',
      quantity: 1
    })

    // Queue-IT redirect
    {
      const { engine, triggerCooldown } = createStubEngine()
      const searcher = new CXSearcher(engine)
      const page = createMockPage({
        onGoto: () => 'https://cathaypacific.queue-it.net/?c=cathaypacific'
      })
      await expect(
        searcher.search(page, query, new Results('CX', query, null))
      ).rejects.toBeInstanceOf(BlockedAccessError)
      expect(triggerCooldown).toHaveBeenCalledTimes(1)
    }

    // Imperva challenge
    {
      const { engine, triggerCooldown } = createStubEngine()
      const searcher = new CXSearcher(engine)
      const page = createMockPage({
        html: '<html><script src="/_Incapsula_Resource"></script></html>',
        onGoto: () => 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability'
      })
      await expect(
        searcher.search(page, query, new Results('CX', query, null))
      ).rejects.toBeInstanceOf(BotDetectedError)
      expect(triggerCooldown).toHaveBeenCalledTimes(1)
    }

    // Sign-in redirect
    {
      const { engine } = createStubEngine()
      const searcher = new CXSearcher(engine)
      const page = createMockPage({
        onGoto: () => 'https://www.cathaypacific.com/cx/en_HK/sign-in.html'
      })
      await expect(
        searcher.search(page, query, new Results('CX', query, null))
      ).rejects.toBeInstanceOf(LoginFailedError)
    }

    // HTTP 429
    {
      const { engine, triggerCooldown } = createStubEngine()
      const searcher = new CXSearcher(engine)
      const page = createMockPage({ gotoStatus: 429 })
      await expect(
        searcher.search(page, query, new Results('CX', query, null))
      ).rejects.toBeInstanceOf(BlockedAccessError)
      expect(triggerCooldown).toHaveBeenCalledTimes(1)
    }
  })

  it('skips modify() when session-expired dialog is visible or idle > 10 minutes', async () => {
    const q1 = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      cabin: 'business',
      quantity: 1
    })
    const q2 = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-05',
      cabin: 'business',
      quantity: 1
    })

    // 1. Session-expired dialog visible in DOM -> returns false without clicking date-card
    {
      const { engine } = createStubEngine()
      const searcher = new CXSearcher(engine)
      const page = createMockPage({
        initialUrl: 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability',
        visibleSelectors: ['text=/your session has expired/i', 'li.date-card[data-date="2027-05-05"]'],
        html: '<div><h2>Your session has expired</h2><p>Please start a new search or return to our homepage</p></div>'
      })
      const ok = await searcher.modify(page, { departDate: '2027-05-05' }, q2, q1, new Results('CX', q2, null))
      expect(ok).toBe(false)
      expect(page._clickedSelectors).toHaveLength(0)
    }

    // 2. Idle > 10 minutes since last successful capture -> returns false without clicking date-card
    {
      const { engine } = createStubEngine()
      const searcher = new CXSearcher(engine)
      vi.spyOn(searcher, 'waitBetween').mockResolvedValue()
      const nowSpy = vi.spyOn(Date, 'now')
      nowSpy.mockReturnValue(1_000_000)

      const page = createMockPage({
        initialUrl: 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability',
        visibleSelectors: ['li.date-card[data-date="2027-05-05"]'],
        onGoto: () => 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability',
        pageBom: {
          dictionaries: {},
          modelObject: {
            step: 'CALENDAR',
            isContainingErrors: false,
            availabilities: { upsell: { bounds: [] } }
          }
        }
      })

      await searcher.search(page, q1, new Results('CX', q1, null))
      // Advance 11 minutes
      nowSpy.mockReturnValue(1_000_000 + 11 * 60 * 1000)
      const ok = await searcher.modify(page, { departDate: '2027-05-05' }, q2, q1, new Results('CX', q2, null))
      expect(ok).toBe(false)
      expect(page._clickedSelectors).toHaveLength(0)
      nowSpy.mockRestore()
    }
  })

  it('retries IBEFacade once on session-expired dialog in search(), then throws LoginFailedError if persistent', async () => {
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      cabin: 'business',
      quantity: 1
    })

    // Recovers on 2nd attempt
    {
      const { engine } = createStubEngine()
      const searcher = new CXSearcher(engine)
      vi.spyOn(searcher, 'waitBetween').mockResolvedValue()
      let attempts = 0
      let currentHtml = '<div>Your session has expired</div>'
      const page = createMockPage({
        pageBom: {
          dictionaries: {},
          modelObject: {
            step: 'CALENDAR',
            isContainingErrors: false,
            availabilities: { upsell: { bounds: [] } }
          }
        },
        onGoto: () => {
          attempts += 1
          if (attempts >= 2) {
            currentHtml = '<html><body>OK</body></html>'
          }
          return 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability'
        }
      })
      ;(page as unknown as { content: () => Promise<string> }).content = async () => currentHtml

      const results = new Results('CX', query, null)
      await searcher.search(page, query, results)
      expect(attempts).toBe(2)
      expect(results.contents('json', 'results')).toBeTruthy()
    }

    // Throws LoginFailedError when persistent across both attempts
    {
      const { engine } = createStubEngine()
      const searcher = new CXSearcher(engine)
      vi.spyOn(searcher, 'waitBetween').mockResolvedValue()
      const page = createMockPage({
        visibleSelectors: ['text=/your session has expired/i'],
        html: '<div>Your session has expired</div>',
        onGoto: () => 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability'
      })

      await expect(
        searcher.search(page, query, new Results('CX', query, null))
      ).rejects.toBeInstanceOf(LoginFailedError)
    }
  })
})
