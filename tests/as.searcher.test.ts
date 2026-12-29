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
  BurstLimitError
} from '../src/core/Searcher.js'
import { asConfig } from '../src/engines/as/index.js'
import { ASSearcher, buildAlaskaAwardSearchUrl } from '../src/engines/as/searcher.js'
import { AccountSessionManager } from '../src/server/accounts.js'

interface AsMockPageOptions {
  initialUrl?: string
  visibleSelectors?: string[]
  html?: string
  bodyText?: string
  titleText?: string
  gotoStatus?: number
  onClickSelector?: (selector: string, emitResponse: (res: Partial<Response>) => void) => void
}

function createAsMockPage(opts: AsMockPageOptions = {}) {
  const emitter = new EventEmitter()
  let currentUrl = opts.initialUrl ?? 'about:blank'
  const visibleSet = new Set(opts.visibleSelectors ?? [])
  const clickedSelectors: string[] = []

  const emitResponse = (partial: Partial<Response>) => {
    const res = {
      url: () => partial.url?.() ?? currentUrl,
      status: () => partial.status?.() ?? 200,
      json: partial.json ?? (async () => ({})),
      text: partial.text ?? (async () => '')
    } as unknown as Response
    emitter.emit('response', res)
  }

  const page = {
    url: () => currentUrl,
    on: (event: string, fn: (...args: unknown[]) => void) => emitter.on(event, fn),
    off: (event: string, fn: (...args: unknown[]) => void) => emitter.off(event, fn),
    locator: (selector: string) => ({
      first: () => ({
        isVisible: async () => visibleSet.has(selector),
        click: async () => {
          clickedSelectors.push(selector)
          opts.onClickSelector?.(selector, emitResponse)
        }
      }),
      innerText: async () => opts.bodyText ?? '',
      allTextContents: async () => (opts.titleText ? [opts.titleText] : [])
    }),
    goto: async (url: string) => {
      currentUrl = url
      return {
        url: () => currentUrl,
        status: () => opts.gotoStatus ?? 200
      } as unknown as Response
    },
    content: async () => opts.html ?? '<html><body></body></html>',
    _clickedSelectors: clickedSelectors
  }

  return page as unknown as Page & { _clickedSelectors: string[] }
}

function makeFakeEngine(): Engine & { cooldownTriggered: number } {
  const fake = {
    config: asConfig,
    cooldownTriggered: 0,
    _triggerCooldown() {
      fake.cooldownTriggered += 1
    }
  }
  return fake as unknown as Engine & { cooldownTriggered: number }
}

describe('ASSearcher & AccountSessionManager Anonymous Readiness (Atmos Rewards 2026)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('starts AS in ready state in AccountSessionManager without requiring sign-in or an existing profile', () => {
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-as-acc-'))
    tempDirs.push(emptyRoot)

    const accounts = new AccountSessionManager({
      profileDirResolver: (id) => path.join(emptyRoot, id.toLowerCase()),
      notifier: { notify: vi.fn().mockResolvedValue(undefined) } as never
    })

    const asStatus = accounts.getStatus('AS')
    const cxStatus = accounts.getStatus('CX')
    const nhStatus = accounts.getStatus('NH')

    expect(asStatus.state).toBe('ready')
    expect(asStatus.quota.limit).toBe(18)
    expect(asStatus.quota.tabUpsellsLimit).toBe(14)
    expect(cxStatus.state).toBe('signed_out')
    expect(nhStatus.state).toBe('signed_out')
  })

  it('builds deterministic Alaska award GET URLs and extracts SSR results + modify() 7-day ribbon NDJSON', async () => {
    expect(
      buildAlaskaAwardSearchUrl({
        fromCity: 'hkg',
        toCity: 'tyo',
        departDate: '2027-05-04',
        oneWay: true,
        quantity: 2
      })
    ).toBe(
      'https://www.alaskaair.com/search/results?O=HKG&D=TYO&OD=2027-05-04&A=2&RT=false&ShoppingMethod=onlineaward&locale=en-us'
    )

    const ssrHtml = `<html><body><script>
      __sveltekit_hash1.resolve(1, () => [{
        departureStation: "HKG",
        arrivalStation: "HND",
        rows: [{
          id: 0,
          segments: [{
            displayCarrier: { carrierCode: "JL", flightNumber: 26 },
            departureStation: "HKG",
            arrivalStation: "HND",
            aircraftCode: "788",
            departureTime: "2027-05-04T15:15:00+08:00",
            arrivalTime: "2027-05-04T20:25:00+09:00"
          }],
          solutions: {
            REFUNDABLE_MAIN: {
              atmosPoints: 7500,
              grandTotal: 46.2,
              seatsRemaining: 4,
              cabins: ["COACH"],
              fareSegmentMapping: [{ bookingCode: "X", cabin: "COACH" }]
            }
          }
        }]
      }]);
    </script></body></html>`

    const ndjsonForMay6 = [
      JSON.stringify({
        type: 'data',
        nodes: [null, { type: 'data', data: [{ flightResults: 1 }, ['Promise', 1]] }]
      }),
      JSON.stringify({
        type: 'chunk',
        id: 1,
        data: [
          { departureStation: 1, arrivalStation: 2, rows: 3 },
          'HKG',
          'NRT',
          []
        ]
      })
    ].join('\n')

    const engine = makeFakeEngine()
    const searcher = new ASSearcher(engine, 3, 60_000)
    const page = createAsMockPage({
      html: ssrHtml,
      visibleSelectors: ['[data-date="2027-05-06"]'],
      onClickSelector: (_sel, emitResponse) => {
        emitResponse({
          url: () =>
            'https://www.alaskaair.com/search/results/__data.json?O=HKG&D=TYO&OD=2027-05-06&A=1&ShoppingMethod=onlineaward&RT=false&locale=en-us',
          status: () => 200,
          text: async () => ndjsonForMay6
        })
      }
    })

    // 1. Initial search()
    const q1 = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      quantity: 1,
      partners: true
    })
    const r1 = new Results('AS', q1, null)
    await searcher.search(page, q1, r1)
    expect(r1.ok).toBe(true)
    expect(r1.flights).toHaveLength(1)
    expect(r1.flights[0].segments[0].flight).toBe('JL26')
    expect(searcher.getQuotaStatus().used).toBe(1)
    expect(searcher.getQuotaStatus().tabUpsellsUsed).toBe(0)

    // 2. Sequential date-ribbon modify()
    const q2 = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-06',
      quantity: 1,
      partners: true
    })
    const r2 = new Results('AS', q2, null)
    const modified = await searcher.modify(page, { departDate: true }, q2, q1, r2)
    expect(modified).toBe(true)
    expect(r2.ok).toBe(true)
    expect(r2.flights).toHaveLength(0)
    expect(searcher.getQuotaStatus().used).toBe(2)
    expect(searcher.getQuotaStatus().tabUpsellsUsed).toBe(1)

    // 3. Date outside visible 7-day ribbon returns false for clean search() fallback
    const q3 = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-20',
      quantity: 1,
      partners: true
    })
    const r3 = new Results('AS', q3, null)
    const outOfStrip = await searcher.modify(page, { departDate: true }, q3, q2, r3)
    expect(outOfStrip).toBe(false)

    // 4. Hit burst limit after 3rd search
    await searcher.search(page, q3, r3)
    expect(searcher.getQuotaStatus().remaining).toBe(0)
    await expect(searcher.search(page, q3, new Results('AS', q3, null))).rejects.toBeInstanceOf(
      BurstLimitError
    )
    expect(engine.cooldownTriggered).toBe(1)
  })

  it('halts immediately on HUMAN Security challenge or HTTP 403 without attempting bypass', async () => {
    const engine = makeFakeEngine()
    const searcher = new ASSearcher(engine)
    const q = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      quantity: 1
    })

    const captchaPage = createAsMockPage({
      visibleSelectors: ['#px-captcha']
    })
    await expect(searcher.search(captchaPage, q, new Results('AS', q, null))).rejects.toBeInstanceOf(
      BotDetectedError
    )
    expect(engine.cooldownTriggered).toBe(1)

    const blockedPage = createAsMockPage({
      gotoStatus: 403
    })
    await expect(searcher.search(blockedPage, q, new Results('AS', q, null))).rejects.toBeInstanceOf(
      BlockedAccessError
    )
    expect(engine.cooldownTriggered).toBe(2)
  })
})
