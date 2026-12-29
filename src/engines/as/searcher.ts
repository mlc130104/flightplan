import { DateTime } from 'luxon'
import type { Page, Response } from 'playwright'

import type { Engine } from '../../core/Engine.js'
import type { Query } from '../../core/Query.js'
import type { Results } from '../../core/Results.js'
import {
  BlockedAccessError,
  BotDetectedError,
  BurstLimitError,
  Searcher,
  SearcherError
} from '../../core/Searcher.js'
import type { BurstQuotaStatus } from '../../types.js'
import { decodeSvelteKitDataNdjson, extractSsrFlightResultsFromHtml } from './devalue.js'

export const MAX_AS_RIBBON_STEPS = 14
export const DEFAULT_AS_MAX_BURST_REQUESTS = 18
export const DEFAULT_AS_BURST_WINDOW_MS = 20 * 60 * 1000
const MAX_IDLE_MS = 10 * 60 * 1000

const NO_FLIGHTS_PATTERNS = [
  /no flights available/i,
  /no flights found/i,
  /couldn['’]t find any flights/i,
  /no award flights/i,
  /try different dates/i
]

export function buildAlaskaAwardSearchUrl(params: {
  fromCity: string
  toCity: string
  departDate: string
  returnDate?: string | null
  oneWay?: boolean
  quantity: number
}): string {
  const isRoundtrip = params.oneWay === false && Boolean(params.returnDate)
  const searchParams = new URLSearchParams({
    O: params.fromCity.trim().toUpperCase(),
    D: params.toCity.trim().toUpperCase(),
    OD: params.departDate.trim(),
    A: String(Math.max(1, params.quantity)),
    RT: isRoundtrip ? 'true' : 'false',
    ShoppingMethod: 'onlineaward',
    locale: 'en-us'
  })
  if (isRoundtrip && params.returnDate) {
    searchParams.set('DD', params.returnDate.trim())
  }
  return `https://www.alaskaair.com/search/results?${searchParams.toString()}`
}

export class ASSearcher extends Searcher {
  private ribbonSteps = 0
  private lastSuccessAt = 0
  private requestTimestamps: number[] = []
  private readonly maxBurstRequests: number
  private readonly burstWindowMs: number

  constructor(
    engine: Engine,
    maxBurstRequests = DEFAULT_AS_MAX_BURST_REQUESTS,
    burstWindowMs = DEFAULT_AS_BURST_WINDOW_MS
  ) {
    super(engine)
    this.maxBurstRequests = maxBurstRequests
    this.burstWindowMs = burstWindowMs
  }

  private pruneBurstWindow(now = Date.now()): void {
    this.requestTimestamps = this.requestTimestamps.filter((ts) => now - ts < this.burstWindowMs)
  }

  override getQuotaStatus(now = Date.now()): BurstQuotaStatus {
    this.pruneBurstWindow(now)
    const used = this.requestTimestamps.length
    const remaining = Math.max(0, this.maxBurstRequests - used)
    const resetAt =
      used > 0 ? new Date(this.requestTimestamps[0] + this.burstWindowMs).toISOString() : null
    return {
      limit: this.maxBurstRequests,
      used,
      remaining,
      windowMs: this.burstWindowMs,
      resetAt,
      tabUpsellsUsed: this.ribbonSteps,
      tabUpsellsLimit: MAX_AS_RIBBON_STEPS
    }
  }

  private enforceBurstCap(now = Date.now()): void {
    this.pruneBurstWindow(now)
    if (this.requestTimestamps.length >= this.maxBurstRequests) {
      const resetAt = new Date(this.requestTimestamps[0] + this.burstWindowMs).toISOString()
      this.engine._triggerCooldown()
      throw new BurstLimitError('AS', this.maxBurstRequests, resetAt)
    }
  }

  async isLoggedIn(_page: Page): Promise<boolean> {
    // Alaska Atmos Rewards supports full anonymous domestic & partner award search (`loginRequired: false`).
    return true
  }

  async search(page: Page, query: Query, results: Results): Promise<void> {
    this.enforceBurstCap()

    const targetUrl = buildAlaskaAwardSearchUrl({
      fromCity: query.fromCity,
      toCity: query.toCity,
      departDate: query.departDate,
      returnDate: query.returnDate,
      oneWay: query.oneWay,
      quantity: query.quantity
    })

    let blockedStatus: number | null = null
    let capturedNdjson: string | null = null
    let capturedShoulderDates: unknown = undefined

    const onResponse = async (res: Response): Promise<void> => {
      const url = res.url()
      const status = res.status()
      if (
        url.includes('alaskaair.com/search') &&
        (status === 403 || status === 429 || status === 503)
      ) {
        blockedStatus = status
      }
      if (url.includes('/search/results/__data.json') && status === 200) {
        try {
          capturedNdjson = await res.text()
        } catch {
          // ignore body read race
        }
      }
      if (url.includes('/search/api/shoulderDates') && status === 200) {
        try {
          capturedShoulderDates = await res.json()
        } catch {
          // ignore optional calendar payload error
        }
      }
    }

    page.on('response', onResponse)
    try {
      this.requestTimestamps.push(Date.now())
      const navResponse = await page.goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 45_000
      })
      if (navResponse && (navResponse.status() === 403 || navResponse.status() === 429)) {
        blockedStatus = navResponse.status()
      }

      await this.assertHealthyState(page, blockedStatus)
      const envelope = await this.waitForFlightResultsPayload(
        page,
        query,
        () => blockedStatus,
        () => capturedNdjson
      )

      if (capturedShoulderDates !== undefined) {
        envelope.shoulderDates = capturedShoulderDates
      }

      await results.saveJSON('results', envelope)
      this.ribbonSteps = 0
      this.lastSuccessAt = Date.now()
    } finally {
      page.off('response', onResponse)
    }
  }

  override async modify(
    page: Page,
    diff: Record<string, boolean>,
    query: Query,
    _lastQuery: Query,
    results: Results
  ): Promise<boolean> {
    const changedKeys = Object.keys(diff).filter((k) => diff[k])
    if (
      !query.oneWay ||
      changedKeys.length !== 1 ||
      changedKeys[0] !== 'departDate' ||
      this.ribbonSteps >= MAX_AS_RIBBON_STEPS ||
      Date.now() - this.lastSuccessAt >= MAX_IDLE_MS ||
      !page.url().includes('alaskaair.com/search/results')
    ) {
      return false
    }

    this.enforceBurstCap()
    await this.assertHealthyState(page, null)

    const ribbonButton = await this.findRibbonDateButton(page, query.departDate)
    if (!ribbonButton) {
      // Target date is outside the visible 7-day strip; fall back cleanly to `search()` direct GET
      return false
    }

    let blockedStatus: number | null = null
    let capturedNdjson: string | null = null

    const onResponse = async (res: Response): Promise<void> => {
      const url = res.url()
      const status = res.status()
      if (
        url.includes('alaskaair.com/search') &&
        (status === 403 || status === 429 || status === 503)
      ) {
        blockedStatus = status
      }
      if (
        url.includes('/search/results/__data.json') &&
        url.includes(`OD=${query.departDate}`) &&
        status === 200
      ) {
        try {
          capturedNdjson = await res.text()
        } catch {
          // ignore
        }
      }
    }

    page.on('response', onResponse)
    try {
      this.requestTimestamps.push(Date.now())
      await ribbonButton.click({ timeout: 5_000 })

      const deadline = Date.now() + 25_000
      while (Date.now() < deadline) {
        await this.assertHealthyState(page, blockedStatus)
        if (capturedNdjson) {
          break
        }
        await this.waitBetween(250, 400)
      }

      if (!capturedNdjson) {
        return false
      }

      const payloads = decodeSvelteKitDataNdjson(capturedNdjson)
      const rows = payloads.flatMap((p) => (Array.isArray(p.rows) ? p.rows : []))
      const first = payloads[0] ?? {}

      await results.saveJSON('results', {
        departureStation: first.departureStation ?? query.fromCity,
        arrivalStation: first.arrivalStation ?? query.toCity,
        rows,
        ...(rows.length === 0 ? { noFlights: true } : {})
      })

      this.ribbonSteps += 1
      this.lastSuccessAt = Date.now()
      return true
    } finally {
      page.off('response', onResponse)
    }
  }

  private async findRibbonDateButton(page: Page, isoDate: string) {
    const dt = DateTime.fromISO(isoDate, { zone: 'utc' })
    if (!dt.isValid) return null

    const monthShort = dt.toFormat('MMM') // e.g. "May"
    const dayNum = dt.toFormat('d') // e.g. "6"
    const weekdayShort = dt.toFormat('ccc') // e.g. "Thu"

    const selectors = [
      `[data-date="${isoDate}"]`,
      `a[href*="OD=${isoDate}"]`,
      `button[aria-label*="${monthShort} ${dayNum}"]`,
      `button:has-text("${weekdayShort}, ${monthShort} ${dayNum}")`,
      `button:has-text("${monthShort} ${dayNum}")`
    ]

    for (const sel of selectors) {
      try {
        const loc = page.locator(sel).first()
        if (await loc.isVisible({ timeout: 400 })) {
          return loc
        }
      } catch {
        // try next selector
      }
    }
    return null
  }

  private async waitForFlightResultsPayload(
    page: Page,
    query: Query,
    getBlockedStatus: () => number | null,
    getCapturedNdjson: () => string | null
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + 28_000

    while (Date.now() < deadline) {
      await this.assertHealthyState(page, getBlockedStatus())

      const ndjson = getCapturedNdjson()
      if (ndjson) {
        const payloads = decodeSvelteKitDataNdjson(ndjson)
        if (payloads.length > 0) {
          const rows = payloads.flatMap((p) => (Array.isArray(p.rows) ? p.rows : []))
          return {
            departureStation: payloads[0]?.departureStation ?? query.fromCity,
            arrivalStation: payloads[0]?.arrivalStation ?? query.toCity,
            rows,
            ...(rows.length === 0 ? { noFlights: true } : {})
          }
        }
      }

      const html = await page.content()
      const ssrPayloads = extractSsrFlightResultsFromHtml(html)
      if (ssrPayloads.length > 0) {
        const rows = ssrPayloads.flatMap((p) => (Array.isArray(p.rows) ? p.rows : []))
        return {
          departureStation: ssrPayloads[0]?.departureStation ?? query.fromCity,
          arrivalStation: ssrPayloads[0]?.arrivalStation ?? query.toCity,
          rows,
          ...(rows.length === 0 ? { noFlights: true } : {})
        }
      }

      const bodyText = await page
        .locator('body')
        .innerText({ timeout: 1_000 })
        .catch(() => '')
      if (NO_FLIGHTS_PATTERNS.some((re) => re.test(bodyText))) {
        return {
          noFlights: true,
          departureStation: query.fromCity,
          arrivalStation: query.toCity,
          rows: []
        }
      }

      await this.waitBetween(400, 650)
    }

    throw new SearcherError(
      `Timed out waiting for Alaska Atmos Rewards flight results (${query.fromCity} -> ${query.toCity} on ${query.departDate})`
    )
  }

  private async assertHealthyState(page: Page, blockedStatus: number | null): Promise<void> {
    if (blockedStatus === 403 || blockedStatus === 429 || blockedStatus === 503) {
      this.engine._triggerCooldown()
      throw new BlockedAccessError()
    }

    const captchaSelectors = [
      '#px-captcha',
      'px-captcha',
      'iframe[src*="captcha"]',
      'iframe[title*="human" i]'
    ]
    for (const sel of captchaSelectors) {
      const visible = await page
        .locator(sel)
        .first()
        .isVisible({ timeout: 200 })
        .catch(() => false)
      if (visible) {
        this.engine._triggerCooldown()
        throw new BotDetectedError()
      }
    }

    const titleAndHeadings = await page
      .locator('title, h1, h2')
      .allTextContents()
      .catch(() => [] as string[])
    const joined = titleAndHeadings.join(' ')
    if (/access to this page has been denied|pardon our interruption|verify you are human/i.test(joined)) {
      this.engine._triggerCooldown()
      throw new BotDetectedError()
    }
    if (/access denied|web page blocked|service unavailable/i.test(joined)) {
      this.engine._triggerCooldown()
      throw new BlockedAccessError()
    }
  }
}
