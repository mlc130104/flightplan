import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'

import { getEngineModule, type EngineModule } from '../engines/registry.js'
import type { EngineConfig } from './Config.js'
import { DEFAULT_ENGINE_OPTIONS } from './consts.js'
import { Query, type QueryParams } from './Query.js'
import { Results } from './Results.js'
import { LoginFailedError, Searcher, SearcherError } from './Searcher.js'
import { durationRangeMs, randomInt } from './utils.js'

export interface EngineInitOptions {
  credentials?: [string, string]
  account?: string
  profileDir?: string | null
  headless?: boolean
  args?: string[]
  proxy?: { server: string; username?: string; password?: string }
  throttle?: boolean
  timeoutMs?: number
  verbose?: boolean
  width?: number
  height?: number
}

export interface AuthenticateOptions {
  profileDir?: string
  account?: string
  timeoutMs?: number
  waitForUserConfirmation?: boolean
  onPrompt?: (message: string) => Promise<void>
}

interface ThrottlingState {
  lastRequestAt: number | null
  checkpointUntil: number | null
  checkpointRemaining: number
}

export class Engine {
  readonly id: string
  readonly config: EngineConfig
  readonly searcher: Searcher
  private browser: Browser | null = null
  private context: BrowserContext | null = null
  private _page: Page | null = null
  private closed = false
  private dirty = false
  private lastQuery: Query | null = null
  private lastError: Error | null = null
  private credentials?: [string, string]
  private throttling?: ThrottlingState
  private timeoutMs = DEFAULT_ENGINE_OPTIONS.timeoutMs

  constructor(module: EngineModule) {
    this.id = module.config.id
    this.config = module.config
    this.searcher = module.createSearcher(this)
  }

  static fromId(id: string): Engine {
    return new Engine(getEngineModule(id))
  }

  get page(): Page | null {
    return this._page
  }

  set page(next: Page | null) {
    this._page = next
  }

  _triggerCooldown(): void {
    if (this.throttling) {
      this.throttling.checkpointRemaining = 0
    }
  }

  static defaultProfileDir(engineId: string, account = 'default'): string {
    const safeAccount = account.replace(/[^a-zA-Z0-9_-]/g, '_')
    return path.resolve('.profiles', engineId.toLowerCase(), safeAccount)
  }

  async initialize(options: EngineInitOptions = {}): Promise<void> {
    if (this.closed) {
      throw new Error(`Engine(${this.id}) has already been closed`)
    }

    const headless = options.headless ?? DEFAULT_ENGINE_OPTIONS.headless
    const width = options.width ?? randomInt(1200, 1280)
    const height = options.height ?? randomInt(900, 1024)
    const timeoutMs = options.timeoutMs ?? DEFAULT_ENGINE_OPTIONS.timeoutMs

    this.timeoutMs = timeoutMs
    this.credentials = options.credentials
    this.throttling = (options.throttle ?? DEFAULT_ENGINE_OPTIONS.throttle)
      ? { lastRequestAt: null, checkpointUntil: null, checkpointRemaining: 0 }
      : undefined

    const profileDir =
      options.profileDir === undefined
        ? Engine.defaultProfileDir(this.id, options.account ?? 'default')
        : options.profileDir

    await this.launchContext({
      headless,
      width,
      height,
      args: options.args ?? [],
      proxy: options.proxy,
      profileDir
    })

    if (this.config.searchURL && this.config.searchURL !== 'about:blank') {
      await this.searcher.goto(this.config.searchURL, {
        referer: 'https://www.google.com/'
      })
    }
    this.dirty = false
  }

  /**
   * Opens a headed persistent browser so the user can manually sign in (handling 2FA/OTP/CAPTCHA)
   * and saves cookies + localStorage into `profileDir` for future searches.
   */
  async authenticate(options: AuthenticateOptions = {}): Promise<{
    profileDir: string
    loggedIn: boolean
  }> {
    const profileDir =
      options.profileDir ?? Engine.defaultProfileDir(this.id, options.account ?? 'default')
    const timeoutMs = options.timeoutMs ?? 300_000

    await this.launchContext({
      headless: false,
      width: 1280,
      height: 920,
      args: [],
      profileDir
    })

    const targetUrl = this.config.homeURL || this.config.searchURL
    if (targetUrl && targetUrl !== 'about:blank') {
      await this.searcher.goto(targetUrl)
    }

    const page = this.page!
    let loggedIn = false
    try {
      loggedIn = await this.searcher.isLoggedIn(page)
    } catch {
      loggedIn = false
    }

    if (!loggedIn) {
      if (options.waitForUserConfirmation ?? true) {
        if (options.onPrompt) {
          await options.onPrompt(
            `Complete login for ${this.id} in the open browser window, then confirm to save profile at ${profileDir}.`
          )
        } else {
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
          try {
            await rl.question(
              `\n[${this.id}] Complete login / 2FA in the browser window, then press ENTER to save session... `
            )
          } finally {
            rl.close()
          }
        }
        try {
          loggedIn = await this.searcher.isLoggedIn(page)
        } catch {
          loggedIn = true
        }
      } else {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          try {
            if (await this.searcher.isLoggedIn(page)) {
              loggedIn = true
              break
            }
          } catch {
            // keep polling during user interaction
          }
          await delay(1500)
        }
      }
    }

    return { profileDir, loggedIn }
  }

  async search(input: Query | QueryParams): Promise<Results> {
    if (this.closed) {
      throw new Error('Cannot call search() on a closed Engine')
    }
    if (!this._page) {
      throw new Error('Engine has not been initialized; call initialize() first')
    }

    const query = input instanceof Query ? input : new Query(input)
    const results = new Results(this.id, query, { page: this._page })

    try {
      this.searcher.validate(query)
      await this.throttle()

      const modified = await this.tryModify(query, results)
      if (!modified) {
        if (this.config.loginRequired) {
          const ok = await this.ensureLoggedIn()
          if (!ok) {
            throw new LoginFailedError()
          }
        }
        await this.reloadIfDirty()
        this.dirty = true
        await this.searcher.search(this._page, query, results)
      }

      this.lastQuery = query
      this.lastError = null
    } catch (err) {
      this.lastError = err instanceof Error ? err : new Error(String(err))
      if (err instanceof SearcherError) {
        results.setError(this.lastError)
      } else {
        throw err
      }
    } finally {
      if (results.assets.screenshot.length === 0 && query.screenshot.enabled) {
        await results.saveScreenshot('default').catch(() => {})
      }
    }

    return results
  }

  async close(): Promise<void> {
    if (this.context) {
      await this.context.close()
      this.context = null
    }
    if (this.browser) {
      await this.browser.close()
      this.browser = null
    }
    this._page = null
    this.closed = true
  }

  private async launchContext(opts: {
    headless: boolean
    width: number
    height: number
    args: string[]
    proxy?: { server: string; username?: string; password?: string }
    profileDir: string | null
  }): Promise<void> {
    try {
      if (opts.profileDir) {
        fs.mkdirSync(opts.profileDir, { recursive: true })
        this.context = await chromium.launchPersistentContext(opts.profileDir, {
          headless: opts.headless,
          args: opts.args,
          viewport: { width: opts.width, height: opts.height },
          proxy: opts.proxy
        })
        const pages = this.context.pages()
        this._page = pages[0] ?? (await this.context.newPage())
      } else {
        this.browser = await chromium.launch({
          headless: opts.headless,
          args: opts.args,
          proxy: opts.proxy
        })
        this.context = await this.browser.newContext({
          viewport: { width: opts.width, height: opts.height }
        })
        this._page = await this.context.newPage()
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('Executable doesn\'t exist') || msg.includes('playwright install')) {
        throw new Error(
          `Playwright Chromium binary not found. Run "npx playwright install chromium" and retry.\nOriginal error: ${msg}`
        )
      }
      throw err
    }

    this._page.setDefaultNavigationTimeout(this.timeoutMs)
    this._page.setDefaultTimeout(this.timeoutMs)
  }

  private async ensureLoggedIn(retries = 2): Promise<boolean> {
    const page = this._page!
    for (let attempt = 0; attempt <= retries; attempt++) {
      await this.reloadIfDirty()
      if (await this.searcher.isLoggedIn(page)) {
        return true
      }
      if (attempt === retries) {
        return false
      }
      this.dirty = true
      await this.searcher.login(page, this.credentials)
    }
    return false
  }

  private async tryModify(query: Query, results: Results): Promise<boolean> {
    if (this.config.modifiable.length === 0) return false
    const diff = query.diff(this.lastError ? null : this.lastQuery)
    if (!diff) return false

    const modifiableSet = new Set(this.config.modifiable)
    for (const key of Object.keys(diff)) {
      if (!modifiableSet.has(key)) return false
    }

    this.dirty = true
    return this.searcher.modify(this._page!, diff, query, this.lastQuery!, results)
  }

  private async throttle(): Promise<void> {
    if (!this.throttling) return
    const { delayBetweenRequests, requestsPerHour, restPeriod } = this.config.throttling
    const now = Date.now()

    if (this.throttling.lastRequestAt !== null) {
      const targetWait = durationRangeMs(delayBetweenRequests)
      const remaining = this.throttling.lastRequestAt + targetWait - now
      if (remaining > 0) {
        await delay(remaining)
      }
    }
    this.throttling.lastRequestAt = Date.now()

    if (this.throttling.checkpointUntil !== null && this.throttling.checkpointRemaining <= 0) {
      const restMs = this.throttling.checkpointUntil - Date.now()
      if (restMs > 0) {
        await delay(restMs)
      }
      this.throttling.checkpointUntil = null
    }

    const current = Date.now()
    if (this.throttling.checkpointUntil === null || this.throttling.checkpointUntil < current) {
      const periodMs = durationRangeMs(restPeriod)
      this.throttling.checkpointUntil = current + periodMs
      this.throttling.checkpointRemaining = Math.max(
        1,
        Math.floor((requestsPerHour * periodMs) / 3_600_000)
      )
    }

    this.throttling.checkpointRemaining -= 1
  }

  private async reloadIfDirty(): Promise<void> {
    if (this.dirty && this.config.searchURL && this.config.searchURL !== 'about:blank') {
      await this.searcher.goto(this.config.searchURL)
      this.dirty = false
    }
  }
}
