import { describe, expect, it, vi } from 'vitest'
import type { Page } from 'playwright'

import { THROTTLING_PROFILES } from '../src/core/consts.js'
import type { Engine } from '../src/core/Engine.js'
import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { BotDetectedError, SearcherError } from '../src/core/Searcher.js'
import { nhConfig } from '../src/engines/nh/index.js'
import {
  CABIN_TO_BOARDING_CLASS,
  extractReiPrefix,
  NHSearcher
} from '../src/engines/nh/searcher.js'

function createStubEngine(): { engine: Engine; cooldownSpy: ReturnType<typeof vi.fn> } {
  const cooldownSpy = vi.fn()
  const engine = {
    id: 'NH',
    config: nhConfig,
    page: null,
    _triggerCooldown: cooldownSpy
  } as unknown as Engine
  return { engine, cooldownSpy }
}

interface MockPageState {
  url: string
  title: string
  bodyText: string
  html: string
  counts: Record<string, number>
  selectedRadio: number
  radioValues: string[]
  footerByRadio: Record<number, string>
  actions: string[]
}

function createMockPage(initial: Partial<MockPageState> = {}): {
  page: Page
  state: MockPageState
} {
  const state: MockPageState = {
    url: 'https://aswbe-i.ana.co.jp/rei21a/international_asw/pages/award/search/roundtrip/award_search_roundtrip_input.xhtml',
    title: 'Flight Search Results | ANA',
    bodyText: 'Required mileage 15,000 Miles | Taxes/Fees/Charges/Airline Charges JPY 38,730 | For 1 passenger(s)',
    html: '<div class="itinModeAvailabilityResult"></div>',
    counts: {
      'a.btnBase.btnLogout': 1,
      'div.itinModeAvailabilityResult': 1,
      'input[type="radio"][name="selectAward"]': 2,
      'select[name="boardingClass"]': 1,
      'select[name="adult:count"]': 1,
      'button:has-text("Depart Next day")': 1,
      'button:has-text("Depart Previous day")': 1
    },
    selectedRadio: 0,
    radioValues: ['1400', '1200'],
    footerByRadio: {
      0: 'Required mileage 15,000 Miles | Taxes/Fees/Charges/Airline Charges JPY 38,730 | For 1 passenger(s)',
      1: 'Required mileage 19,000 Miles | Taxes/Fees/Charges/Airline Charges JPY 40,360 | For 1 passenger(s)'
    },
    actions: [],
    ...initial
  }

  const makeLocator = (selector: string, nthIdx = 0) => {
    const loc = {
      first: () => makeLocator(selector, 0),
      nth: (i: number) => makeLocator(selector, i),
      count: async () => state.counts[selector] ?? 0,
      waitFor: async () => {
        if ((state.counts[selector] ?? 1) === 0 && selector.includes('#suggest_')) {
          throw new Error('not visible')
        }
      },
      click: async () => {
        state.actions.push(`click:${selector}:${nthIdx}`)
        if (selector === 'input[type="radio"][name="selectAward"]') {
          state.selectedRadio = nthIdx
          state.bodyText = state.footerByRadio[nthIdx] ?? state.bodyText
        }
      },
      fill: async (val: string) => {
        state.actions.push(`fill:${selector}:${val}`)
      },
      type: async (val: string) => {
        state.actions.push(`type:${selector}:${val}`)
      },
      press: async (key: string) => {
        state.actions.push(`press:${selector}:${key}`)
      },
      uncheck: async () => {
        state.actions.push(`uncheck:${selector}`)
      },
      isChecked: async () => {
        if (selector === 'input[type="radio"][name="selectAward"]') {
          return state.selectedRadio === nthIdx
        }
        return false
      },
      getAttribute: async (attr: string) => {
        if (selector === 'input[type="radio"][name="selectAward"]' && attr === 'value') {
          return state.radioValues[nthIdx] ?? null
        }
        return null
      },
      selectOption: async (val: string) => {
        state.actions.push(`select:${selector}:${val}`)
      },
      innerText: async () => state.bodyText
    }
    return loc
  }

  const page = {
    url: () => state.url,
    title: async () => state.title,
    content: async () => state.html,
    evaluate: async () => {
      throw new Error('NHSearcher must never call page.evaluate to mutate hidden fields')
    },
    goto: async (url: string) => {
      state.url = url
      state.actions.push(`goto:${url}`)
      return { status: () => 200, url: () => url }
    },
    waitForLoadState: async () => {},
    on: () => {},
    off: () => {},
    locator: (selector: string) => makeLocator(selector)
  } as unknown as Page

  return { page, state }
}

describe('NHSearcher (Milestone 5B)', () => {
  it('exposes nh@2.0 config with slow throttling, modifiable dates, and dynamic rei* prefix helper', () => {
    expect(nhConfig.parserVersion).toBe('nh@2.0')
    expect(nhConfig.throttling).toEqual(THROTTLING_PROFILES.slow)
    expect(nhConfig.modifiable).toEqual(['departDate', 'returnDate'])

    expect(
      extractReiPrefix(
        'https://aswbe-i.ana.co.jp/rei22e/international_asw/pages/award/search/roundtrip/award_search_roundtrip_input.xhtml'
      )
    ).toBe('rei22e')
    expect(extractReiPrefix('https://aswbe-i.ana.co.jp/rei21a/international_asw/pages/common/captcha.xhtml')).toBe('rei21a')
    expect(extractReiPrefix('https://www.ana.co.jp/en/us/')).toBeNull()

    expect(CABIN_TO_BOARDING_CLASS).toEqual({
      economy: 'CFF1',
      premium: 'CFF4',
      business: 'CFF2',
      first: 'CFF3'
    })
  })

  it('detects logged-in state via logout button or sessionKeeperContainer', async () => {
    const { engine } = createStubEngine()
    const searcher = new NHSearcher(engine)

    const loggedIn = createMockPage({ counts: { 'a.btnBase.btnLogout': 1 } })
    expect(await searcher.isLoggedIn(loggedIn.page)).toBe(true)

    const loggedOut = createMockPage({
      counts: {
        'a.btnBase.btnLogout': 0,
        'form[id^="sessionKeeperContainer"], #sessionKeeperContainer\\:cmnSessionKeepingButton': 0
      }
    })
    expect(await searcher.isLoggedIn(loggedOut.page)).toBe(false)
  })

  it('runs human-like search without page.evaluate and captures client-side awardPricing sidecar', async () => {
    const { engine } = createStubEngine()
    const searcher = new NHSearcher(engine)
    const { page, state } = createMockPage()

    const query = new Query({
      fromCity: 'TYO',
      toCity: 'SIN',
      departDate: '2027-01-20',
      cabin: 'business',
      quantity: 1
    })
    const results = new Results('NH', query, { page })

    await searcher.search(page, query, results)

    expect(state.actions.some((a) => a.startsWith('type:#departureAirportCode\\:field_pctext:TYO'))).toBe(true)
    expect(state.actions.some((a) => a.startsWith('type:#arrivalAirportCode\\:field_pctext:SIN'))).toBe(true)
    expect(state.actions).toContain('select:select[name="boardingClass"]:CFF2')

    const pricing = results.contents('json', 'awardPricing') as Record<string, unknown>
    expect(pricing).toEqual({
      '01': { mileageCost: 15000, fees: '38730 JPY', pricingBasis: 'per_passenger' },
      '02': { mileageCost: 19000, fees: '40360 JPY', pricingBasis: 'per_passenger' }
    })
    expect(results.contents('html', 'results')).toBe(state.html)
  })

  it('supports +-1 day modify() via arrow buttons and falls back for >1 day shifts', async () => {
    const { engine } = createStubEngine()
    const searcher = new NHSearcher(engine)
    const { page, state } = createMockPage()

    const lastQuery = new Query({
      fromCity: 'TYO',
      toCity: 'SIN',
      departDate: '2027-01-20',
      cabin: 'economy',
      quantity: 1
    })
    const nextQuery = new Query({
      fromCity: 'TYO',
      toCity: 'SIN',
      departDate: '2027-01-21',
      cabin: 'economy',
      quantity: 1
    })
    const prevQuery = new Query({
      fromCity: 'TYO',
      toCity: 'SIN',
      departDate: '2027-01-19',
      cabin: 'economy',
      quantity: 1
    })
    const farQuery = new Query({
      fromCity: 'TYO',
      toCity: 'SIN',
      departDate: '2027-01-25',
      cabin: 'economy',
      quantity: 1
    })

    const nextResults = new Results('NH', nextQuery, { page })
    expect(await searcher.modify(page, { departDate: '2027-01-21' }, nextQuery, lastQuery, nextResults)).toBe(true)
    expect(state.actions).toContain('click:button:has-text("Depart Next day"):0')

    const prevResults = new Results('NH', prevQuery, { page })
    expect(await searcher.modify(page, { departDate: '2027-01-19' }, prevQuery, lastQuery, prevResults)).toBe(true)
    expect(state.actions).toContain('click:button:has-text("Depart Previous day"):0')

    const farResults = new Results('NH', farQuery, { page })
    expect(await searcher.modify(page, { departDate: '2027-01-25' }, farQuery, lastQuery, farResults)).toBe(false)
  })

  it('detects reCAPTCHA via DOM only and allows post-CAPTCHA captcha.xhtml when results exist', async () => {
    const { engine, cooldownSpy } = createStubEngine()

    // 1. Blocked reCAPTCHA page (no results) -> BotDetectedError + cooldown
    const blockedSearcher = new NHSearcher(engine)
    const blocked = createMockPage({
      url: 'https://aswbe-i.ana.co.jp/rei21a/international_asw/pages/common/captcha.xhtml',
      title: 'Image authentication | ANA',
      counts: {
        'div.itinModeAvailabilityResult': 0,
        'input[name="selectAward"]': 0,
        'iframe[title*="reCAPTCHA" i], .g-recaptcha': 1,
        'select[name="boardingClass"]': 1
      }
    })
    const q = new Query({ fromCity: 'TYO', toCity: 'SFO', departDate: '2027-01-20', cabin: 'economy', quantity: 1 })
    // Force URL to input first, then switch to captcha on Search click
    blocked.state.url = 'https://aswbe-i.ana.co.jp/rei21a/international_asw/pages/award/search/roundtrip/award_search_roundtrip_input.xhtml'
    await expect(blockedSearcher.search(blocked.page, q, new Results('NH', q, { page: blocked.page }))).rejects.toThrow(
      BotDetectedError
    )
    expect(cooldownSpy).toHaveBeenCalledTimes(1)

    // 2. Post-CAPTCHA JSF forward (URL is captcha.xhtml, but div.itinModeAvailabilityResult is present!) -> succeeds
    const validSearcher = new NHSearcher(engine)
    const forwarded = createMockPage({
      url: 'https://aswbe-i.ana.co.jp/rei21a/international_asw/pages/common/captcha.xhtml',
      title: 'Flight Search Results | ANA'
    })
    // Ensure ensureOnSearchInput navigates cleanly, then we test modify on captcha.xhtml URL
    const q2 = new Query({ fromCity: 'TYO', toCity: 'SFO', departDate: '2027-01-21', cabin: 'economy', quantity: 1 })
    const ok = await validSearcher.modify(
      forwarded.page,
      { departDate: '2027-01-21' },
      q2,
      q,
      new Results('NH', q2, { page: forwarded.page })
    )
    expect(ok).toBe(true)
  })

  it('enforces per-run search cap to prevent reCAPTCHA triggers', async () => {
    const { engine, cooldownSpy } = createStubEngine()
    const searcher = new NHSearcher(engine, 1)
    const { page } = createMockPage()
    const q = new Query({ fromCity: 'TYO', toCity: 'SIN', departDate: '2027-01-20', cabin: 'economy', quantity: 1 })

    await searcher.search(page, q, new Results('NH', q, { page }))
    await expect(searcher.search(page, q, new Results('NH', q, { page }))).rejects.toThrow(SearcherError)
    expect(cooldownSpy).toHaveBeenCalled()
  })
})
