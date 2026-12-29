import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import type { Page } from 'playwright'

import { Engine, type BrowserChannel, type EngineInitOptions } from '../core/Engine.js'
import { PROFILE_OWNER_FILENAME } from '../core/nativeBrowser.js'
import type { Query, QueryParams } from '../core/Query.js'
import type { Results } from '../core/Results.js'
import {
  BlockedAccountError,
  BlockedAccessError,
  BotDetectedError,
  BurstLimitError,
  LoginFailedError
} from '../core/Searcher.js'
import { listEngineModules } from '../engines/index.js'
import { getEngineModule } from '../engines/registry.js'
import type {
  AccountState,
  AccountStatusSummary,
  AttentionReason,
  BurstQuotaStatus
} from '../types.js'
import { SystemNotifier } from './notifier.js'

export interface ManagedEngineHandle {
  readonly id: string
  readonly page: Page | null
  initialize(options?: EngineInitOptions): Promise<void>
  search(query: Query | QueryParams): Promise<Results>
  isLoggedIn(): Promise<boolean>
  gotoHomeOrSearch(): Promise<void>
  getQuotaStatus(now?: number): BurstQuotaStatus
  close(): Promise<void>
}

export type EngineFactory = (engineId: string) => ManagedEngineHandle

function createRealEngineHandle(engineId: string): ManagedEngineHandle {
  const engine = Engine.fromId(engineId)
  return {
    id: engine.id,
    get page() {
      return engine.page
    },
    async initialize(options?: EngineInitOptions) {
      await engine.initialize(options)
    },
    async search(query: Query | QueryParams) {
      return engine.search(query)
    },
    async isLoggedIn() {
      if (!engine.page) return false
      return engine.searcher.isLoggedIn(engine.page)
    },
    async gotoHomeOrSearch() {
      if (!engine.page) return
      const targetUrl = engine.config.searchURL || engine.config.homeURL
      if (targetUrl && targetUrl !== 'about:blank') {
        await engine.searcher.goto(targetUrl)
      }
    },
    getQuotaStatus(now = Date.now()) {
      return engine.searcher.getQuotaStatus(now)
    },
    async close() {
      await engine.close()
    }
  }
}

function hasSavedProfileFiles(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) return false
    const entries = fs.readdirSync(dirPath).filter((name) => name !== PROFILE_OWNER_FILENAME)
    return entries.length > 0
  } catch {
    return false
  }
}

function paceHintForEngine(engineId: string): string {
  const id = engineId.toUpperCase()
  if (id === 'CX') return '12–20s pace · 20/20m burst'
  if (id === 'NH') return '30–45s pace · 5/20m burst'
  if (id === 'AS') return '15–25s pace · 18/20m burst'
  if (id === 'AV') return '30–45s pace · 10/20m burst'
  if (id === 'BA') return '20–35s pace · 10/20m burst'
  return 'Paced live Chrome'
}

function defaultQuotaForEngine(engineId: string): BurstQuotaStatus {
  const id = engineId.toUpperCase()
  if (id === 'CX') {
    return {
      limit: 20,
      used: 0,
      remaining: 20,
      windowMs: 20 * 60 * 1000,
      resetAt: null,
      tabUpsellsUsed: 0,
      tabUpsellsLimit: 18
    }
  }
  if (id === 'NH') {
    return {
      limit: 5,
      used: 0,
      remaining: 5,
      windowMs: 20 * 60 * 1000,
      resetAt: null
    }
  }
  if (id === 'AS') {
    return {
      limit: 18,
      used: 0,
      remaining: 18,
      windowMs: 20 * 60 * 1000,
      resetAt: null,
      tabUpsellsUsed: 0,
      tabUpsellsLimit: 14
    }
  }
  if (id === 'AV' || id === 'BA') {
    return {
      limit: 10,
      used: 0,
      remaining: 10,
      windowMs: 20 * 60 * 1000,
      resetAt: null
    }
  }
  return {
    limit: 30,
    used: 0,
    remaining: 30,
    windowMs: 20 * 60 * 1000,
    resetAt: null
  }
}

interface EngineActorSlot {
  engine: string
  name: string
  profileDir: string
  handle: ManagedEngineHandle | null
  state: AccountState
  attentionReason: AttentionReason | null
  attentionMessage: string | null
  lastVerifiedAt: string | null
  cooldownUntil: string | null
  cooldownTimer: ReturnType<typeof setTimeout> | null
  loginPollTimer: ReturnType<typeof setInterval> | null
  loginPollDeadline: number
}

export interface AccountSessionManagerOptions {
  accountScope?: string
  profileDirResolver?: (engineId: string) => string
  channel?: BrowserChannel
  headless?: boolean
  notifier?: SystemNotifier
  engineFactory?: EngineFactory
  loginPollIntervalMs?: number
  loginTimeoutMs?: number
  blockedCooldownMs?: number
}

export class AccountSessionManager extends EventEmitter {
  private readonly slots = new Map<string, EngineActorSlot>()
  private readonly accountScope: string
  private readonly profileDirResolver: (engineId: string) => string
  private readonly channel: BrowserChannel
  private readonly headless: boolean
  private readonly notifier: SystemNotifier
  private readonly engineFactory: EngineFactory
  private readonly loginPollIntervalMs: number
  private readonly loginTimeoutMs: number
  private readonly blockedCooldownMs: number
  private closing = false

  constructor(options: AccountSessionManagerOptions = {}) {
    super()
    this.accountScope = options.accountScope ?? 'default'
    this.profileDirResolver =
      options.profileDirResolver ??
      ((engineId) => Engine.defaultProfileDir(engineId, this.accountScope))
    this.channel = options.channel ?? 'chrome'
    this.headless = options.headless ?? false
    this.notifier = options.notifier ?? new SystemNotifier()
    this.engineFactory = options.engineFactory ?? createRealEngineHandle
    this.loginPollIntervalMs = options.loginPollIntervalMs ?? 2000
    this.loginTimeoutMs = options.loginTimeoutMs ?? 5 * 60 * 1000
    this.blockedCooldownMs = options.blockedCooldownMs ?? 15 * 60 * 1000

    for (const mod of listEngineModules({ publicOnly: true })) {
      const id = mod.config.id.toUpperCase()
      const profileDir = this.profileDirResolver(id)
      const hasProfile = hasSavedProfileFiles(profileDir)
      this.slots.set(id, {
        engine: id,
        name: mod.config.name,
        profileDir,
        handle: null,
        state: !mod.config.loginRequired || hasProfile ? 'ready' : 'signed_out',
        attentionReason: null,
        attentionMessage: null,
        lastVerifiedAt: null,
        cooldownUntil: null,
        cooldownTimer: null,
        loginPollTimer: null,
        loginPollDeadline: 0
      })
    }
  }

  listStatuses(): AccountStatusSummary[] {
    return [...this.slots.values()].map((slot) => this.toSummary(slot))
  }

  getStatus(engineId: string): AccountStatusSummary {
    const slot = this.requireSlot(engineId)
    return this.toSummary(slot)
  }

  isEligibleForLiveSearch(engineId: string): { ok: boolean; reason?: string } {
    const slot = this.slots.get(engineId.trim().toUpperCase())
    if (!slot) {
      return { ok: false, reason: `Unknown program: ${engineId}` }
    }
    this.refreshExpiredCooldown(slot)
    if (slot.state === 'ready' || slot.state === 'busy') {
      return { ok: true }
    }
    if (slot.state === 'signing_in') {
      return { ok: false, reason: `${slot.engine} sign-in is still in progress in Chrome` }
    }
    if (slot.state === 'attention_needed') {
      return {
        ok: false,
        reason:
          slot.attentionMessage ??
          `${slot.engine} requires attention (${slot.attentionReason ?? 'paused'})`
      }
    }
    return { ok: false, reason: `${slot.engine} Chrome session is not signed in` }
  }

  /**
   * Opens or focuses the managed real Chrome window for interactive sign-in or manual verification.
   */
  async connect(engineId: string): Promise<AccountStatusSummary> {
    const slot = this.requireSlot(engineId)
    this.stopLoginPoll(slot)
    this.clearCooldownTimer(slot)

    const handle = await this.ensureHandleInitialized(slot)
    let loggedIn = false
    try {
      loggedIn = await handle.isLoggedIn()
    } catch {
      loggedIn = false
    }

    if (loggedIn) {
      slot.state = 'ready'
      slot.attentionReason = null
      slot.attentionMessage = null
      slot.cooldownUntil = null
      slot.lastVerifiedAt = new Date().toISOString()
      this.emitUpdated(slot)
      return this.toSummary(slot)
    }

    slot.state = 'signing_in'
    slot.attentionReason = null
    slot.attentionMessage = `Sign in to ${slot.name} in the open Chrome window`
    slot.cooldownUntil = null
    this.emitUpdated(slot)

    this.startLoginPoll(slot)
    return this.toSummary(slot)
  }

  /**
   * Re-verifies login/CAPTCHA clearance after user clicks "Mark Solved & Resume".
   */
  async resume(engineId: string): Promise<AccountStatusSummary> {
    const slot = this.requireSlot(engineId)
    this.stopLoginPoll(slot)
    this.clearCooldownTimer(slot)

    if (!slot.handle) {
      const mod = getEngineModule(slot.engine)
      if (!mod.config.loginRequired || hasSavedProfileFiles(slot.profileDir)) {
        slot.state = 'ready'
        slot.attentionReason = null
        slot.attentionMessage = null
        slot.cooldownUntil = null
        this.emitUpdated(slot)
        return this.toSummary(slot)
      }
      return this.connect(engineId)
    }

    let loggedIn = false
    try {
      loggedIn = await slot.handle.isLoggedIn()
    } catch {
      loggedIn = false
    }

    const mod = getEngineModule(slot.engine)
    if (!mod.config.loginRequired || loggedIn) {
      slot.state = 'ready'
      slot.attentionReason = null
      slot.attentionMessage = null
      slot.cooldownUntil = null
      slot.lastVerifiedAt = new Date().toISOString()
      this.emitUpdated(slot)
      return this.toSummary(slot)
    }

    slot.state = 'signing_in'
    slot.attentionReason = null
    slot.attentionMessage = `Still waiting for ${slot.name} sign-in in Chrome`
    this.emitUpdated(slot)
    this.startLoginPoll(slot)
    return this.toSummary(slot)
  }

  async disconnect(engineId: string): Promise<AccountStatusSummary> {
    const slot = this.requireSlot(engineId)
    this.stopLoginPoll(slot)
    this.clearCooldownTimer(slot)

    if (slot.handle) {
      const handle = slot.handle
      slot.handle = null
      await handle.close().catch(() => {})
    }

    const mod = getEngineModule(slot.engine)
    const hasProfile = hasSavedProfileFiles(slot.profileDir)
    slot.state = !mod.config.loginRequired || hasProfile ? 'ready' : 'signed_out'
    slot.attentionReason = null
    slot.attentionMessage = null
    slot.cooldownUntil = null
    this.emitUpdated(slot)
    return this.toSummary(slot)
  }

  async executeSearch(engineId: string, query: Query): Promise<Results> {
    const slot = this.requireSlot(engineId)
    this.refreshExpiredCooldown(slot)

    if (slot.state !== 'ready') {
      throw new Error(
        slot.attentionMessage ?? `${slot.engine} account is not ready (${slot.state})`
      )
    }

    const handle = await this.ensureHandleInitialized(slot)
    slot.state = 'busy'
    this.emitUpdated(slot)

    try {
      const results = await handle.search(query)
      if (!results.ok && results.error) {
        await this.handleSearchError(slot, results.error)
        return results
      }

      slot.state = 'ready'
      slot.attentionReason = null
      slot.attentionMessage = null
      slot.lastVerifiedAt = new Date().toISOString()
      this.emitUpdated(slot)
      return results
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      await this.handleSearchError(slot, error)
      throw error
    }
  }

  async closeAll(): Promise<void> {
    this.closing = true
    const closes: Promise<void>[] = []
    for (const slot of this.slots.values()) {
      this.stopLoginPoll(slot)
      this.clearCooldownTimer(slot)
      if (slot.handle) {
        const h = slot.handle
        slot.handle = null
        closes.push(h.close().catch(() => {}))
      }
    }
    await Promise.allSettled(closes)
  }

  private async ensureHandleInitialized(slot: EngineActorSlot): Promise<ManagedEngineHandle> {
    if (slot.handle) {
      return slot.handle
    }
    const handle = this.engineFactory(slot.engine)
    await handle.initialize({
      account: this.accountScope,
      profileDir: slot.profileDir,
      headless: this.headless,
      channel: this.channel,
      lockOwner: 'server',
      nonBlockingCooldown: true,
      throttle: true
    })
    slot.handle = handle
    return handle
  }

  private async handleSearchError(slot: EngineActorSlot, err: Error): Promise<void> {
    if (err instanceof BotDetectedError) {
      await this.transitionToAttention(
        slot,
        'captcha',
        `${slot.name} (${slot.engine}) triggered a CAPTCHA / bot challenge. Solve it in the open Chrome window, then click Resume.`,
        null
      )
      return
    }

    if (err instanceof LoginFailedError) {
      await this.transitionToAttention(
        slot,
        'session_expired',
        `${slot.name} (${slot.engine}) session expired. Sign back in inside the open Chrome window, then click Resume.`,
        null
      )
      return
    }

    if (err instanceof BurstLimitError) {
      await this.transitionToAttention(
        slot,
        'cooldown',
        `${slot.name} (${slot.engine}) reached its safe rolling burst limit (${err.limit} queries). Cooling down until ${new Date(err.resetAt).toLocaleTimeString()}.`,
        err.resetAt
      )
      return
    }

    if (err instanceof BlockedAccessError || err instanceof BlockedAccountError) {
      const resetIso = new Date(Date.now() + this.blockedCooldownMs).toISOString()
      await this.transitionToAttention(
        slot,
        'blocked',
        `${slot.name} (${slot.engine}) returned a rate-limit / WAF block. Paused until ${new Date(resetIso).toLocaleTimeString()}.`,
        resetIso
      )
      return
    }

    // Non-auth/non-CAPTCHA error (e.g. invalid route/date): return engine to ready state
    slot.state = 'ready'
    this.emitUpdated(slot)
  }

  private async transitionToAttention(
    slot: EngineActorSlot,
    reason: AttentionReason,
    message: string,
    cooldownUntil: string | null
  ): Promise<void> {
    this.clearCooldownTimer(slot)
    slot.state = 'attention_needed'
    slot.attentionReason = reason
    slot.attentionMessage = message
    slot.cooldownUntil = cooldownUntil

    if (cooldownUntil) {
      const delayMs = Math.max(500, new Date(cooldownUntil).getTime() - Date.now())
      slot.cooldownTimer = setTimeout(() => {
        slot.cooldownTimer = null
        if (slot.state === 'attention_needed' && slot.attentionReason === reason) {
          slot.state = 'ready'
          slot.attentionReason = null
          slot.attentionMessage = null
          slot.cooldownUntil = null
          this.emitUpdated(slot)
        }
      }, delayMs)
      slot.cooldownTimer.unref?.()
    }

    const summary = this.toSummary(slot)
    const title = `Flightplan · ${slot.name} (${slot.engine}) Needs Attention`
    this.emit('account.updated', summary)
    this.emit('account.attention', { account: summary, title, message })

    await this.notifier.notify({
      title,
      message,
      engine: slot.engine,
      reason
    })
  }

  private startLoginPoll(slot: EngineActorSlot): void {
    this.stopLoginPoll(slot)
    slot.loginPollDeadline = Date.now() + this.loginTimeoutMs
    slot.loginPollTimer = setInterval(async () => {
      if (this.closing || !slot.handle || slot.state !== 'signing_in') {
        this.stopLoginPoll(slot)
        return
      }
      if (Date.now() > slot.loginPollDeadline) {
        this.stopLoginPoll(slot)
        slot.state = 'signed_out'
        slot.attentionMessage = `${slot.name} sign-in timed out; click Sign in Chrome when ready`
        this.emitUpdated(slot)
        return
      }
      try {
        if (await slot.handle.isLoggedIn()) {
          this.stopLoginPoll(slot)
          slot.state = 'ready'
          slot.attentionReason = null
          slot.attentionMessage = null
          slot.lastVerifiedAt = new Date().toISOString()
          this.emitUpdated(slot)
        }
      } catch {
        // ignore transient navigation errors while user signs in
      }
    }, this.loginPollIntervalMs)
    slot.loginPollTimer.unref?.()
  }

  private stopLoginPoll(slot: EngineActorSlot): void {
    if (slot.loginPollTimer) {
      clearInterval(slot.loginPollTimer)
      slot.loginPollTimer = null
    }
  }

  private clearCooldownTimer(slot: EngineActorSlot): void {
    if (slot.cooldownTimer) {
      clearTimeout(slot.cooldownTimer)
      slot.cooldownTimer = null
    }
  }

  private refreshExpiredCooldown(slot: EngineActorSlot): void {
    if (
      slot.state === 'attention_needed' &&
      slot.cooldownUntil &&
      new Date(slot.cooldownUntil).getTime() <= Date.now()
    ) {
      this.clearCooldownTimer(slot)
      slot.state = 'ready'
      slot.attentionReason = null
      slot.attentionMessage = null
      slot.cooldownUntil = null
    }
  }

  private requireSlot(engineId: string): EngineActorSlot {
    const upper = engineId.trim().toUpperCase()
    const slot = this.slots.get(upper)
    if (!slot) {
      throw new Error(`Unknown engine: ${engineId}`)
    }
    return slot
  }

  private emitUpdated(slot: EngineActorSlot): void {
    this.emit('account.updated', this.toSummary(slot))
  }

  private toSummary(slot: EngineActorSlot): AccountStatusSummary {
    this.refreshExpiredCooldown(slot)
    const hasProfile = Boolean(slot.handle) || hasSavedProfileFiles(slot.profileDir)
    const quota = slot.handle ? slot.handle.getQuotaStatus() : defaultQuotaForEngine(slot.engine)

    return {
      engine: slot.engine,
      name: slot.name,
      state: slot.state,
      attentionReason: slot.attentionReason,
      attentionMessage: slot.attentionMessage,
      hasProfileOnDisk: hasProfile,
      browserOpen: Boolean(slot.handle),
      lastVerifiedAt: slot.lastVerifiedAt,
      cooldownUntil: slot.cooldownUntil,
      quota,
      paceHint: paceHintForEngine(slot.engine)
    }
  }
}
