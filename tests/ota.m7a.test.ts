import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import type { Page, Response } from 'playwright'
import { EventEmitter } from 'node:events'

import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { BurstLimitError, SearcherError } from '../src/core/Searcher.js'
import type { Engine } from '../src/core/Engine.js'
import { FlightplanDb } from '../src/db/repository.js'
import { cxConfig } from '../src/engines/cx/index.js'
import { CXSearcher } from '../src/engines/cx/searcher.js'
import { nhConfig } from '../src/engines/nh/index.js'
import { NHSearcher } from '../src/engines/nh/searcher.js'
import { createApp } from '../src/server/app.js'

describe('Milestone 7A — Metro Expansion, Airport/Ribbon APIs & Burst Hardening', () => {
  it('expands metro codes (TYO -> HND/NRT) in /api/search, /api/calendar, and /api/ribbon while keeping HND strict', async () => {
    const db = new FlightplanDb(':memory:')
    try {
      const reqId = db.insertRequest({
        engine: 'CX',
        partners: true,
        fromCity: 'HKG',
        toCity: 'TYO',
        departDate: '2027-05-04',
        cabin: 'business',
        quantity: 1,
        assets: '{}',
        status: 'success',
        capturedAt: new Date().toISOString()
      })

      db.insertAwardWithSegments(
        {
          requestId: reqId,
          engine: 'CX',
          partner: false,
          fromCity: 'HKG',
          toCity: 'NRT',
          date: '2027-05-04',
          cabin: 'business',
          longestCabin: 'business',
          mixed: false,
          duration: 260,
          stops: 0,
          quantity: 3,
          mileage: 33000,
          fees: '682 HKD',
          fares: 'CS+',
          itineraryKey: 'CX504-2027-05-04'
        },
        [
          {
            position: 0,
            airline: 'CX',
            flight: 'CX504',
            aircraft: 'B77W',
            fromCity: 'HKG',
            toCity: 'NRT',
            date: '2027-05-04',
            departure: '09:05',
            arrival: '14:25',
            cabin: 'business'
          }
        ],
        [
          {
            requestId: reqId,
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
            seatsKnown: 3,
            seatsExact: true,
            mileage: 33000,
            cashAmount: 682,
            cashCurrency: 'HKD',
            fees: '682 HKD',
            pricingBasis: 'per_passenger'
          }
        ]
      )

      const app = createApp(db)

      // 1. Metro query HKG -> TYO finds NRT flight & marks coverage 'available' (not checked-empty!)
      const searchRes = await request(app).get('/api/search').query({
        fromCity: 'HKG',
        toCity: 'TYO',
        startDate: '2027-05-01',
        endDate: '2027-05-10',
        date: '2027-05-04'
      })
      expect(searchRes.status).toBe(200)
      expect(searchRes.body.total).toBe(1)
      expect(searchRes.body.items[0].toCity).toBe('NRT')

      const calRes = await request(app).get('/api/calendar').query({
        fromCity: 'HKG',
        toCity: 'TYO',
        startDate: '2027-05-01',
        endDate: '2027-05-10'
      })
      expect(calRes.status).toBe(200)
      expect(calRes.body.totalMatchingAwards).toBe(1)
      expect(calRes.body.coverage['2027-05-04']?.[0]?.state).toBe('available')

      // 2. Specific physical airport query HKG -> HND stays strict (0 NRT flights, but knows TYO request checked it -> checked-empty)
      const hndSearch = await request(app).get('/api/search').query({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-05-01',
        endDate: '2027-05-10',
        date: '2027-05-04'
      })
      expect(hndSearch.status).toBe(200)
      expect(hndSearch.body.total).toBe(0)

      const hndCal = await request(app).get('/api/calendar').query({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-05-01',
        endDate: '2027-05-10'
      })
      expect(hndCal.body.coverage['2027-05-04']?.[0]?.state).toBe('checked-empty')

      // 3. 7-day ribbon endpoint returns 7 centered days with lowest miles & native fees
      const ribbonRes = await request(app).get('/api/ribbon').query({
        fromCity: 'HKG',
        toCity: 'TYO',
        date: '2027-05-04',
        cabin: 'business',
        quantity: 1
      })
      expect(ribbonRes.status).toBe(200)
      expect(ribbonRes.body.days).toHaveLength(7)
      const centerDay = ribbonRes.body.days.find((d: { date: string }) => d.date === '2027-05-04')
      expect(centerDay).toMatchObject({
        date: '2027-05-04',
        isSelected: true,
        lowestMileage: 33000,
        lowestFees: '682 HKD',
        awardCount: 1,
        state: 'available'
      })

      // 4. Airport & metro autocomplete ranks TYO metro at top for "tyo" and "tokyo"
      const metroSearch = await request(app).get('/api/airports').query({ q: 'tokyo', limit: 5 })
      expect(metroSearch.status).toBe(200)
      expect(metroSearch.body.items[0].code).toBe('TYO')
      expect(metroSearch.body.items[0].isMetro).toBe(true)
    } finally {
      db.close()
    }
  })

  it('enforces CX rolling total burst cap across both IBEFacade and upsell modify() calls and resets after window', async () => {
    const cooldownSpy = vi.fn()
    const stubEngine = {
      id: 'CX',
      config: cxConfig,
      page: null,
      _triggerCooldown: cooldownSpy
    } as unknown as Engine

    // Cap at 3 total requests per 20m window for fast deterministic testing
    const searcher = new CXSearcher(stubEngine, 3, 20 * 60 * 1000)
    vi.spyOn(searcher, 'waitBetween').mockResolvedValue()

    const nowSpy = vi.spyOn(Date, 'now')
    nowSpy.mockReturnValue(1_000_000)

    const emitter = new EventEmitter()
    let currentUrl = 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability'
    const page = {
      url: () => currentUrl,
      on: (ev: string, fn: (...args: unknown[]) => void) => emitter.on(ev, fn),
      off: (ev: string, fn: (...args: unknown[]) => void) => emitter.off(ev, fn),
      context: () => ({ cookies: async () => [] }),
      locator: (sel: string) => ({
        first: () => ({
          isVisible: async () => sel.startsWith('li.date-card'),
          click: async () => {
            emitter.emit('response', {
              url: () => 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/upsell',
              status: () => 200,
              json: async () => ({})
            } as unknown as Response)
          }
        })
      }),
      goto: async () => {
        currentUrl = 'https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability'
        return { url: () => currentUrl, status: () => 200 } as unknown as Response
      },
      waitForFunction: async () => true,
      evaluate: async () => ({
        dictionaries: {},
        modelObject: {
          step: 'CALENDAR',
          isContainingErrors: false,
          availabilities: { upsell: { bounds: [] } }
        }
      }),
      content: async () => '<html><body>OK</body></html>'
    } as unknown as Page

    const q1 = new Query({ fromCity: 'HKG', toCity: 'TYO', departDate: '2027-05-04', cabin: 'business', quantity: 1 })
    const q2 = new Query({ fromCity: 'HKG', toCity: 'TYO', departDate: '2027-05-05', cabin: 'business', quantity: 1 })
    const q3 = new Query({ fromCity: 'TYO', toCity: 'HKG', departDate: '2027-05-10', cabin: 'business', quantity: 1 })

    // 1. Request #1: IBEFacade search
    await searcher.search(page, q1, new Results('CX', q1, null))
    expect(searcher.getQuotaStatus(1_000_000).remaining).toBe(2)

    // 2. Request #2: in-tab upsell modify()
    expect(await searcher.modify(page, { departDate: '2027-05-05' }, q2, q1, new Results('CX', q2, null))).toBe(true)
    expect(searcher.getQuotaStatus(1_000_000).remaining).toBe(1)

    // 3. Request #3: route swap IBEFacade search (resets upsellCount to 0, but total burst reaches 3/3!)
    await searcher.search(page, q3, new Results('CX', q3, null))
    expect(searcher.getQuotaStatus(1_000_000)).toMatchObject({
      limit: 3,
      used: 3,
      remaining: 0,
      tabUpsellsUsed: 0
    })

    // 4. Request #4 (even via modify()!) throws BurstLimitError instead of exceeding ~20-25 burst ceiling
    await expect(
      searcher.modify(page, { departDate: '2027-05-05' }, q2, q1, new Results('CX', q2, null))
    ).rejects.toBeInstanceOf(BurstLimitError)
    expect(cooldownSpy).toHaveBeenCalled()

    // 5. After 21 minutes, rolling burst window recovers automatically
    nowSpy.mockReturnValue(1_000_000 + 21 * 60 * 1000)
    expect(searcher.getQuotaStatus(1_000_000 + 21 * 60 * 1000).remaining).toBe(3)
    await searcher.search(page, q1, new Results('CX', q1, null))
    nowSpy.mockRestore()
  })

  it('scopes NH calendar day selection to the target month and refuses typing into readonly inputs', async () => {
    const cooldownSpy = vi.fn()
    const stubEngine = {
      id: 'NH',
      config: nhConfig,
      page: null,
      _triggerCooldown: cooldownSpy
    } as unknown as Engine

    const searcher = new NHSearcher(stubEngine, 2, 20 * 60 * 1000)
    const clicked: string[] = []

    // Multi-month popup (`h4` count = 2): must click the May 2027 scoped day link, NOT unscoped `a:text-is("20")`
    const makePage = (monthVisible: boolean, readonlyInput: boolean) => {
      const counts: Record<string, number> = {
        'div.itinModeAvailabilityResult': 1,
        'select[name="boardingClass"]': 1,
        'select[name="adult:count"]': 1,
        h4: 2,
        'h4:has-text("May 2027")': monthVisible ? 1 : 0,
        'div:has(> h4:has-text("May 2027")) a:text-is("20")': monthVisible ? 1 : 0,
        'a:text-is("20"), button:text-is("20")': 1
      }
      const makeLoc = (sel: string) => ({
        first: () => makeLoc(sel),
        nth: () => makeLoc(sel),
        count: async () => counts[sel] ?? 0,
        waitFor: async () => {},
        click: async () => {
          clicked.push(sel)
        },
        fill: async () => {},
        type: async () => {},
        press: async () => {},
        uncheck: async () => {},
        isChecked: async () => false,
        getAttribute: async (attr: string) =>
          attr === 'readonly' && readonlyInput ? 'readonly' : null,
        selectOption: async () => {},
        innerText: async () => ''
      })
      return {
        url: () =>
          'https://aswbe-i.ana.co.jp/rei22e/international_asw/pages/award/search/roundtrip/award_search_roundtrip_input.xhtml',
        title: async () => 'Flight Search Results | ANA',
        content: async () => '<div class="itinModeAvailabilityResult"></div>',
        goto: async (url: string) => ({ status: () => 200, url: () => url }),
        waitForLoadState: async () => {},
        on: () => {},
        off: () => {},
        locator: (sel: string) => makeLoc(sel)
      } as unknown as Page
    }

    const q = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-20',
      cabin: 'business',
      quantity: 1
    })

    const validPage = makePage(true, true)
    await searcher.search(validPage, q, new Results('NH', q, { page: validPage }))
    expect(clicked).toContain('div:has(> h4:has-text("May 2027")) a:text-is("20")')
    expect(clicked).not.toContain('a:text-is("20"), button:text-is("20")')

    // Missing month on readonly date input throws SearcherError rather than typing into readonly field
    const missingMonthPage = makePage(false, true)
    await expect(
      searcher.search(missingMonthPage, q, new Results('NH', q, { page: missingMonthPage }))
    ).rejects.toThrow(SearcherError)
  })
})
