import { setTimeout as delay } from 'node:timers/promises'
import type { Page, Response } from 'playwright'

import type { BurstQuotaStatus } from '../types.js'
import type { EngineConfig } from './Config.js'
import type { Engine } from './Engine.js'
import type { Query } from './Query.js'
import type { Results } from './Results.js'
import { daysBetween, randomInt } from './utils.js'

export class SearcherError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SearcherError'
  }
}

export class BlockedAccessError extends SearcherError {
  constructor() {
    super('BLOCKED_ACCESS: Access to the web page blocked by website')
  }
}

export class BlockedAccountError extends SearcherError {
  constructor() {
    super('BLOCKED_ACCOUNT: Account has been blocked by website')
  }
}

export class BotDetectedError extends SearcherError {
  constructor() {
    super('BOT_DETECTED: Suspicious activity detected by website')
  }
}

export class LoginFailedError extends SearcherError {
  constructor() {
    super('LOGIN_FAILED: Failed to login to website')
  }
}

export class MissingCredentialsError extends SearcherError {
  constructor() {
    super('MISSING_CREDENTIALS: Missing login credentials')
  }
}

export class InvalidCredentialsError extends SearcherError {
  constructor() {
    super('INVALID_CREDENTIALS: Invalid login credentials')
  }
}

export class InvalidRouteError extends SearcherError {
  constructor() {
    super('INVALID_ROUTE: Airline and its partners do not fly this route')
  }
}

export class InvalidCabinError extends SearcherError {
  constructor() {
    super('INVALID_CABIN: Selected cabin is not available for this route')
  }
}

export class BurstLimitError extends SearcherError {
  constructor(
    public readonly engineId: string,
    public readonly limit: number,
    public readonly resetAt: string
  ) {
    super(
      `BURST_LIMIT: ${engineId} rolling burst cap (${limit} requests) reached; cooldown until ${resetAt}`
    )
    this.name = 'BurstLimitError'
  }
}

export const SEARCHER_ERRORS = Object.freeze({
  BlockedAccess: BlockedAccessError,
  BlockedAccount: BlockedAccountError,
  BotDetected: BotDetectedError,
  LoginFailed: LoginFailedError,
  MissingCredentials: MissingCredentialsError,
  InvalidCredentials: InvalidCredentialsError,
  InvalidRoute: InvalidRouteError,
  InvalidCabin: InvalidCabinError,
  BurstLimit: BurstLimitError
})

export abstract class Searcher {
  constructor(protected readonly engine: Engine) {}

  get id(): string {
    return this.engine.id
  }

  get config(): EngineConfig {
    return this.engine.config
  }

  get page(): Page {
    const p = this.engine.page
    if (!p) {
      throw new Error(`Engine(${this.id}) has no active Playwright page`)
    }
    return p
  }

  validate(query: Query): void {
    const { minDays, maxDays } = this.config.validation
    const today = new Date().toISOString().slice(0, 10)
    const departOffset = daysBetween(today, query.departDate)
    if (departOffset < minDays || departOffset > maxDays) {
      throw new SearcherError(
        `Departure date ${query.departDate} outside supported window (${minDays}..${maxDays} days)`
      )
    }
    if (query.returnDate) {
      const returnOffset = daysBetween(today, query.returnDate)
      if (returnOffset < minDays || returnOffset > maxDays) {
        throw new SearcherError(
          `Return date ${query.returnDate} outside supported window (${minDays}..${maxDays} days)`
        )
      }
    }
    if (!this.config.oneWaySupported && query.oneWay) {
      throw new SearcherError(`${this.id} requires a roundtrip query`)
    }
  }

  async isLoggedIn(_page: Page): Promise<boolean> {
    return true
  }

  async login(_page: Page, _credentials?: [string, string]): Promise<void> {}

  async modify(
    _page: Page,
    _diff: Record<string, unknown>,
    _query: Query,
    _lastQuery: Query,
    _results: Results
  ): Promise<boolean> {
    return false
  }

  getQuotaStatus(_now = Date.now()): BurstQuotaStatus {
    return {
      limit: this.config.throttling.requestsPerHour,
      used: 0,
      remaining: this.config.throttling.requestsPerHour,
      windowMs: 20 * 60 * 1000,
      resetAt: null
    }
  }

  abstract search(page: Page, query: Query, results: Results): Promise<void>

  checkResponse(response: Response | null): void {
    if (!response) return
    const status = response.status()
    if ((status >= 200 && status < 300) || status === 304) {
      return
    }
    if (status === 403 || status === 429 || status === 503) {
      this.engine._triggerCooldown()
      throw new BlockedAccessError()
    }
    throw new SearcherError(`Received non-OK HTTP Status Code: ${status} (${response.url()})`)
  }

  async goto(url: string, options?: { referer?: string; waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit' }): Promise<void> {
    const response = await this.page.goto(url, {
      waitUntil: options?.waitUntil ?? this.config.waitUntil,
      referer: options?.referer
    })
    this.checkResponse(response)
  }

  async waitBetween(minMs: number, maxMs?: number): Promise<void> {
    const ms = maxMs !== undefined ? randomInt(minMs, maxMs) : minMs
    await delay(ms)
  }

  async clickIfVisible(selector: string, timeout = 500): Promise<boolean> {
    try {
      const locator = this.page.locator(selector).first()
      await locator.waitFor({ state: 'visible', timeout })
      await locator.click()
      return true
    } catch {
      return false
    }
  }

  async enterText(selector: string, value: string, delayMs = 20): Promise<void> {
    const locator = this.page.locator(selector).first()
    await locator.waitFor({ state: 'visible' })
    await locator.fill('')
    await locator.type(value, { delay: delayMs })
  }

  async retry<T>(fn: () => Promise<T>, attempts = 3, delayMs = 1000): Promise<T> {
    let lastError: unknown
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn()
      } catch (err) {
        lastError = err
        if (i < attempts - 1) {
          await delay(delayMs)
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new SearcherError('Too many attempts failed')
  }

  /**
   * Intercepts a matching JSON network response triggered by `trigger()`.
   */
  async waitForJsonResponse<T = unknown>(
    matcher: string | RegExp | ((res: Response) => boolean),
    trigger: () => Promise<void>,
    timeout = 30_000
  ): Promise<{ url: string; status: number; data: T }> {
    const matches = (res: Response): boolean => {
      if (typeof matcher === 'string') return res.url().includes(matcher)
      if (matcher instanceof RegExp) return matcher.test(res.url())
      return matcher(res)
    }

    const [response] = await Promise.all([
      this.page.waitForResponse((res) => matches(res) && res.status() < 400, { timeout }),
      trigger()
    ])
    const data = (await response.json()) as T
    return { url: response.url(), status: response.status(), data }
  }

  /**
   * Captures multiple JSON responses matching named patterns while `trigger()` runs.
   */
  async captureJsonResponses(
    matchers: Record<string, string | RegExp>,
    trigger: () => Promise<void>,
    settleMs = 1500
  ): Promise<Record<string, unknown[]>> {
    const captured: Record<string, unknown[]> = {}
    for (const key of Object.keys(matchers)) {
      captured[key] = []
    }

    const pending: Array<Promise<void>> = []
    const onResponse = (res: Response) => {
      const url = res.url()
      for (const [key, pattern] of Object.entries(matchers)) {
        const hit = typeof pattern === 'string' ? url.includes(pattern) : pattern.test(url)
        if (hit && res.status() < 400) {
          pending.push(
            res
              .json()
              .then((body) => {
                captured[key].push(body)
              })
              .catch(() => {})
          )
        }
      }
    }

    this.page.on('response', onResponse)
    try {
      await trigger()
      if (settleMs > 0) {
        await delay(settleMs)
      }
      await Promise.allSettled(pending)
    } finally {
      this.page.off('response', onResponse)
    }

    return captured
  }
}
