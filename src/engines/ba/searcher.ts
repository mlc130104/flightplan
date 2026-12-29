import * as cheerio from 'cheerio'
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
import type { BurstQuotaStatus, Cabin } from '../../types.js'
import {
  buildBaQuoteKey,
  parseBaPriceText,
  type BaQuoteEntry,
  type BaQuotesSidecar
} from './parser.js'

export const DEFAULT_BA_MAX_BURST_REQUESTS = 10
export const DEFAULT_BA_BURST_WINDOW_MS = 20 * 60 * 1000
export const MAX_BA_QUOTE_CLICKS = 6
const MAX_IDLE_MS = 10 * 60 * 1000

const BA_AUTH_COOKIE_NAMES = new Set([
  'token',
  'refreshtoken',
  'execTier',
  'loginType',
  'isNX',
  '_bcnctkn',
  'appSessionNX'
])

const CANONICAL_TO_BA_CABIN: Record<Cabin, 'M' | 'W' | 'C' | 'F'> = {
  economy: 'M',
  premium: 'W',
  business: 'C',
  first: 'F'
}

interface QuoteTargetCandidate {
  radioId: string
  quoteKey: string
  baCabinCode: string
}

export class BASearcher extends Searcher {
  private lastSuccessAt = 0
  private requestTimestamps: number[] = []
  private readonly maxBurstRequests: number
  private readonly burstWindowMs: number

  constructor(
    engine: Engine,
    maxBurstRequests = DEFAULT_BA_MAX_BURST_REQUESTS,
    burstWindowMs = DEFAULT_BA_BURST_WINDOW_MS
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
      throw new BurstLimitError('BA', this.maxBurstRequests, resetAt)
    }
  }

  /**
   * Checks BA NextGen Auth0/NX session cookies alongside DOM markers because
   * `/travel/redeem/execclub/_gf/<locale>?...&gettoken=true` can still render a
   * legacy `"Log in"` header link while actively authenticated.
   */
  async isLoggedIn(page: Page): Promise<boolean> {
    const url = page.url()
    if (/\/nx\/b\/account\/.*\/(?:pre-login|login)/i.test(url)) {
      return false
    }

    try {
      const cookies = await page.context().cookies()
      const hasSessionCookie = cookies.some(
        (c) =>
          (BA_AUTH_COOKIE_NAMES.has(c.name) || c.name.endsWith('.is.authenticated')) &&
          typeof c.value === 'string' &&
          c.value.trim().length > 0
      )
      if (hasSessionCookie) {
        return true
      }
    } catch {
      // fall through to DOM checks
    }

    const domMarkers = [
      'a[href*="/nx/b/account/"][href*="/logout"]',
      'a[href*="/nx/b/customerhub/"]',
      '#flt_selection_form'
    ]
    for (const sel of domMarkers) {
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
    const onResponse = (res: Response): void => {
      const url = res.url()
      const status = res.status()
      if (
        url.includes('britishairways.com/travel/redeem') &&
        (status === 403 || status === 429 || status === 503)
      ) {
        blockedStatus = status
      }
    }

    page.on('response', onResponse)
    try {
      this.requestTimestamps.push(Date.now())

      const hasForm = await page
        .locator('#plan_redeem_trip #departurePoint')
        .first()
        .isVisible({ timeout: 1_000 })
        .catch(() => false)

      if (!hasForm) {
        await page.goto(this.engine.config.searchURL, {
          waitUntil: 'domcontentloaded',
          timeout: 45_000
        })
      }

      await this.assertHealthyState(page, blockedStatus)

      // 1. Origin & Destination via exact `ul#destChoices > li[id="<UPPERCASE_CODE>"]`
      await this.fillLocationField(page, '#departurePoint', query.fromCity)
      await this.fillLocationField(page, '#destinationPoint', query.toCity)

      // 2. Toggle One-Way via `label[for="oneWay"]` (`#oneWay` itself has 1x1px bounding rect)
      if (query.oneWay) {
        const oneWayInput = page.locator('#oneWay').first()
        const alreadyChecked = await oneWayInput.isChecked().catch(() => false)
        if (!alreadyChecked) {
          await page.locator('label[for="oneWay"]').first().click({ timeout: 5_000 })
          await this.waitBetween(200, 350)
        }
      }

      // 3. Departure date (`YYYY-MM-DD` on native `<input type="date" id="departDatePlaceholder">`)
      await page.locator('#departDatePlaceholder').first().fill(query.departDate)
      await this.waitBetween(200, 350)

      // 4. Cabin (`M` returns 3-cabin window MWC; `F` returns WCF) & Adults
      const targetBaCabin = CANONICAL_TO_BA_CABIN[query.cabin ?? 'economy'] ?? 'M'
      await page.locator('#cabin').first().selectOption(targetBaCabin)
      await page.locator('#ad').first().selectOption(String(Math.max(1, query.quantity)))
      await this.waitBetween(200, 400)

      // 5. Submit `#submitBtn` and wait past two-hop POST (`REDEEMINTERSTITIAL` -> `#flt_selection_form`)
      await page.locator('#submitBtn').first().click({ timeout: 5_000 })
      await this.waitForResultsPage(page, () => blockedStatus)

      // 6. Sequentially fetch deduplicated Avios + RFS quotes (`POST .../device-all`, max 6 clicks)
      const quotes = await this.collectDeduplicatedQuotes(
        page,
        targetBaCabin,
        query.quantity,
        () => blockedStatus
      )
      const html = await page.content()

      if (Object.keys(quotes.byKey ?? {}).length > 0 || Object.keys(quotes.byRadioId ?? {}).length > 0) {
        await results.saveJSON('quotes', quotes)
      }
      await results.saveHTML('results', html)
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
      Date.now() - this.lastSuccessAt >= MAX_IDLE_MS
    ) {
      return false
    }

    const hasSelectionForm = await page
      .locator('#flt_selection_form')
      .first()
      .isVisible({ timeout: 500 })
      .catch(() => false)
    if (!hasSelectionForm) {
      return false
    }

    const dt = DateTime.fromISO(query.departDate, { zone: 'utc' })
    if (!dt.isValid) return false

    const tabTitle = `${dt.toFormat('ccc')} ${dt.toFormat('d')} ${dt.toFormat('MMM')}` // e.g. "Thu 11 Mar"
    const tabLink = page.locator(`a.date-tabs[title="${tabTitle}"]`).first()
    if (!(await tabLink.isVisible({ timeout: 600 }).catch(() => false))) {
      return false
    }

    this.enforceBurstCap()

    let blockedStatus: number | null = null
    const onResponse = (res: Response): void => {
      const url = res.url()
      const status = res.status()
      if (
        url.includes('britishairways.com/travel/redeem') &&
        (status === 403 || status === 429 || status === 503)
      ) {
        blockedStatus = status
      }
    }

    page.on('response', onResponse)
    try {
      this.requestTimestamps.push(Date.now())
      await tabLink.click({ timeout: 5_000 })

      const targetDateHeader = `${dt.toFormat('d')} ${dt.toFormat('MMM')} ${dt.toFormat('yyyy')}`
      await this.waitForResultsPage(page, () => blockedStatus, targetDateHeader)

      const targetBaCabin = CANONICAL_TO_BA_CABIN[query.cabin ?? 'economy'] ?? 'M'
      const quotes = await this.collectDeduplicatedQuotes(
        page,
        targetBaCabin,
        query.quantity,
        () => blockedStatus
      )
      const html = await page.content()

      if (Object.keys(quotes.byKey ?? {}).length > 0 || Object.keys(quotes.byRadioId ?? {}).length > 0) {
        await results.saveJSON('quotes', quotes)
      }
      await results.saveHTML('results', html)
      this.lastSuccessAt = Date.now()
      return true
    } finally {
      page.off('response', onResponse)
    }
  }

  private async fillLocationField(page: Page, selector: string, code: string): Promise<void> {
    const upper = code.trim().toUpperCase()
    const input = page.locator(selector).first()
    await input.click({ timeout: 5_000 })
    await input.fill('')
    await input.type(upper, { delay: 75 })
    await this.waitBetween(350, 600)

    // Exact uppercase ID match avoids BA's case-highlighted text `(Lon)` and blind ArrowDown fallback
    const exactOption = page.locator(`ul#destChoices > li[id="${upper}"]`).first()
    if (!(await exactOption.isVisible({ timeout: 3_000 }).catch(() => false))) {
      throw new SearcherError(
        `BA location autocomplete did not return exact option ul#destChoices > li[id="${upper}"]`
      )
    }
    await exactOption.click({ timeout: 5_000 })
    await this.waitBetween(250, 450)
  }

  private async waitForResultsPage(
    page: Page,
    getBlockedStatus: () => number | null,
    expectedDateHeader?: string
  ): Promise<void> {
    const deadline = Date.now() + 45_000

    while (Date.now() < deadline) {
      await this.assertHealthyState(page, getBlockedStatus())

      const hasForm = await page
        .locator('#flt_selection_form')
        .first()
        .isVisible({ timeout: 300 })
        .catch(() => false)

      if (hasForm) {
        if (!expectedDateHeader) {
          return
        }
        const headerText = await page
          .locator('#article_0 .orign-date')
          .first()
          .textContent()
          .catch(() => '')
        if (headerText && headerText.includes(expectedDateHeader)) {
          return
        }
      }

      const bodyText = await page
        .locator('body')
        .innerText({ timeout: 500 })
        .catch(() => '')
      if (/no availability|no flights available|could not find any flights/i.test(bodyText)) {
        return
      }

      await this.waitBetween(400, 650)
    }

    throw new SearcherError('Timed out waiting past BA interstitial for #flt_selection_form results')
  }

  private async collectDeduplicatedQuotes(
    page: Page,
    preferredBaCabin: 'M' | 'W' | 'C' | 'F',
    quantity: number,
    getBlockedStatus: () => number | null
  ): Promise<BaQuotesSidecar> {
    const byKey: Record<string, BaQuoteEntry> = {}
    const byRadioId: Record<string, BaQuoteEntry> = {}

    let candidates: QuoteTargetCandidate[] = []
    try {
      const html = await page.content()
      const $ = cheerio.load(html)
      const seenKeys = new Set<string>()
      $('tr.journeyOptions').each((_, rowEl) => {
        const $row = $(rowEl)
        const $segs = $row.find('.travel-time-detail')
        if ($segs.length === 0) return

        const carriers: string[] = []
        const airports: string[] = []
        let allOffPeak = true

        $segs.each((idx, segEl) => {
          const $seg = $(segEl)
          const carrier = (
            $seg.find('input[id^="hdnOperatingCarrierCodeSB"]').first().attr('value') ||
            $seg.find('input[id^="hdnCarrierCodeSB"]').first().attr('value') ||
            'BA'
          )
            .trim()
            .toUpperCase()
          carriers.push(carrier)

          const $depClone = $seg.find('.departure .airportCodeLink').first().clone()
          $depClone.find('span').remove()
          const dep = $depClone.text().trim().toUpperCase().slice(0, 3)

          const $arrClone = $seg.find('.arrival .airportCodeLink').first().clone()
          $arrClone.find('span').remove()
          const arr = $arrClone.text().trim().toUpperCase().slice(0, 3)

          if (idx === 0 && dep) airports.push(dep)
          if (arr) airports.push(arr)
          if ($seg.find('.off-peak-indicator').length === 0) {
            allOffPeak = false
          }
        })

        $row.find('button.flight-cabin-detail.seats-available').each((__, btnEl) => {
          const radioId = ($(btnEl).find('input.cabinSelector[type="radio"]').first().attr('id') ?? '').trim()
          const m = radioId.match(/CabinCode([MWCF])$/i)
          if (!radioId || !m) return
          const baCabinCode = m[1].toUpperCase()
          const quoteKey = buildBaQuoteKey({
            carriers,
            airports,
            offPeak: allOffPeak,
            baCabinCode
          })
          if (!seenKeys.has(quoteKey)) {
            seenKeys.add(quoteKey)
            candidates.push({ radioId, quoteKey, baCabinCode })
          }
        })
      })
    } catch {
      return { byKey, byRadioId }
    }

    // Prioritize requested cabin first, cap at MAX_BA_QUOTE_CLICKS sequential `/device-all` calls
    const prioritized = [...candidates]
      .sort((a, b) => {
        const aMatch = a.baCabinCode === preferredBaCabin ? 0 : 1
        const bMatch = b.baCabinCode === preferredBaCabin ? 0 : 1
        return aMatch - bMatch
      })
      .slice(0, MAX_BA_QUOTE_CLICKS)

    let lastToken = await page
      .locator('#priceDetails div[name="totalPriceAvios"]')
      .first()
      .getAttribute('data-formtoken')
      .catch(() => null)

    for (const target of prioritized) {
      await this.assertHealthyState(page, getBlockedStatus())

      const btn = page
        .locator(`button.flight-cabin-detail.seats-available:has(#${target.radioId})`)
        .first()
      if (!(await btn.isVisible({ timeout: 500 }).catch(() => false))) {
        continue
      }

      await btn.click({ timeout: 5_000 })

      const deadline = Date.now() + 8_000
      while (Date.now() < deadline) {
        const curToken = await page
          .locator('#priceDetails div[name="totalPriceAvios"]')
          .first()
          .getAttribute('data-formtoken')
          .catch(() => null)
        const txt = await page
          .locator('#priceDetails .totalPriceAviosTxt')
          .first()
          .textContent()
          .catch(() => '')

        if (txt && /Avios/i.test(txt) && (curToken !== lastToken || !lastToken)) {
          lastToken = curToken
          const parsed = parseBaPriceText(txt, quantity)
          if (parsed) {
            byKey[target.quoteKey] = parsed
            byRadioId[target.radioId] = parsed
          }
          break
        }
        await this.waitBetween(200, 350)
      }

      await this.waitBetween(450, 800)
    }

    return { byKey, byRadioId }
  }

  private async assertHealthyState(page: Page, blockedStatus: number | null): Promise<void> {
    const url = page.url()
    if (/\/nx\/b\/account\/.*\/(?:pre-login|login)/i.test(url)) {
      throw new LoginFailedError()
    }
    if (/queue-?it/i.test(url)) {
      this.engine._triggerCooldown()
      throw new BotDetectedError()
    }
    if (blockedStatus === 403 || blockedStatus === 429 || blockedStatus === 503) {
      this.engine._triggerCooldown()
      throw new BlockedAccessError()
    }

    const captchaSelectors = [
      'iframe[title*="reCAPTCHA" i]',
      'iframe[src*="captcha" i]',
      '#sec-overlay'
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
    if (/access denied|verify you are human|waiting room/i.test(joined)) {
      this.engine._triggerCooldown()
      throw new BotDetectedError()
    }
  }
}

export { buildBaQuoteKey }
