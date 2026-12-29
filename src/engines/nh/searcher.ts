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
import { daysBetween } from '../../core/utils.js'
import type { BurstQuotaStatus, Cabin, PricingBasis } from '../../types.js'

const RE_REI_PREFIX = /\/(rei[0-9a-z]+)\//i
const RE_MILEAGE = /Required mileage\s+([\d,]+)\s+Miles/i
const RE_FEES = /Taxes\/Fees\/Charges\/Airline Charges\s+([A-Z]{3})\s+([\d,]+(?:\.\d+)?)/i
const RE_PAX_COUNT = /For\s+(\d+)\s+passenger/i

export const CABIN_TO_BOARDING_CLASS: Record<Cabin, string> = {
  economy: 'CFF1',
  premium: 'CFF4',
  business: 'CFF2',
  first: 'CFF3'
}

const AWARD_RADIO_TO_FAMILY: Record<string, string> = {
  '1400': '01',
  '1200': '02'
}

export interface NhAwardPricingEntry {
  mileageCost: number | null
  fees: string | null
  pricingBasis: PricingBasis | null
}

export function extractReiPrefix(url: string): string | null {
  const m = RE_REI_PREFIX.exec(url)
  return m ? m[1] : null
}

export function buildNhSearchInputUrl(prefix: string): string {
  return `https://aswbe-i.ana.co.jp/${prefix}/international_asw/pages/award/search/roundtrip/award_search_roundtrip_input.xhtml`
}

export function parseNhFooterText(text: string): NhAwardPricingEntry {
  const normalized = text.replace(/\s+/g, ' ')
  const milesMatch = RE_MILEAGE.exec(normalized)
  const feesMatch = RE_FEES.exec(normalized)
  const paxMatch = RE_PAX_COUNT.exec(normalized)
  const paxCount = paxMatch ? Math.max(1, Number.parseInt(paxMatch[1], 10)) : 1

  const rawMiles = milesMatch ? Number.parseInt(milesMatch[1].replace(/,/g, ''), 10) : null
  const mileageCost =
    rawMiles !== null && Number.isFinite(rawMiles) ? Math.round(rawMiles / paxCount) : null

  let fees: string | null = null
  if (feesMatch) {
    const currency = feesMatch[1].toUpperCase()
    const rawAmount = Number.parseFloat(feesMatch[2].replace(/,/g, ''))
    if (Number.isFinite(rawAmount)) {
      const perPax = rawAmount / paxCount
      const formatted = Number.isInteger(perPax) ? String(perPax) : perPax.toFixed(2)
      fees = `${formatted} ${currency}`
    }
  }

  const pricingBasis: PricingBasis | null =
    mileageCost !== null || fees !== null ? 'per_passenger' : null

  return { mileageCost, fees, pricingBasis }
}

export const DEFAULT_NH_MAX_BURST_SEARCHES = 5
export const DEFAULT_NH_BURST_WINDOW_MS = 20 * 60 * 1000

export class NHSearcher extends Searcher {
  private requestTimestamps: number[] = []
  private readonly maxSearchesPerRun: number
  private readonly burstWindowMs: number

  constructor(
    engine: Engine,
    maxSearchesPerRun = DEFAULT_NH_MAX_BURST_SEARCHES,
    burstWindowMs = DEFAULT_NH_BURST_WINDOW_MS
  ) {
    super(engine)
    this.maxSearchesPerRun = maxSearchesPerRun
    this.burstWindowMs = burstWindowMs
  }

  private pruneBurstWindow(now = Date.now()): void {
    this.requestTimestamps = this.requestTimestamps.filter((ts) => now - ts < this.burstWindowMs)
  }

  override getQuotaStatus(now = Date.now()): BurstQuotaStatus {
    this.pruneBurstWindow(now)
    const used = this.requestTimestamps.length
    const remaining = Math.max(0, this.maxSearchesPerRun - used)
    const resetAt =
      used > 0 ? new Date(this.requestTimestamps[0] + this.burstWindowMs).toISOString() : null
    return {
      limit: this.maxSearchesPerRun,
      used,
      remaining,
      windowMs: this.burstWindowMs,
      resetAt
    }
  }

  async isLoggedIn(page: Page): Promise<boolean> {
    try {
      const logoutCount = await page.locator('a.btnBase.btnLogout').count()
      if (logoutCount > 0) return true
      const keeperCount = await page
        .locator('form[id^="sessionKeeperContainer"], #sessionKeeperContainer\\:cmnSessionKeepingButton')
        .count()
      return keeperCount > 0
    } catch {
      return false
    }
  }

  async search(page: Page, query: Query, results: Results): Promise<void> {
    this.enforceSearchCap()

    const onResponse = (res: Response) => {
      const status = res.status()
      if (status === 403 || status === 429 || status === 503) {
        this.engine._triggerCooldown()
      }
    }
    page.on('response', onResponse)

    try {
      await this.ensureOnSearchInput(page)
      await this.assertSafePageState(page)

      // Toggle trip type tab in-place on award_search_roundtrip_input.xhtml
      const tabLabel = query.oneWay ? 'One way' : 'Round trip'
      await this.clickIfVisible(`[role="tab"]:has-text("${tabLabel}"), a:has-text("${tabLabel}")`, 2000)

      // Human-like UI input for airports (never mutate hidden :field inputs via evaluate)
      await this.fillAirportField(page, '#departureAirportCode\\:field_pctext', query.fromCity)
      await this.fillAirportField(page, '#arrivalAirportCode\\:field_pctext', query.toCity)

      // Human-like date selection
      await this.selectCalendarDate(page, '#awardDepartureDate\\:field_pctext', query.departDate)
      if (!query.oneWay && query.returnDate) {
        await this.selectCalendarDate(page, '#awardReturnDate\\:field_pctext', query.returnDate)
      }

      // Ensure +/- 3 days comparison is unchecked for exact-date search
      const compareCheckbox = page.locator('input[name="comparisonSearchType"]').first()
      if ((await compareCheckbox.count()) > 0 && (await compareCheckbox.isChecked().catch(() => false))) {
        await compareCheckbox.uncheck()
      }

      // Select cabin & passenger count
      const boardingClass = CABIN_TO_BOARDING_CLASS[query.cabin ?? 'economy']
      await page.locator('select[name="boardingClass"]').first().selectOption(boardingClass)
      const paxSelect = page.locator('select[name="adult:count"]').first()
      if ((await paxSelect.count()) > 0) {
        await paxSelect.selectOption(String(query.quantity))
      }

      this.requestTimestamps.push(Date.now())
      const searchBtn = page
        .locator('button:has-text("Search"), input[type="submit"][value*="Search" i]')
        .first()
      await Promise.all([
        page.waitForLoadState('domcontentloaded').catch(() => {}),
        searchBtn.click()
      ])

      await this.assertSafePageState(page)
      await this.captureAwardPricing(page, results)
      await results.saveHTML('results')
    } finally {
      page.off('response', onResponse)
    }
  }

  async modify(
    page: Page,
    diff: Record<string, unknown>,
    query: Query,
    lastQuery: Query,
    results: Results
  ): Promise<boolean> {
    const keys = Object.keys(diff)
    if (keys.length !== 1 || keys[0] !== 'departDate') {
      return false
    }

    const deltaDays = daysBetween(lastQuery.departDate, query.departDate)
    if (deltaDays !== 1 && deltaDays !== -1) {
      return false
    }

    const hasResults =
      (await page.locator('div.itinModeAvailabilityResult').count()) > 0 ||
      (await page.locator('#selectAward01').count()) > 0
    if (!hasResults) {
      return false
    }

    const btnText = deltaDays === 1 ? 'Depart Next day' : 'Depart Previous day'
    const arrowBtn = page.locator(`button:has-text("${btnText}")`).first()
    if ((await arrowBtn.count()) === 0) {
      return false
    }

    this.enforceSearchCap()
    const targetEm = DateTime.fromISO(query.departDate, { zone: 'utc' }).toFormat('MMM d')
    this.requestTimestamps.push(Date.now())

    await arrowBtn.click()
    await page
      .locator(`.itineraryDate em:has-text("${targetEm}")`)
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })
      .catch(() => {})

    await this.assertSafePageState(page)
    await this.captureAwardPricing(page, results)
    await results.saveHTML('results')
    return true
  }

  private enforceSearchCap(now = Date.now()): void {
    this.pruneBurstWindow(now)
    if (this.requestTimestamps.length >= this.maxSearchesPerRun) {
      const resetAt = new Date(this.requestTimestamps[0] + this.burstWindowMs).toISOString()
      this.engine._triggerCooldown()
      throw new BurstLimitError('NH', this.maxSearchesPerRun, resetAt)
    }
  }

  private async ensureOnSearchInput(page: Page): Promise<void> {
    const currentUrl = page.url()
    if (currentUrl.includes('award_search_roundtrip_input.xhtml')) {
      return
    }

    const prefix = extractReiPrefix(currentUrl)
    if (prefix) {
      await this.goto(buildNhSearchInputUrl(prefix))
      return
    }

    // Expand "Use Miles" / "ANA Mileage Club" menu if Award Reservation link is tucked inside navigation
    await this.clickIfVisible(
      'button:has-text("Use Miles"), button:has-text("ANA Mileage Club"), a:has-text("Use Miles")',
      600
    )

    const awardCandidates = [
      'a:has-text("Award Reservation")',
      'a:has-text("International Award")',
      'a[href*="award_search_roundtrip_input"]',
      'a[href*="international_asw/pages/award"]'
    ]

    for (const selector of awardCandidates) {
      const awardLink = page.locator(selector).first()
      if ((await awardLink.count()) > 0) {
        await Promise.all([
          page.waitForLoadState('domcontentloaded').catch(() => {}),
          awardLink.click()
        ])
        const nextPrefix = extractReiPrefix(page.url())
        if (nextPrefix && !page.url().includes('award_search_roundtrip_input.xhtml')) {
          await this.goto(buildNhSearchInputUrl(nextPrefix))
        }
        return
      }
    }

    throw new SearcherError(`Unable to resolve dynamic NH /rei*/ prefix from URL: ${currentUrl}`)
  }

  private async fillAirportField(page: Page, selector: string, iata: string): Promise<void> {
    const upper = iata.trim().toUpperCase()
    const input = page.locator(selector).first()
    await input.waitFor({ state: 'visible' })
    await input.click()
    await input.fill('')
    await input.type(upper, { delay: 80 })

    const suggestItem = page
      .locator(
        `#suggest_${upper}, [role="option"]:has-text("(${upper})"), li[id^="suggest_"]:has-text("(${upper})")`
      )
      .first()
    try {
      await suggestItem.waitFor({ state: 'visible', timeout: 3000 })
      await suggestItem.click()
    } catch {
      throw new SearcherError(
        `ANA airport dropdown did not expose an exact match for "${upper}" (refusing blind ArrowDown fallback)`
      )
    }
  }

  private async selectCalendarDate(page: Page, selector: string, isoDate: string): Promise<void> {
    const dt = DateTime.fromISO(isoDate, { zone: 'utc' })
    const targetMonth = dt.toFormat('MMM yyyy')
    const targetDay = String(dt.day)

    const input = page.locator(selector).first()
    await input.waitFor({ state: 'visible' })
    await input.click()

    const monthHeading = page.locator(`h4:has-text("${targetMonth}")`).first()
    if ((await monthHeading.count()) === 0) {
      const nextMonthBtn = page
        .locator('a.calNext, button:has-text("Next month"), a.ui-datepicker-next')
        .first()
      for (let step = 0; step < 12; step++) {
        if ((await monthHeading.count()) > 0) break
        if ((await nextMonthBtn.count()) === 0) break
        await nextMonthBtn.click()
      }
    }

    if ((await monthHeading.count()) > 0) {
      // Scope day click strictly inside the matching month container first so multi-month popups never pick the wrong month
      const scopedDaySelectors = [
        `div:has(> h4:has-text("${targetMonth}")) a:text-is("${targetDay}")`,
        `div:has(> h4:has-text("${targetMonth}")) button:text-is("${targetDay}")`,
        `section:has(h4:has-text("${targetMonth}")) a:text-is("${targetDay}")`,
        `table:has(caption:has-text("${targetMonth}")) a:text-is("${targetDay}")`
      ]
      for (const scopedSel of scopedDaySelectors) {
        const scopedLink = page.locator(scopedSel).first()
        if ((await scopedLink.count()) > 0) {
          await scopedLink.click()
          return
        }
      }

      // Single-month fallback only if exactly one calendar month heading is rendered
      const totalHeadings = await page.locator('h4').count()
      if (totalHeadings <= 1) {
        const dayLink = page
          .locator(`a:text-is("${targetDay}"), button:text-is("${targetDay}")`)
          .first()
        if ((await dayLink.count()) > 0) {
          await dayLink.click()
          return
        }
      }
    }

    const isReadonly = (await input.getAttribute('readonly')) !== null
    if (isReadonly) {
      throw new SearcherError(
        `Unable to locate calendar date ${isoDate} (${targetMonth}) in NH readonly date picker`
      )
    }

    // Fallback for editable inputs only (never mutate hidden fields via page.evaluate)
    await input.fill('')
    await input.type(dt.toFormat('MM/dd/yyyy'), { delay: 60 })
  }

  private async captureAwardPricing(page: Page, results: Results): Promise<void> {
    const radios = page.locator('input[type="radio"][name="selectAward"]')
    const radioCount = await radios.count()
    if (radioCount === 0) return

    const pricing: Record<string, NhAwardPricingEntry> = {}
    let originalCheckedIdx = -1

    for (let i = 0; i < radioCount; i++) {
      const r = radios.nth(i)
      if (await r.isChecked().catch(() => false)) {
        originalCheckedIdx = i
      }
    }

    for (let i = 0; i < radioCount; i++) {
      const r = radios.nth(i)
      const val = ((await r.getAttribute('value')) ?? '').trim()
      const family = AWARD_RADIO_TO_FAMILY[val]
      if (!family) continue

      if (!(await r.isChecked().catch(() => false))) {
        await r.click()
      }
      const bodyText = await page.locator('body').innerText().catch(() => '')
      pricing[family] = parseNhFooterText(bodyText)
    }

    if (originalCheckedIdx >= 0) {
      const orig = radios.nth(originalCheckedIdx)
      if (!(await orig.isChecked().catch(() => false))) {
        await orig.click().catch(() => {})
      }
    }

    if (Object.keys(pricing).length > 0) {
      await results.saveJSON('awardPricing', pricing)
    }
  }

  private async assertSafePageState(page: Page): Promise<void> {
    const url = page.url().toLowerCase()
    if (url.includes('/en/us/error/') || url.includes('/en/jp/error/')) {
      this.engine._triggerCooldown()
      throw new BlockedAccessError()
    }

    // DOM-only CAPTCHA check (never fail on captcha.xhtml pathname alone)
    const hasResults =
      (await page.locator('div.itinModeAvailabilityResult').count()) > 0 ||
      (await page.locator('input[name="selectAward"]').count()) > 0

    if (!hasResults) {
      const title = (await page.title().catch(() => '')).toLowerCase()
      const recaptchaCount = await page
        .locator('iframe[title*="reCAPTCHA" i], .g-recaptcha')
        .count()
      if (title.includes('image authentication') || recaptchaCount > 0) {
        this.engine._triggerCooldown()
        throw new BotDetectedError()
      }

      const bodyText = (await page.locator('body').innerText().catch(() => '')).toLowerCase()
      if (
        bodyText.includes('access denied') ||
        bodyText.includes('temporarily unavailable') ||
        bodyText.includes('service error')
      ) {
        this.engine._triggerCooldown()
        throw new BlockedAccessError()
      }
      if (bodyText.includes('amc number') && bodyText.includes('sign in')) {
        throw new LoginFailedError()
      }
    }
  }
}
