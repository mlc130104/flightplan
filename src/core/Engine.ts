import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'

import { getEngineModule, type EngineModule } from '../engines/registry.js'
import type { EngineConfig } from './Config.js'
import { DEFAULT_ENGINE_OPTIONS } from './consts.js'
import {
  acquireProfileLock,
  findNativeBrowserExecutable,
  launchNativeChromeForCdp,
  ProfileLockedError,
  type ProfileLockLease
} from './nativeBrowser.js'
import { Query, type QueryParams } from './Query.js'
import { Results } from './Results.js'
import { BurstLimitError, LoginFailedError, Searcher, SearcherError } from './Searcher.js'
import { durationRangeMs, randomInt } from './utils.js'

export { ProfileLockedError }

export type BrowserChannel = 'chrome' | 'msedge' | 'chromium'

export interface EngineInitOptions {
  credentials?: [string, string]
  account?: string
  profileDir?: string | null
  headless?: boolean
  channel?: BrowserChannel
  cdpUrl?: string
  useNativeCdp?: boolean
  nonBlockingCooldown?: boolean
  interactiveAuth?: boolean
  authTimeoutMs?: number
  authPollIntervalMs?: number
  onAuthPrompt?: (message: string) => void | Promise<void>
  onAuthSuccess?: () => void | Promise<void>
  lockOwner?: 'cli' | 'server'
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
  channel?: BrowserChannel
  cdpUrl?: string
  useNativeCdp?: boolean
  lockOwner?: 'cli' | 'server'
  timeoutMs?: number
  pollIntervalMs?: number
  waitForUserConfirmation?: boolean
  onPrompt?: (message: string) => void | Promise<void>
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
  private cdpAttached = false
  private ownedNativeProcess: ChildProcess | null = null
  private profileLock: ProfileLockLease | null = null
  private closed = false
  private dirty = false
  private lastQuery: Query | null = null
  private lastError: Error | null = null
  private credentials?: [string, string]
  private headless = DEFAULT_ENGINE_OPTIONS.headless
  private interactiveAuth = false
  private authTimeoutMs = 300_000
  private authPollIntervalMs = 1500
  private onAuthPrompt?: (message: string) => void | Promise<void>
  private onAuthSuccess?: () => void | Promise<void>
  private throttling?: ThrottlingState
  private nonBlockingCooldown = false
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
    this.headless = headless
    this.credentials = options.credentials
    this.interactiveAuth = options.interactiveAuth ?? false
    this.authTimeoutMs = options.authTimeoutMs ?? 300_000
    this.authPollIntervalMs = options.authPollIntervalMs ?? 1500
    this.onAuthPrompt = options.onAuthPrompt
    this.onAuthSuccess = options.onAuthSuccess
    this.nonBlockingCooldown = options.nonBlockingCooldown ?? false
    this.throttling = (options.throttle ?? DEFAULT_ENGINE_OPTIONS.throttle)
      ? { lastRequestAt: null, checkpointUntil: null, checkpointRemaining: 0 }
      : undefined

    const profileDir =
      options.profileDir === undefined
        ? Engine.defaultProfileDir(this.id, options.account ?? 'default')
        : options.profileDir

    await this.launchContext({
      headless,
      channel: options.channel,
      cdpUrl: options.cdpUrl,
      useNativeCdp: options.useNativeCdp,
      lockOwner: options.lockOwner ?? 'cli',
      width,
      height,
      args: options.args ?? [],
      proxy: options.proxy,
      profileDir
    })

    try {
      if (this.config.searchURL && this.config.searchURL !== 'about:blank') {
        await this.searcher.goto(this.config.searchURL, {
          referer: 'https://www.google.com/'
        })
      }
      this.dirty = false
    } catch (err) {
      await this.close().catch(() => {})
      throw err
    }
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
    const pollIntervalMs = options.pollIntervalMs ?? 1500

    await this.launchContext({
      headless: false,
      channel: options.channel,
      cdpUrl: options.cdpUrl,
      useNativeCdp: options.useNativeCdp,
      lockOwner: options.lockOwner ?? 'cli',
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
      if (options.waitForUserConfirmation === true) {
        if (options.onPrompt) {
          await options.onPrompt(
            `Complete login for ${this.id} in the open browser window, then confirm to save profile at ${profileDir}.`
          )
        } else {
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
          try {
            await rl.question(
              `\n[${this.id}] Complete login / 2FA in the browser window, then press ENTER to save session... `,
              { signal: AbortSignal.timeout(timeoutMs) }
            )
          } catch {
            // timed out or stdin closed
          } finally {
            rl.close()
          }
        }
        try {
          loggedIn = await this.searcher.isLoggedIn(page)
        } catch {
          loggedIn = false
        }
      } else {
        loggedIn = await this.pollUntilLoggedIn(page, {
          timeoutMs,
          pollIntervalMs,
          promptMessage: `[${this.id}] Complete login / 2FA in the open browser window (auto-detecting sign-in, timeout ${Math.ceil(timeoutMs / 1000)}s)...`,
          onPrompt: options.onPrompt
        })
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
    try {
      if (this.cdpAttached) {
        if (this.ownedNativeProcess && this.browser) {
          // Ask Chrome to exit cleanly via CDP so cookies/localStorage flush to `.profiles/<engine>/default`
          try {
            const cdp = await this.browser.newBrowserCDPSession()
            await cdp.send('Browser.close').catch(() => {})
          } catch {
            // fall back to process signal below
          }
        }
        if (this.browser) {
          await this.browser.close().catch(() => {})
          this.browser = null
        }
        if (this.ownedNativeProcess) {
          const proc = this.ownedNativeProcess
          this.ownedNativeProcess = null
          if (proc.exitCode === null && !proc.killed) {
            await Promise.race([
              new Promise<void>((resolve) => proc.once('exit', () => resolve())),
              delay(2500)
            ])
            if (proc.exitCode === null && !proc.killed) {
              try {
                proc.kill()
              } catch {
                // ignore already exited
              }
            }
          }
        }
        this.context = null
        this.cdpAttached = false
        this._page = null
        this.closed = true
        return
      }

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
    } finally {
      this.profileLock?.release()
      this.profileLock = null
    }
  }

  private async launchContext(opts: {
    headless: boolean
    channel?: BrowserChannel
    cdpUrl?: string
    useNativeCdp?: boolean
    lockOwner?: 'cli' | 'server'
    width: number
    height: number
    args: string[]
    proxy?: { server: string; username?: string; password?: string }
    profileDir: string | null
  }): Promise<void> {
    const envChannel = process.env.FLIGHTPLAN_BROWSER_CHANNEL?.trim().toLowerCase() as
      | BrowserChannel
      | undefined
    const requestedChannel = opts.channel ?? envChannel
    const playwrightChannel =
      requestedChannel && requestedChannel !== 'chromium' ? requestedChannel : undefined

    // 1. Explicit external CDP attach (`FLIGHTPLAN_CDP_URL` or `opts.cdpUrl`)
    const explicitCdpUrl = (opts.cdpUrl ?? process.env.FLIGHTPLAN_CDP_URL ?? '').trim()
    if (explicitCdpUrl) {
      this.browser = await chromium.connectOverCDP(explicitCdpUrl)
      this.cdpAttached = true
      this.ownedNativeProcess = null
      const contexts = this.browser.contexts()
      this.context = contexts[0] ?? (await this.browser.newContext())
      const pages = this.context.pages()
      this._page = pages[0] ?? (await this.context.newPage())
      this._page.setDefaultNavigationTimeout(this.timeoutMs)
      this._page.setDefaultTimeout(this.timeoutMs)
      return
    }

    if (opts.profileDir) {
      this.profileLock = acquireProfileLock(opts.profileDir, {
        source: opts.lockOwner ?? 'cli',
        engineId: this.id
      })
    }

    try {
      // 2. OOB Native Chrome/Edge spawn + loopback `connectOverCDP` for headed persistent profiles.
      // Launches real native Chrome with clean `--user-data-dir` + `--remote-debugging-port` (avoiding
      // Playwright's `--no-sandbox` / automation wrapper that triggers Akamai HTTP/2 resets on sign-in).
      const nativeCdpAllowed =
        !opts.headless &&
        Boolean(opts.profileDir) &&
        requestedChannel !== 'chromium' &&
        opts.useNativeCdp !== false &&
        process.env.FLIGHTPLAN_DISABLE_NATIVE_CDP !== '1'

      if (nativeCdpAllowed && opts.profileDir) {
        const nativeExecutable = findNativeBrowserExecutable(requestedChannel ?? 'chrome')
        if (nativeExecutable) {
          try {
            const launched = await launchNativeChromeForCdp({
              executablePath: nativeExecutable,
              profileDir: opts.profileDir,
              width: opts.width,
              height: opts.height,
              args: opts.args,
              proxyServer: opts.proxy?.server,
              initialUrl: 'about:blank'
            })
            try {
              this.browser = await chromium.connectOverCDP(launched.cdpEndpoint)
            } catch (connectErr) {
              if (launched.childProcess.exitCode === null && !launched.childProcess.killed) {
                try {
                  launched.childProcess.kill()
                } catch {
                  // ignore
                }
              }
              throw connectErr
            }
            this.cdpAttached = true
            this.ownedNativeProcess = launched.childProcess
            const contexts = this.browser.contexts()
            this.context = contexts[0] ?? (await this.browser.newContext())
            const pages = this.context.pages()
            this._page = pages[0] ?? (await this.context.newPage())
            this._page.setDefaultNavigationTimeout(this.timeoutMs)
            this._page.setDefaultTimeout(this.timeoutMs)
            return
          } catch (nativeErr) {
            if (nativeErr instanceof ProfileLockedError) {
              throw nativeErr
            }
            // Graceful fallback to Playwright persistent Chromium if native Chrome failed to boot
            const reason = nativeErr instanceof Error ? nativeErr.message : String(nativeErr)
            console.warn(
              `[${this.id}] Native Chrome CDP launch unavailable (${reason}); falling back to Playwright persistent context.`
            )
          }
        }
      }

      const launchWithChannel = async (channel?: string) => {
        if (opts.profileDir) {
          fs.mkdirSync(opts.profileDir, { recursive: true })
          this.context = await chromium.launchPersistentContext(opts.profileDir, {
            headless: opts.headless,
            ...(channel ? { channel } : {}),
            args: opts.args,
            viewport: { width: opts.width, height: opts.height },
            proxy: opts.proxy
          })
          const pages = this.context.pages()
          this._page = pages[0] ?? (await this.context.newPage())
        } else {
          this.browser = await chromium.launch({
            headless: opts.headless,
            ...(channel ? { channel } : {}),
            args: opts.args,
            proxy: opts.proxy
          })
          this.context = await this.browser.newContext({
            viewport: { width: opts.width, height: opts.height }
          })
          this._page = await this.context.newPage()
        }
      }

      try {
        try {
          await launchWithChannel(playwrightChannel)
        } catch (channelErr) {
          const channelMsg = channelErr instanceof Error ? channelErr.message : String(channelErr)
          const missingBrandChannel =
            playwrightChannel &&
            (channelMsg.includes('is not found') ||
              channelMsg.includes('not installed') ||
              channelMsg.includes("Executable doesn't exist"))
          if (!missingBrandChannel) {
            throw channelErr
          }
          await launchWithChannel(undefined)
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.includes("Executable doesn't exist") || msg.includes('playwright install')) {
          throw new Error(
            `Playwright Chromium binary not found. Run "npx playwright install chromium" and retry.\nOriginal error: ${msg}`
          )
        }
        throw err
      }

      this._page!.setDefaultNavigationTimeout(this.timeoutMs)
      this._page!.setDefaultTimeout(this.timeoutMs)
    } catch (err) {
      this.profileLock?.release()
      this.profileLock = null
      throw err
    }
  }

  private async pollUntilLoggedIn(
    page: Page,
    opts: {
      timeoutMs: number
      pollIntervalMs: number
      promptMessage: string
      onPrompt?: (message: string) => void | Promise<void>
      onSuccess?: () => void | Promise<void>
    }
  ): Promise<boolean> {
    if (opts.onPrompt) {
      await opts.onPrompt(opts.promptMessage)
    } else {
      console.log(opts.promptMessage)
    }

    const deadline = Date.now() + Math.max(0, opts.timeoutMs)
    while (Date.now() < deadline) {
      if (typeof page.isClosed === 'function' && page.isClosed()) {
        return false
      }
      try {
        if (await this.searcher.isLoggedIn(page)) {
          await delay(Math.min(opts.pollIntervalMs, 250))
          await opts.onSuccess?.()
          return true
        }
      } catch {
        // ignore transient navigation errors while user signs in
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await delay(Math.min(opts.pollIntervalMs, remaining))
    }

    return false
  }

  private async ensureLoggedIn(retries = 2): Promise<boolean> {
    const page = this._page!
    for (let attempt = 0; attempt <= retries; attempt++) {
      await this.reloadIfDirty()
      let ok = false
      try {
        ok = await this.searcher.isLoggedIn(page)
      } catch {
        ok = false
      }
      if (ok) {
        return true
      }

      if (this.credentials) {
        if (attempt === retries) {
          break
        }
        this.dirty = true
        await this.searcher.login(page, this.credentials)
        continue
      }

      break
    }

    if (this.interactiveAuth && !this.headless) {
      return this.pollUntilLoggedIn(page, {
        timeoutMs: this.authTimeoutMs,
        pollIntervalMs: this.authPollIntervalMs,
        promptMessage: `[${this.id}] Session not signed in — complete login / 2FA in the open browser window (waiting up to ${Math.ceil(this.authTimeoutMs / 1000)}s)...`,
        onPrompt: this.onAuthPrompt,
        onSuccess: this.onAuthSuccess
      })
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
        if (this.nonBlockingCooldown) {
          throw new BurstLimitError(
            this.id,
            this.config.throttling.requestsPerHour,
            new Date(this.throttling.checkpointUntil).toISOString()
          )
        }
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
