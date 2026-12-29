import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bell,
  BellOff,
  Bookmark,
  ChevronDown,
  Compass,
  Loader2,
  LogIn,
  Power,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  VolumeX,
  X
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { connectAccount, disconnectAccount, resumeAccount } from '../api'
import { getEngineTheme } from '../lib/engineTheme'
import type { AccountStatusSummary, AppConfig, DbStats } from '../types'

interface TopAccountBarProps {
  accounts: AccountStatusSummary[]
  config: AppConfig | null
  stats: DbStats | null
  streamConnected: boolean
  liveMutedByEngine: Record<string, boolean>
  onToggleLiveMute: (engine: string) => void
  onAccountChange: (account: AccountStatusSummary) => void
  notificationPermission: NotificationPermission
  onRequestNotifications: () => void
  scratchpadPrimaryCount: number
  scratchpadTotalCount: number
  scratchpadOpen: boolean
  onToggleScratchpad: () => void
  onMoveProgram?: (engine: string, direction: 'up' | 'down') => void
  hasCustomProgramOrder?: boolean
  onResetProgramOrder?: () => void
  onOpenTransferModal?: () => void
}

function describeAccountState(
  acc: AccountStatusSummary,
  muted: boolean
): { dotClass: string; shortState: string; detailState: string } {
  if (acc.state === 'busy') {
    return {
      dotClass: 'bg-sky-400 animate-pulse',
      shortState: 'Searching',
      detailState: `Searching (${acc.quota.remaining}/${acc.quota.limit} left)`
    }
  }
  if (acc.state === 'attention_needed') {
    const label =
      acc.attentionReason === 'captcha'
        ? 'CAPTCHA'
        : acc.attentionReason === 'cooldown'
          ? 'Cooldown'
          : acc.attentionReason === 'session_expired'
            ? 'Expired'
            : 'Paused'
    return {
      dotClass: 'bg-amber-400',
      shortState: label,
      detailState: label
    }
  }
  if (acc.state === 'signing_in') {
    return {
      dotClass: 'bg-amber-400 animate-pulse',
      shortState: 'Signing in',
      detailState: 'Signing in via Chrome...'
    }
  }
  if (acc.state === 'ready') {
    if (muted) {
      return {
        dotClass: 'bg-slate-400',
        shortState: 'Muted',
        detailState: `Live Muted (${acc.quota.remaining}/${acc.quota.limit})`
      }
    }
    return {
      dotClass: 'bg-emerald-400',
      shortState: `${acc.quota.remaining}/${acc.quota.limit}`,
      detailState: `Ready (${acc.quota.remaining}/${acc.quota.limit} burst left)`
    }
  }
  return {
    dotClass: 'bg-slate-600',
    shortState: 'Signed out',
    detailState: 'Not Signed In (cache only)'
  }
}

export function TopAccountBar({
  accounts,
  config,
  stats,
  streamConnected,
  liveMutedByEngine,
  onToggleLiveMute,
  onAccountChange,
  notificationPermission,
  onRequestNotifications,
  scratchpadPrimaryCount,
  scratchpadTotalCount,
  scratchpadOpen,
  onToggleScratchpad,
  onMoveProgram,
  hasCustomProgramOrder = false,
  onResetProgramOrder,
  onOpenTransferModal
}: TopAccountBarProps) {
  const [busyEngine, setBusyEngine] = useState<string | null>(null)
  const [hubOpen, setHubOpen] = useState(false)
  const hubContainerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!hubOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHubOpen(false)
    }
    const onMouseDown = (e: MouseEvent) => {
      if (hubContainerRef.current && !hubContainerRef.current.contains(e.target as Node)) {
        setHubOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [hubOpen])

  const handleConnect = async (engine: string) => {
    setBusyEngine(engine)
    try {
      const res = await connectAccount(engine)
      onAccountChange(res.account)
    } catch {
      // surfaced in status banner
    } finally {
      setBusyEngine(null)
    }
  }

  const handleResume = async (engine: string) => {
    setBusyEngine(engine)
    try {
      const res = await resumeAccount(engine)
      onAccountChange(res.account)
    } catch {
      // ignore
    } finally {
      setBusyEngine(null)
    }
  }

  const handleDisconnect = async (engine: string) => {
    setBusyEngine(engine)
    try {
      const res = await disconnectAccount(engine)
      onAccountChange(res.account)
    } catch {
      // ignore
    } finally {
      setBusyEngine(null)
    }
  }

  const liveReadyCount = accounts.filter(
    (a) => (a.state === 'ready' || a.state === 'busy') && !liveMutedByEngine[a.engine]
  ).length
  const busyAccounts = accounts.filter((a) => a.state === 'busy')
  const attentionAccounts = accounts.filter((a) => a.state === 'attention_needed')
  const allLiveMuted =
    accounts.length > 0 && accounts.every((a) => Boolean(liveMutedByEngine[a.engine]))

  const handleBulkMuteToggle = () => {
    for (const acc of accounts) {
      const isMuted = Boolean(liveMutedByEngine[acc.engine])
      if (allLiveMuted && isMuted) {
        onToggleLiveMute(acc.engine)
      } else if (!allLiveMuted && !isMuted) {
        onToggleLiveMute(acc.engine)
      }
    }
  }

  // Cap inline desktop preview dots at 4 so 8-15+ future programs never widen or wrap the sticky bar
  const previewAccounts = accounts.slice(0, 4)
  const extraAccountCount = Math.max(0, accounts.length - previewAccounts.length)

  return (
    <header className="border-b border-slate-800/80 bg-slate-950/95 backdrop-blur sticky top-0 z-30">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 h-13 flex items-center justify-between gap-2 flex-nowrap">
        {/* Left: Compact Brand + Stream Dot (+ Desktop-only Cache Subtitle) */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400 shrink-0">
            <Compass className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="text-sm sm:text-base font-semibold tracking-tight text-slate-100 leading-none truncate">
                Flightplan<span className="hidden sm:inline"> OTA</span>
              </h1>
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium border shrink-0 ${
                  streamConnected
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-slate-700 bg-slate-800 text-slate-400'
                }`}
                title={
                  streamConnected
                    ? 'Real-time SSE stream connected'
                    : 'Offline SQLite cache mode'
                }
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    streamConnected ? 'bg-emerald-400' : 'bg-slate-500'
                  }`}
                />
                <span className="hidden md:inline">
                  {streamConnected ? 'Live' : 'Offline'}
                </span>
              </span>
            </div>
            {stats && (
              <p className="hidden lg:block text-[11px] text-slate-400 mt-0.5 truncate">
                Cache: <strong className="text-slate-200">{stats.totalAwards}</strong> itineraries ·{' '}
                <strong className="text-slate-200">{stats.totalOffers}</strong> offers
              </p>
            )}
          </div>
        </div>

        {/* Right: O(1) Single-Row Controls (Programs Hub Trigger + Scratchpad + Alerts) */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0" ref={hubContainerRef}>
          {/* Unified Programs & Live Sessions Hub Trigger */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setHubOpen((v) => !v)}
              aria-expanded={hubOpen}
              aria-label="Manage airline program sessions and live quotas"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                hubOpen
                  ? 'border-sky-500/70 bg-sky-500/20 text-sky-100'
                  : attentionAccounts.length > 0
                    ? 'border-amber-500/50 bg-amber-950/40 text-amber-200 hover:bg-amber-950/60'
                    : busyAccounts.length > 0
                      ? 'border-sky-500/50 bg-sky-950/40 text-sky-200'
                      : 'border-slate-800 bg-slate-900/90 hover:bg-slate-800 text-slate-200'
              }`}
            >
              {busyAccounts.length > 0 ? (
                <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
              ) : attentionAccounts.length > 0 ? (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : (
                <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400 sm:hidden shrink-0" />
              )}

              {/* Up to 4 compact mini-chips on md+ screens; never wraps */}
              <div className="hidden md:flex items-center gap-1">
                {previewAccounts.map((acc) => {
                  const muted = Boolean(liveMutedByEngine[acc.engine])
                  const { dotClass } = describeAccountState(acc, muted)
                  return (
                    <span
                      key={acc.engine}
                      className="inline-flex items-center gap-1 rounded bg-slate-950/80 border border-slate-800 px-1.5 py-0.5 text-[10px] font-mono font-bold text-slate-200"
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                      {acc.engine}
                    </span>
                  )
                })}
                {extraAccountCount > 0 && (
                  <span className="text-[10px] font-mono text-slate-400">
                    +{extraAccountCount}
                  </span>
                )}
              </div>

              <span className="font-semibold whitespace-nowrap">
                {busyAccounts.length > 0
                  ? `Searching (${busyAccounts.length})`
                  : attentionAccounts.length > 0
                    ? `${attentionAccounts.length} Alert`
                    : `${liveReadyCount}/${accounts.length} Live`}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                  hubOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {/* Mobile Bottom Sheet (< sm) / Desktop Anchored Popover (sm:+) */}
            {hubOpen && (
              <>
                <div
                  className="fixed inset-0 z-40 bg-slate-950/60 backdrop-blur-xs sm:hidden"
                  onClick={() => setHubOpen(false)}
                />
                <div className="fixed inset-x-3 bottom-3 z-50 sm:absolute sm:inset-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[430px] rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl overflow-hidden">
                  {/* Hub Header */}
                  <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-slate-100 flex items-center gap-2">
                        <span>Airline Programs &amp; Live Quotas</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 font-mono text-[10px] text-slate-300">
                          {liveReadyCount}/{accounts.length} active
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {stats
                          ? `SQLite cache: ${stats.totalAwards} itineraries · ${stats.totalOffers} offers`
                          : 'Manage Chrome sign-ins, burst quotas, and live mute locks'}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {onOpenTransferModal && (
                        <button
                          type="button"
                          onClick={() => {
                            setHubOpen(false)
                            onOpenTransferModal()
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 px-2 py-1 text-[11px] font-medium text-sky-200 transition cursor-pointer"
                          title="Import or export Flightplan JSON bundles, CSV, or raw airline captures"
                        >
                          <ArrowUpDown className="w-3 h-3" />
                          <span>Import/Export</span>
                        </button>
                      )}
                      {accounts.length > 1 && (
                        <button
                          type="button"
                          onClick={handleBulkMuteToggle}
                          className="rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-300 transition cursor-pointer"
                        >
                          {allLiveMuted ? 'Unmute All' : 'Mute All'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setHubOpen(false)}
                        aria-label="Close programs menu"
                        className="rounded-lg p-1 text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {onMoveProgram && accounts.length > 1 && (
                    <div className="px-4 py-1.5 border-b border-slate-800/80 bg-slate-950/60 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                      <span>Use ↑ / ↓ to customize search &amp; display order</span>
                      {hasCustomProgramOrder && onResetProgramOrder && (
                        <button
                          type="button"
                          onClick={onResetProgramOrder}
                          className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200 font-medium cursor-pointer"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          Reset
                        </button>
                      )}
                    </div>
                  )}

                  {/* Scrollable Program Rows (scales cleanly to 10-15+ airlines) */}
                  <div className="max-h-[62vh] sm:max-h-[420px] overflow-y-auto divide-y divide-slate-800/80">
                    {accounts.map((acc, index) => {
                      const muted = Boolean(liveMutedByEngine[acc.engine])
                      const isActionLoading = busyEngine === acc.engine
                      const theme = getEngineTheme(acc.engine, config?.engines)
                      const { dotClass, detailState } = describeAccountState(acc, muted)
                      const quotaPct =
                        acc.quota.limit > 0
                          ? Math.max(
                              0,
                              Math.min(100, Math.round((acc.quota.remaining / acc.quota.limit) * 100))
                            )
                          : 0

                      return (
                        <div key={acc.engine} className="px-4 py-3 space-y-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {onMoveProgram && accounts.length > 1 && (
                                <div className="inline-flex items-center rounded border border-slate-800 bg-slate-950 p-0.5 shrink-0">
                                  <button
                                    type="button"
                                    disabled={index === 0}
                                    onClick={() => onMoveProgram(acc.engine, 'up')}
                                    aria-label={`Move ${acc.engine} up in program order`}
                                    title="Move up"
                                    className="p-0.5 text-slate-400 hover:text-slate-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                  >
                                    <ArrowUp className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={index === accounts.length - 1}
                                    onClick={() => onMoveProgram(acc.engine, 'down')}
                                    aria-label={`Move ${acc.engine} down in program order`}
                                    title="Move down"
                                    className="p-0.5 text-slate-400 hover:text-slate-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                  >
                                    <ArrowDown className="w-3 h-3" />
                                  </button>
                                </div>
                              )}
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${theme.badge}`}
                              >
                                {acc.engine}
                              </span>
                              <span className="font-semibold text-slate-100 truncate">
                                {acc.name}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className={`w-2 h-2 rounded-full ${dotClass}`} />
                              <span className="text-[11px] font-medium text-slate-200">
                                {detailState}
                              </span>
                            </div>
                          </div>

                          {/* Quota Bar + Pace Hint + Action Buttons */}
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <div className="w-16 h-1.5 rounded-full bg-slate-950 border border-slate-800 overflow-hidden shrink-0">
                                <div
                                  className={`h-full ${
                                    muted
                                      ? 'bg-slate-600'
                                      : quotaPct > 30
                                        ? 'bg-emerald-400'
                                        : 'bg-amber-400'
                                  }`}
                                  style={{ width: `${quotaPct}%` }}
                                />
                              </div>
                              <span className="text-[11px] text-slate-400 truncate">
                                {acc.paceHint}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {(acc.state === 'signed_out' || acc.state === 'uninitialized') && (
                                <button
                                  type="button"
                                  disabled={isActionLoading}
                                  onClick={() => handleConnect(acc.engine)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 px-2 py-1 text-[11px] font-medium text-sky-200 transition cursor-pointer disabled:opacity-50"
                                >
                                  {isActionLoading ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <LogIn className="w-3 h-3" />
                                  )}
                                  Sign in Chrome
                                </button>
                              )}

                              {acc.state === 'signing_in' && (
                                <button
                                  type="button"
                                  disabled={isActionLoading}
                                  onClick={() => handleResume(acc.engine)}
                                  className="rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 px-2 py-1 text-[11px] font-medium text-amber-200 transition cursor-pointer"
                                >
                                  Verify
                                </button>
                              )}

                              {acc.state === 'attention_needed' && (
                                <button
                                  type="button"
                                  disabled={isActionLoading}
                                  onClick={() => handleResume(acc.engine)}
                                  className="rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 px-2 py-1 text-[11px] font-medium text-amber-200 transition cursor-pointer"
                                >
                                  Resume
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => onToggleLiveMute(acc.engine)}
                                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium border transition cursor-pointer ${
                                  muted
                                    ? 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
                                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                }`}
                              >
                                {muted ? (
                                  <VolumeX className="w-3 h-3" />
                                ) : (
                                  <Radio className="w-3 h-3" />
                                )}
                                {muted ? 'Muted' : 'Live ON'}
                              </button>

                              {acc.browserOpen && acc.state !== 'busy' && (
                                <button
                                  type="button"
                                  disabled={isActionLoading}
                                  onClick={() => handleDisconnect(acc.engine)}
                                  className="rounded-lg border border-slate-800 bg-slate-950 p-1 text-slate-400 hover:text-rose-300 transition cursor-pointer"
                                  title={`Close warm ${acc.engine} Chrome window`}
                                >
                                  <Power className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Compact Scratchpad Trigger */}
          <button
            type="button"
            onClick={onToggleScratchpad}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 sm:px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              scratchpadOpen
                ? 'border-sky-500/70 bg-sky-500/20 text-sky-200'
                : scratchpadTotalCount > 0
                  ? 'border-sky-500/40 bg-slate-900 hover:bg-slate-800 text-sky-200'
                  : 'border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-300'
            }`}
            title="Open Redemption Scratchpad (saved flight candidates & points totals)"
          >
            <Bookmark className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="hidden sm:inline">Scratchpad</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-950/80 border border-slate-800 font-mono text-[10px]">
              {scratchpadPrimaryCount}/{scratchpadTotalCount}
            </span>
          </button>

          {/* Compact Alerts Icon Button */}
          {typeof Notification !== 'undefined' && notificationPermission !== 'granted' && (
            <button
              type="button"
              onClick={onRequestNotifications}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 px-2 py-1.5 text-xs text-slate-300 transition cursor-pointer"
              title="Enable browser notifications when CAPTCHA or cooldown triggers"
              aria-label="Enable Alerts"
            >
              {notificationPermission === 'denied' ? (
                <BellOff className="w-3.5 h-3.5 text-slate-500" />
              ) : (
                <Bell className="w-3.5 h-3.5 text-sky-400" />
              )}
              <span className="hidden xl:inline">
                {notificationPermission === 'denied' ? 'Blocked' : 'Alerts'}
              </span>
            </button>
          )}
        </div>
      </div>
    </header>
  )
}
