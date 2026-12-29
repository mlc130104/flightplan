import { DateTime } from 'luxon'
import type { Page, Response } from 'playwright'

import type { Engine } from '../../core/Engine.js'
import type { Query } from '../../core/Query.js'
import type { Results } from '../../core/Results.js'
import {
  BlockedAccessError,
  BotDetectedError,
  BurstLimitError,
  LoginFailedError,
  Searcher,
  SearcherError
} from '../../core/Searcher.js'
import type { BurstQuotaStatus } from '../../types.js'

export const DEFAULT_AV_MAX_BURST_REQUESTS = 10
export const DEFAULT_AV_BURST_WINDOW_MS = 20 * 60 * 1000
const MAX_IDLE_MS = 10 * 60 * 1000

const AUTH_COOKIE_NAMES = new Set(['rfhtkn', 'idtknhint', 'userInfo', 'amid'])

/**
 * Strips session/anti-bot signature fields (`sch`, `idCotizacion`, `idCoti`, `ftNum`)
 * before persisting any LifeMiles JSON capture to disk.
 */
export function sanitizeAvPayload(input: unknown): unknown {
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeAvPayload(item))
  }
  if (!input || typeof input !== 'object') {
    return input
  }
  const src = input as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(src)) {
    if (
      key === 'sch' ||
      key === 'idCotizacion' ||
      key === 'idCoti' ||
      key === 'ftNum' ||
      key === 'otaRedirectUrl'
    ) {
      continue
    }
    out[key] = sanitizeAvPayload(value)
  }
  return out
}

function extractDepDateFromPostData(postData: string | null): string | null {
  if (!postData) return null
  try {
    const parsed = JSON.parse(postData) as { od?: { depDate?: string } }
    return typeof parsed.od?.depDate === 'string' ? parsed.od.depDate.trim() : null
  } catch {
    return null
  }
}

export class AVSearcher extends Searcher {
  private lastSuccessAt = 0
  private requestTimestamps: number[] = []
  private readonly maxBurstRequests: number
  private readonly burstWindowMs: number

  constructor(
    engine: Engine,
    maxBurstRequests = DEFAULT_AV_MAX_BURST_REQUESTS,
    burstWindowMs = DEFAULT_AV_BURST_WINDOW_MS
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
      resetAt
    }
  }

  private enforceBurstCap(now = Date.now()): void {
    this.pruneBurstWindow(now)
    if (this.requestTimestamps.length >= this.maxBurstRequests) {
      const resetAt = new Date(this.requestTimestamps[0] + this.burstWindowMs).toISOString()
      this.engine._triggerCooldown()
      throw new BurstLimitError('AV', this.maxBurstRequests, resetAt)
    }
  }

  async isLoggedIn(page: Page): Promise<boolean> {
    const url = page.url()
    if (url.includes('sso.lifemiles.com/auth/')) {
      return false
    }

    try {
      const cookies = await page.context().cookies()
      const hasAuthCookie = cookies.some(
        (c) =>
          AUTH_COOKIE_NAMES.has(c.name) &&
          typeof c.value === 'string' &&
          c.value.trim().length > 0
      )
      if (hasAuthCookie) {
        return true
      }
    } catch {
      // fall through to DOM checks
    }

    const loggedInMarkers = [
      'text=/[0-9,]+\\s*miles/i',
      'button:has-text("Log out")',
      'a:has-text("Log out")'
    ]
    for (const sel of loggedInMarkers) {
      const visible = await page
        .locator(sel)
        .first()
        .isVisible({ timeout: 400 })
        .catch(() => false)
      if (visible) return true
    }

    return false
  }

  async search(page: Page, query: Query, results: Results): Promise<void> {
    this.enforceBurstCap()

    if (!(await this.isLoggedIn(page))) {
      throw new LoginFailedError()
    }

    let blockedStatus: number | null = null
    let authError = false
    let matchedPayload: Record<string, unknown> | null = null
    let fallbackPayload: Record<string, unknown> | null = null
    let observedFindCalls = 0

    const onResponse = async (res: Response): Promise<void> => {
      const url = res.url()
      const status = res.status()
      if (url.includes('api.lifemiles.com/svc/air-redemption-')) {
        if (status === 401) {
          authError = true
          return
        }
        if (status === 403 || status === 429 || status === 503) {
          blockedStatus = status
          return
        }
      }
      if (url.includes('/svc/air-redemption-find-flight-private') && status === 200) {
        observedFindCalls += 1
        try {
          const reqDepDate = extractDepDateFromPostData(res.request().postData())
          const body = (await res.json()) as Record<string, unknown>
          const sanitized = sanitizeAvPayload(body) as Record<string, unknown>
          if (!fallbackPayload) {
            fallbackPayload = sanitized
          }
          if (reqDepDate === query.departDate || (!reqDepDate && !matchedPayload)) {
            matchedPayload = sanitized
          }
        } catch {
          // ignore JSON parse race
        }
      }
    }

    page.on('response', onResponse)
    try {
      this.requestTimestamps.push(Date.now())

      const currentUrl = page.url()
      if (currentUrl.includes('lifemiles.com/air-redemption')) {
        const editBtn = page.locator('button:has-text("Edit")').first()
        if (await editBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
          await editBtn.click({ timeout: 5_000 })
          await this.waitBetween(400, 700)
        } else {
          await page.goto(this.engine.config.searchURL, {
            waitUntil: 'domcontentloaded',
            timeout: 45_000
          })
        }
      } else if (!currentUrl.includes('lifemiles.com/fly/find')) {
        await page.goto(this.engine.config.searchURL, {
          waitUntil: 'domcontentloaded',
          timeout: 45_000
        })
      }

      await this.assertHealthyState(page, blockedStatus, authError)

      // 1. Select One-Way vs Round-Trip
      const tripLabel = query.oneWay ? 'One-Way' : 'Round-Trip'
      const tripBtn = page
        .locator(`button.waru-BookerContent_nonMobileTripTypeButton:has-text("${tripLabel}")`)
        .first()
      if (await tripBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await tripBtn.click({ timeout: 5_000 })
        await this.waitBetween(200, 400)
      }

      // 2. Fill Origin & Destination (exact airport code selection; never click non-clickable Metropolis header)
      await this.fillAirportPicker(page, '#ar_bkr_fromairport', query.fromCity)
      await this.fillAirportPicker(page, '#ar_bkr_toairport', query.toCity)

      // 3. Select Departure Date from calendar
      await this.selectCalendarDate(page, query.departDate)

      // 4. Configure Passenger count & Cabin (`Economy` vs `Business or First`)
      await this.configureTravelersAndCabin(page, query)

      // 5. Submit search via real arrow button (never click `View more dates`)
      const submitBtn = page.locator('button.waru-BookerContent_bookerActionButtonLarge').first()
      await submitBtn.click({ timeout: 5_000 })

      const deadline = Date.now() + 35_000
      while (Date.now() < deadline) {
        await this.assertHealthyState(page, blockedStatus, authError)
        if (matchedPayload) {
          break
        }
        await this.waitBetween(300, 500)
      }

      const finalPayload = matchedPayload ?? fallbackPayload
      if (!finalPayload) {
        throw new SearcherError(
          `Timed out waiting for LifeMiles find-flight-private JSON (${query.fromCity} -> ${query.toCity} on ${query.departDate})`
        )
      }

      // If LifeMiles SPA auto-fired a sold-out +-2d sweep, account for an extra burst slot so we stay gentle
      if (observedFindCalls >= 4) {
        this.requestTimestamps.push(Date.now())
      }

      await results.saveJSON('results', finalPayload)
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
      Date.now() - this.lastSuccessAt >= MAX_IDLE_MS ||
      !page.url().includes('lifemiles.com/air-redemption')
    ) {
      return false
    }

    const targetDt = DateTime.fromISO(query.departDate, { zone: 'utc' })
    if (!targetDt.isValid) return false

    const dayTwoDigit = targetDt.toFormat('dd')
    const weekdayUpper = targetDt.toFormat('ccc').toUpperCase()

    // Only click an ALREADY visible & enabled 5-day carousel cell — NEVER click `View more dates`!
    const carouselBtn = page
      .locator(
        `.waru-FlightCarousel_sevenDaysButtonWrapper button:not([disabled]):has-text("${weekdayUpper}")`
      )
      .filter({ hasText: new RegExp(`\\b${dayTwoDigit}\\b`) })
      .first()

    const visible = await carouselBtn.isVisible({ timeout: 500 }).catch(() => false)
    if (!visible) {
      return false
    }

    this.enforceBurstCap()
    let blockedStatus: number | null = null
    let authError = false
    let capturedPayload: Record<string, unknown> | null = null

    const onResponse = async (res: Response): Promise<void> => {
      const url = res.url()
      const status = res.status()
      if (url.includes('api.lifemiles.com/svc/air-redemption-')) {
        if (status === 401) {
          authError = true
          return
        }
        if (status === 403 || status === 429 || status === 503) {
          blockedStatus = status
          return
        }
      }
      if (url.includes('/svc/air-redemption-find-flight-private') && status === 200) {
        try {
          const reqDepDate = extractDepDateFromPostData(res.request().postData())
          if (!reqDepDate || reqDepDate === query.departDate) {
            capturedPayload = sanitizeAvPayload(await res.json()) as Record<string, unknown>
          }
        } catch {
          // ignore
        }
      }
    }

    page.on('response', onResponse)
    try {
      this.requestTimestamps.push(Date.now())
      await carouselBtn.click({ timeout: 5_000 })

      const deadline = Date.now() + 20_000
      while (Date.now() < deadline) {
        await this.assertHealthyState(page, blockedStatus, authError)
        if (capturedPayload) break
        await this.waitBetween(250, 400)
      }

      if (!capturedPayload) {
        // Date may already have been prefetched in SPA state without firing a new XHR; fall back cleanly to `search()`
        return false
      }

      await results.saveJSON('results', capturedPayload)
      this.lastSuccessAt = Date.now()
      return true
    } finally {
      page.off('response', onResponse)
    }
  }

  private async fillAirportPicker(page: Page, inputSelector: string, code: string): Promise<void> {
    const upper = code.trim().toUpperCase()
    const input = page.locator(inputSelector).first()
    await input.click({ timeout: 5_000 })
    await input.fill('')
    await input.type(upper, { delay: 75 })
    await this.waitBetween(350, 600)

    // Match an exact clickable airport button containing the 3-letter IATA code (never click static Metropolis headers)
    const optionBtn = page
      .locator(
        `button.waru-MetropolisAirportsDropdown_airportsDropdownButton, button[class*="AirportsDropdown"], button[class*="airport"]`
      )
      .filter({ hasText: new RegExp(`(?:\\(|\\b)${upper}(?:\\)|\\b)`) })
      .first()

    const found = await optionBtn.isVisible({ timeout: 2_500 }).catch(() => false)
    if (!found) {
      throw new SearcherError(
        `LifeMiles airport picker did not return a clickable airport option for "${upper}" (virtual metros must be expanded to individual airports)`
      )
    }

    await optionBtn.click({ timeout: 5_000 })
    await this.waitBetween(250, 450)
  }

  private async selectCalendarDate(page: Page, isoDate: string): Promise<void> {
    const target = DateTime.fromISO(isoDate, { zone: 'utc' })
    if (!target.isValid) {
      throw new SearcherError(`Invalid departDate for LifeMiles: ${isoDate}`)
    }

    const calendarWrapper = page.locator('.waru-CalendarAvContent_wrapper').first()
    if (!(await calendarWrapper.isVisible({ timeout: 800 }).catch(() => false))) {
      const dateTrigger = page
        .locator('.waru-BookerContent_bookerCalendar button.waru-BookerContent_selectingButton')
        .first()
      await dateTrigger.click({ timeout: 5_000 })
      await this.waitBetween(400, 700)
    }

    const monthShort = target.toFormat('MMM') // e.g. "Jan"
    const yearStr = target.toFormat('yyyy') // e.g. "2027"
    const dayStr = target.toFormat('d') // e.g. "20"

    for (let step = 0; step < 12; step++) {
      const targetMonth = page
        .locator('.waru-Month_wrapper')
        .filter({ hasText: monthShort })
        .filter({ hasText: yearStr })
        .first()

      if (await targetMonth.isVisible({ timeout: 500 }).catch(() => false)) {
        const dayCell = targetMonth
          .locator('.waru-Day_day:not(.waru-Day_notCurrentMonthDay):not(.waru-Day_pastDay)')
          .filter({ hasText: new RegExp(`^\\s*${dayStr}\\s*$`) })
          .first()
        await dayCell.click({ timeout: 5_000 })
        await this.waitBetween(250, 450)
        return
      }

      const nextMonthBtn = page.locator('.waru-Month_buttonRight').first()
      if (!(await nextMonthBtn.isVisible({ timeout: 500 }).catch(() => false))) {
        break
      }
      await nextMonthBtn.click({ timeout: 5_000 })
      await this.waitBetween(250, 450)
    }

    throw new SearcherError(`Could not select LifeMiles calendar date ${isoDate}`)
  }

  private async configureTravelersAndCabin(page: Page, query: Query): Promise<void> {
    const wantsPremiumCabin = query.cabin === 'business' || query.cabin === 'first'
    const wantsMultiplePax = query.quantity > 1
    if (!wantsPremiumCabin && !wantsMultiplePax) {
      return
    }

    const trigger = page
      .locator('button.waru-BookerContent_selectingButton')
      .filter({ hasText: /Passenger/i })
      .first()
    if (!(await trigger.isVisible({ timeout: 1_500 }).catch(() => false))) {
      return
    }

    await trigger.click({ timeout: 5_000 })
    await this.waitBetween(250, 450)

    if (wantsMultiplePax) {
      const plusBtn = page.locator('button[aria-label*="increase" i], button:has-text("+")').first()
      for (let i = 1; i < query.quantity; i++) {
        if (await plusBtn.isVisible({ timeout: 600 }).catch(() => false)) {
          await plusBtn.click({ timeout: 3_000 })
          await this.waitBetween(120, 220)
        }
      }
    }

    if (wantsPremiumCabin) {
      const bizBtn = page.locator('button:has-text("Business or First")').first()
      if (await bizBtn.isVisible({ timeout: 600 }).catch(() => false)) {
        await bizBtn.click({ timeout: 3_000 })
        await this.waitBetween(150, 250)
      }
    }

    const continueBtn = page.locator('button:has-text("Continue"), text="Continue"').first()
    if (await continueBtn.isVisible({ timeout: 600 }).catch(() => false)) {
      await continueBtn.click({ timeout: 3_000 })
      await this.waitBetween(200, 350)
    }
  }

  private async assertHealthyState(
    page: Page,
    blockedStatus: number | null,
    authError: boolean
  ): Promise<void> {
    if (authError || page.url().includes('sso.lifemiles.com/auth/')) {
      throw new LoginFailedError()
    }
    if (blockedStatus === 403 || blockedStatus === 429 || blockedStatus === 503) {
      this.engine._triggerCooldown()
      throw new BlockedAccessError()
    }

    const captchaSelectors = [
      'iframe[title*="reCAPTCHA" i]',
      'iframe[src*="captcha" i]',
      '#sec-overlay',
      '#akamai-challenge'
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

    const headings = await page
      .locator('title, h1, h2')
      .allTextContents()
      .catch(() => [] as string[])
    const joined = headings.join(' ')
    if (/access denied|verify you are human|bot protection/i.test(joined)) {
      this.engine._triggerCooldown()
      throw new BotDetectedError()
    }
  }
}
