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

const CX_CABIN_MAP: Record<Cabin, string> = {
  economy: 'Y',
  premium: 'W',
  business: 'C',
  first: 'F'
}

const AUTH_COOKIE_NAMES = new Set([
  'LoginCookie',
  'MPO.REFRESH',
  'SHARED.REFRESH',
  'LOGIN.REFRESH',
  'CXMPO_JSESSIONID',
  'IBERED_JSESSIONID'
])

const LOGGED_IN_SELECTORS = [
  '.headerLg__profileContainer',
  '.headerMdSm__memberPanelIc',
  'button:has-text("Welcome,")',
  'img[alt="member icon"]',
  ':text("View Member Details")'
]

export const MAX_UPSELL_PER_SESSION = 18
export const DEFAULT_CX_MAX_BURST_REQUESTS = 20
export const DEFAULT_CX_BURST_WINDOW_MS = 20 * 60 * 1000
const MAX_IDLE_MS = 10 * 60 * 1000

function formatCompactDate(isoDate: string): string {
  return isoDate.replace(/-/g, '')
}

function sanitizePageBom(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SearcherError('CX pageBom missing or invalid on availability page')
  }
  const cloned = structuredClone(raw) as Record<string, unknown>
  delete cloned.DDS_CONTEXT
  if (cloned.modelObject && typeof cloned.modelObject === 'object') {
    const model = cloned.modelObject as Record<string, unknown>
    delete model.pageTicket
    delete model.DDS_CONTEXT
  }
  return cloned
}

export class CXSearcher extends Searcher {
  private upsellCount = 0
  private lastSuccessAt = 0
  private requestTimestamps: number[] = []
  private readonly maxBurstRequests: number
  private readonly burstWindowMs: number

  constructor(
    engine: Engine,
    maxBurstRequests = DEFAULT_CX_MAX_BURST_REQUESTS,
    burstWindowMs = DEFAULT_CX_BURST_WINDOW_MS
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
      tabUpsellsUsed: this.upsellCount,
      tabUpsellsLimit: MAX_UPSELL_PER_SESSION
    }
  }

  private enforceBurstCap(now = Date.now()): void {
    this.pruneBurstWindow(now)
    if (this.requestTimestamps.length >= this.maxBurstRequests) {
      const resetAt = new Date(this.requestTimestamps[0] + this.burstWindowMs).toISOString()
      this.engine._triggerCooldown()
      throw new BurstLimitError('CX', this.maxBurstRequests, resetAt)
    }
  }

  async isLoggedIn(page: Page): Promise<boolean> {
    try {
      const signedOutVisible = await page
        .locator('a.headerLg__signInLInk')
        .first()
        .isVisible({ timeout: 500 })
      if (signedOutVisible) {
        return false
      }
    } catch {
      // ignore selector errors
    }

    for (const selector of LOGGED_IN_SELECTORS) {
      try {
        if (await page.locator(selector).first().isVisible({ timeout: 500 })) {
          return true
        }
      } catch {
        // continue checking other markers
      }
    }

    try {
      const cookies = await page.context().cookies()
      if (cookies.some((c) => AUTH_COOKIE_NAMES.has(c.name) && Boolean(c.value))) {
        return true
      }
    } catch {
      // ignore cookie read errors
    }

    return false
  }

  async search(page: Page, query: Query, results: Results): Promise<void> {
    this.enforceBurstCap()
    const currentUrl = page.url()
    if (!currentUrl.includes('cathaypacific.com')) {
      await this.goto(this.config.searchURL)
      await this.assertHealthyState(page)
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const expired = await this.executeFacadeSearch(page, query, results)
      if (!expired) {
        return
      }
      if (attempt === 0) {
        await this.waitBetween(1200, 2000)
      }
    }

    throw new LoginFailedError()
  }

  private async executeFacadeSearch(
    page: Page,
    query: Query,
    results: Results
  ): Promise<boolean> {
    let capturedMilesInfo: Record<string, number> | undefined
    let blockedStatus: number | null = null

    const onResponse = async (res: Response): Promise<void> => {
      const url = res.url()
      const status = res.status()
      if (
        (url.includes('api.cathaypacific.com') || url.includes('book.cathaypacific.com')) &&
        (status === 403 || status === 429 || status === 503)
      ) {
        blockedStatus = status
        return
      }
      if (url.includes('/redibe/milesInfo/v2.0') && status >= 200 && status < 300) {
        try {
          const json = (await res.json()) as { milesInfo?: Record<string, number> }
          if (json?.milesInfo && typeof json.milesInfo === 'object') {
            capturedMilesInfo = { ...(capturedMilesInfo ?? {}), ...json.milesInfo }
          }
        } catch {
          // ignore malformed secondary json
        }
      }
    }

    page.on('response', onResponse)
    try {
      this.enforceBurstCap()
      this.requestTimestamps.push(Date.now())
      const facadeUrl = this.buildIBEFacadeUrl(query)
      const response = await page.goto(facadeUrl, { waitUntil: this.config.waitUntil })
      this.checkResponse(response)
      if (blockedStatus !== null) {
        this.engine._triggerCooldown()
        throw new BlockedAccessError()
      }

      await this.assertHealthyState(page)
      if (await this.hasSessionExpiredDialog(page)) {
        return true
      }

      await page.waitForFunction(
        () => Boolean((globalThis as unknown as { pageBom?: unknown }).pageBom),
        undefined,
        { timeout: 25_000 }
      )
      await this.waitBetween(800, 1400)

      if (blockedStatus !== null) {
        this.engine._triggerCooldown()
        throw new BlockedAccessError()
      }
      if (await this.hasSessionExpiredDialog(page)) {
        return true
      }

      const rawPageBom = await page.evaluate(
        () => (globalThis as unknown as { pageBom?: unknown }).pageBom
      )
      const pageBom = sanitizePageBom(rawPageBom)
      this.assertPageBomHealthy(pageBom)

      const envelope: Record<string, unknown> = { pageBom }
      if (capturedMilesInfo) {
        envelope.milesInfo = capturedMilesInfo
      }

      await results.saveJSON('results', envelope)
      this.upsellCount = 0
      this.lastSuccessAt = Date.now()
      return false
    } finally {
      page.off('response', onResponse)
    }
  }

  async modify(
    page: Page,
    diff: Record<string, unknown>,
    query: Query,
    _lastQuery: Query,
    results: Results
  ): Promise<boolean> {
    this.enforceBurstCap()
    if (this.upsellCount >= MAX_UPSELL_PER_SESSION) {
      return false
    }
    if (this.lastSuccessAt > 0 && Date.now() - this.lastSuccessAt > MAX_IDLE_MS) {
      return false
    }
    const changedKeys = Object.keys(diff)
    if (changedKeys.length !== 1 || changedKeys[0] !== 'departDate') {
      return false
    }
    const url = page.url()
    if (!url.includes('book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/')) {
      return false
    }
    if (await this.hasSessionExpiredDialog(page)) {
      return false
    }

    const targetCard = await this.findDateCard(page, query.departDate)
    if (!targetCard) {
      return false
    }

    let capturedMilesInfo: Record<string, number> | undefined
    let upsellStatus: number | null = null
    let blockedStatus: number | null = null

    const onResponse = async (res: Response): Promise<void> => {
      const resUrl = res.url()
      const status = res.status()
      if (
        (resUrl.includes('api.cathaypacific.com') || resUrl.includes('book.cathaypacific.com')) &&
        (status === 403 || status === 429 || status === 503)
      ) {
        blockedStatus = status
        return
      }
      if (resUrl.includes('/dyn/air/booking/upsell')) {
        upsellStatus = status
      }
      if (resUrl.includes('/redibe/milesInfo/v2.0') && status >= 200 && status < 300) {
        try {
          const json = (await res.json()) as { milesInfo?: Record<string, number> }
          if (json?.milesInfo && typeof json.milesInfo === 'object') {
            capturedMilesInfo = { ...(capturedMilesInfo ?? {}), ...json.milesInfo }
          }
        } catch {
          // ignore malformed secondary json
        }
      }
    }

    page.on('response', onResponse)
    try {
      this.requestTimestamps.push(Date.now())
      await targetCard.click()
      await this.waitBetween(1200, 2000)

      if (blockedStatus !== null || upsellStatus === 403 || upsellStatus === 429 || upsellStatus === 503) {
        this.engine._triggerCooldown()
        throw new BlockedAccessError()
      }

      await this.assertHealthyState(page)
      if (await this.hasSessionExpiredDialog(page)) {
        return false
      }
      await page.waitForFunction(
        () => Boolean((globalThis as unknown as { pageBom?: unknown }).pageBom),
        undefined,
        { timeout: 25_000 }
      )

      const rawPageBom = await page.evaluate(
        () => (globalThis as unknown as { pageBom?: unknown }).pageBom
      )
      const pageBom = sanitizePageBom(rawPageBom)
      this.assertPageBomHealthy(pageBom)

      const envelope: Record<string, unknown> = { pageBom }
      if (capturedMilesInfo) {
        envelope.milesInfo = capturedMilesInfo
      }

      await results.saveJSON('results', envelope)
      this.upsellCount += 1
      this.lastSuccessAt = Date.now()
      return true
    } finally {
      page.off('response', onResponse)
    }
  }

  buildIBEFacadeUrl(query: Query): string {
    const params = new URLSearchParams()
    params.set('ACTION', 'RED_AWARD_SEARCH')
    params.set('ENTRYPOINT', this.config.searchURL)
    params.set('ENTRYLANGUAGE', 'en')
    params.set('ENTRYCOUNTRY', 'HK')
    params.set('RETURNURL', this.config.searchURL)
    params.set('ERRORURL', this.config.searchURL)
    params.set('LOGINURL', 'https://www.cathaypacific.com/cx/en_HK/sign-in.html')
    params.set('BRAND', 'CX')
    params.set('TRIPTYPE', query.oneWay ? 'O' : 'R')
    params.set('CABINCLASS', query.cabin ? CX_CABIN_MAP[query.cabin] : 'Y')
    params.set('ADULT', String(query.quantity))
    params.set('CHILD', '0')
    params.set('FLEXIBLEDATE', 'true')
    params.set('ORIGIN[1]', query.fromCity)
    params.set('DESTINATION[1]', query.toCity)
    params.set('DEPARTUREDATE[1]', formatCompactDate(query.departDate))
    if (!query.oneWay && query.returnDate) {
      params.set('ORIGIN[2]', query.toCity)
      params.set('DESTINATION[2]', query.fromCity)
      params.set('DEPARTUREDATE[2]', formatCompactDate(query.returnDate))
    }
    params.set('isChecked', 'TRUE')
    return `https://api.cathaypacific.com/redibe/IBEFacade?${params.toString()}`
  }

  private async findDateCard(page: Page, isoDate: string) {
    const compact = formatCompactDate(isoDate)
    const dt = DateTime.fromISO(isoDate, { zone: 'utc' })
    const dayLabel = dt.isValid ? dt.toFormat('d MMM') : isoDate

    const candidates = [
      `li.date-card[data-date="${isoDate}"]`,
      `li.date-card[data-date="${compact}"]`,
      `li.date-card:has-text("${dayLabel}")`
    ]
    for (const selector of candidates) {
      const locator = page.locator(selector).first()
      try {
        if (await locator.isVisible({ timeout: 500 })) {
          return locator
        }
      } catch {
        // try next selector
      }
    }
    return null
  }

  private async hasSessionExpiredDialog(page: Page): Promise<boolean> {
    try {
      if (await page.locator('text=/your session has expired/i').first().isVisible({ timeout: 300 })) {
        return true
      }
    } catch {
      // fallback to HTML content check
    }
    const html = await page.content().catch(() => '')
    return /your session has expired/i.test(html)
  }

  private async assertHealthyState(page: Page): Promise<void> {
    const url = page.url()
    if (/queue-?it/i.test(url)) {
      this.engine._triggerCooldown()
      throw new BlockedAccessError()
    }
    let pathname = url
    try {
      pathname = new URL(url).pathname
    } catch {
      // keep raw url
    }
    if (pathname.includes('sign-in.html')) {
      throw new LoginFailedError()
    }

    const html = await page.content().catch(() => '')
    if (/incapsula|_Incapsula_Resource|reese84/i.test(html)) {
      this.engine._triggerCooldown()
      throw new BotDetectedError()
    }
    if (/Access Denied/i.test(html) && /Reference\s*#/i.test(html)) {
      this.engine._triggerCooldown()
      throw new BlockedAccessError()
    }
  }

  private assertPageBomHealthy(pageBom: Record<string, unknown>): void {
    const model = pageBom.modelObject as
      | { step?: string; isContainingErrors?: boolean; messages?: Array<{ text?: string; subText?: string }> }
      | undefined
    if (!model) return
    if (model.step === 'Error' || model.isContainingErrors === true) {
      const msg =
        model.messages?.[0]?.text ||
        model.messages?.[0]?.subText ||
        'CX pageBom returned an error'
      if (/session|login|expired|sign.?in/i.test(msg)) {
        throw new LoginFailedError()
      }
      throw new SearcherError(msg)
    }
  }
}
