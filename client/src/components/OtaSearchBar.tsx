import {
  AlertTriangle,
  ArrowLeftRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ListFilter,
  Loader2,
  Play,
  Square,
  Zap
} from 'lucide-react'
import { useState } from 'react'

import { getEngineTheme } from '../lib/engineTheme'
import { addDaysIso, CABIN_LABELS, diffDaysIso, MAX_SCAN_RANGE_DAYS } from '../lib/ota'
import type {
  AccountStatusSummary,
  AppConfig,
  Cabin,
  DbStats,
  EngineConfigSummary,
  LiveBatchPlanPreview,
  LiveSearchJob,
  OtaViewMode,
  RouteStatRow,
  ScanRangeSpanPreset,
  SearchFilters
} from '../types'
import { MultiAirportChipInput } from './MultiAirportChipInput'

interface OtaSearchBarProps {
  filters: SearchFilters
  scanStartDate: string
  scanEndDate: string
  rangeClampedNotice?: boolean
  forceRefresh: boolean
  livePlan: LiveBatchPlanPreview | null
  primaryCabin: Cabin
  viewMode: OtaViewMode
  config: AppConfig | null
  orderedEngines?: EngineConfigSummary[]
  stats: DbStats | null
  accounts: AccountStatusSummary[]
  liveMutedByEngine: Record<string, boolean>
  activeJobs: LiveSearchJob[]
  onUpdateFilters: (patch: Partial<SearchFilters>) => void
  onSelectScanStartDate: (nextStart: string) => void
  onSelectScanEndDate: (nextEnd: string) => void
  onShiftScanRange: (deltaDays: number) => void
  onSelectScanSpanPreset: (days: ScanRangeSpanPreset) => void
  onToggleForceRefresh: (force: boolean) => void
  onSelectPrimaryCabin: (cabin: Cabin) => void
  onSwapRoute: () => void
  onSelectViewMode: (mode: OtaViewMode) => void
  onFetchLiveWindow: () => void
  onContinueJob: (jobId: string) => void
  onCancelJob: (jobId: string) => void
  onSelectCachedRoute: (route: RouteStatRow) => void
}

const PRIMARY_CABIN_OPTIONS: Cabin[] = ['economy', 'premium', 'business', 'first']
const SCAN_SPAN_PRESETS: Array<{ value: ScanRangeSpanPreset; label: string }> = [
  { value: 1, label: '1d' },
  { value: 3, label: '3d' },
  { value: 5, label: '5d' },
  { value: 7, label: '7d' },
  { value: 14, label: '14d' }
]

export function OtaSearchBar({
  filters,
  scanStartDate,
  scanEndDate,
  rangeClampedNotice = false,
  forceRefresh,
  livePlan,
  primaryCabin,
  viewMode,
  config,
  orderedEngines,
  stats,
  accounts,
  liveMutedByEngine,
  activeJobs,
  onUpdateFilters,
  onSelectScanStartDate,
  onSelectScanEndDate,
  onShiftScanRange,
  onSelectScanSpanPreset,
  onToggleForceRefresh,
  onSelectPrimaryCabin,
  onSwapRoute,
  onSelectViewMode,
  onFetchLiveWindow,
  onContinueJob,
  onCancelJob,
  onSelectCachedRoute
}: OtaSearchBarProps) {
  const [confirmingLargeBatch, setConfirmingLargeBatch] = useState(false)

  const engineList = orderedEngines ?? config?.engines ?? []
  const freshnessTtlHours = config?.defaults?.search.freshnessTtlHours ?? 6
  const scanDayCount = Math.max(1, diffDaysIso(scanStartDate, scanEndDate) + 1)
  const maxEndForStart = addDaysIso(scanStartDate, MAX_SCAN_RANGE_DAYS - 1)
  const allEngineIds = engineList.map((e) => e.id.toUpperCase())
  const activeEngineIds =
    filters.selectedEngines.length > 0
      ? filters.selectedEngines.map((e) => e.toUpperCase())
      : allEngineIds

  const fromCities =
    filters.fromCities && filters.fromCities.length > 0 ? filters.fromCities : [filters.fromCity]
  const toCities =
    filters.toCities && filters.toCities.length > 0 ? filters.toCities : [filters.toCity]

  const toggleProgram = (engineId: string) => {
    const upper = engineId.toUpperCase()
    const currentlyActive = new Set(activeEngineIds)
    if (currentlyActive.has(upper)) {
      if (currentlyActive.size <= 1) return
      currentlyActive.delete(upper)
    } else {
      currentlyActive.add(upper)
    }
    const next = allEngineIds.filter((id) => currentlyActive.has(id))
    onUpdateFilters({
      selectedEngines: next.length === allEngineIds.length ? [] : next
    })
  }

  const runnableLiveEngines = activeEngineIds.filter((eng) => {
    if (liveMutedByEngine[eng]) return false
    const acc = accounts.find((a) => a.engine === eng)
    return acc?.state === 'ready' || acc?.state === 'busy'
  })

  const eligiblePlans = (livePlan?.engines ?? []).filter((e) => e.eligible)
  const maxRunNow = eligiblePlans.reduce((m, e) => Math.max(m, e.willRunNow), 0)
  const totalSkippedFresh = eligiblePlans.reduce((m, e) => Math.max(m, e.skippedFreshCached), 0)
  const compressedHints = [
    ...new Set(eligiblePlans.flatMap((e) => e.compressedMetros))
  ]

  const handleClickFetchLive = () => {
    if (runnableLiveEngines.length === 0) return
    if (livePlan?.requiresConfirmation && !confirmingLargeBatch) {
      setConfirmingLargeBatch(true)
      return
    }
    setConfirmingLargeBatch(false)
    onFetchLiveWindow()
  }

  const activeJob = activeJobs[0] ?? null
  const pausedTasksCount =
    activeJob?.tasks.filter((t) => t.status === 'paused_cooldown').length ?? 0
  const canContinuePaused =
    Boolean(activeJob) &&
    pausedTasksCount > 0 &&
    activeJob.tasks.some(
      (t) =>
        t.status === 'paused_cooldown' &&
        accounts.some((a) => a.engine === t.engine && a.state === 'ready' && a.quota.remaining > 0)
    )

  const allSameSingleAirport =
    fromCities.length === 1 &&
    toCities.length === 1 &&
    fromCities[0].toUpperCase() === toCities[0].toUpperCase()

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3.5 shadow-lg">
      {/* Top Row: Program Toggles (single-line swipeable on mobile, wrap on desktop) + Dual-View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 overflow-x-auto max-w-full pb-0.5 sm:pb-0 sm:flex-wrap">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 shrink-0">
            Programs:
          </span>
          {engineList.map((eng) => {
            const id = eng.id.toUpperCase()
            const enabled = activeEngineIds.includes(id)
            const theme = getEngineTheme(id, config?.engines)
            const acc = accounts.find((a) => a.engine === id)
            const isMuted = Boolean(liveMutedByEngine[id])
            return (
              <button
                key={id}
                type="button"
                onClick={() => toggleProgram(id)}
                aria-pressed={enabled}
                title={`${id} · ${eng.name}`}
                className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg border px-2 sm:px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  enabled
                    ? theme.buttonActive
                    : 'border-slate-800 bg-slate-950/60 text-slate-500 hover:text-slate-300'
                }`}
              >
                <span className={`w-2 h-2 rounded-sm ${enabled ? theme.swatch : 'bg-slate-700'}`} />
                <span className="font-semibold sm:font-medium">
                  {id}
                  <span className="hidden sm:inline"> · {eng.name}</span>
                </span>
                {enabled && (isMuted || (acc && acc.state !== 'ready' && acc.state !== 'busy')) && (
                  <span className="hidden md:inline text-[10px] opacity-75">(cache)</span>
                )}
              </button>
            )
          })}
        </div>

        <div
          className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs"
          role="tablist"
          aria-label="Search view mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'list'}
            onClick={() => onSelectViewMode('list')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition cursor-pointer ${
              viewMode === 'list'
                ? 'bg-sky-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-slate-100'
            }`}
          >
            <ListFilter className="w-3.5 h-3.5" />
            Flight List
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'calendar'}
            onClick={() => onSelectViewMode('calendar')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition cursor-pointer ${
              viewMode === 'calendar'
                ? 'bg-sky-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-slate-100'
            }`}
          >
            <CalendarDays className="w-3.5 h-3.5" />
            12-Month Calendar
          </button>
        </div>
      </div>

      {/* Row 2: Multi-Chip Origins (1..4) + Swap + Multi-Chip Destinations (1..4) */}
      <div className="flex flex-col md:flex-row items-stretch md:items-end gap-2">
        <MultiAirportChipInput
          id="ota-origins"
          label="From (1–4 Origins / City Presets)"
          values={fromCities}
          maxChips={4}
          onChange={(next) => {
            setConfirmingLargeBatch(false)
            onUpdateFilters({ fromCities: next })
          }}
        />

        <button
          type="button"
          onClick={() => {
            setConfirmingLargeBatch(false)
            onSwapRoute()
          }}
          title="Swap all Origins and Destinations for return leg hunting"
          aria-label="Swap Origins and Destinations"
          className="h-[40px] px-3 shrink-0 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 hover:border-sky-500/60 flex items-center justify-center gap-1 text-xs font-medium text-slate-300 hover:text-sky-300 transition cursor-pointer"
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
          <span className="md:hidden">Swap Origins &amp; Destinations</span>
        </button>

        <MultiAirportChipInput
          id="ota-destinations"
          label="To (1–4 Destinations / City Presets)"
          values={toCities}
          maxChips={4}
          hintBadge={
            compressedHints.length > 0
              ? `Live compresses → ${compressedHints.join(', ')}`
              : null
          }
          onChange={(next) => {
            setConfirmingLargeBatch(false)
            onUpdateFilters({ toCities: next })
          }}
        />
      </div>

      {/* Row 3: Target Scan Range (Start -> End) + Cabin (Lowest First) + Pax + Smart Delta Fetch Live CTA */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end pt-2 border-t border-slate-800/70">
        {/* Target Scan Range (Start -> End + Quick Span Presets) */}
        <div className="lg:col-span-6 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5">
              <label
                htmlFor="ota-scan-start"
                className="text-[11px] font-medium uppercase tracking-wider text-slate-400"
              >
                Target Scan Range
              </label>
              <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[10px] font-mono font-semibold text-sky-200">
                {scanDayCount} {scanDayCount === 1 ? 'day' : 'days'}
              </span>
              {rangeClampedNotice && (
                <span className="text-[10px] text-amber-300">
                  Max {MAX_SCAN_RANGE_DAYS}d
                </span>
              )}
            </div>

            <div
              className="inline-flex rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[11px]"
              role="group"
              aria-label="Target scan range quick span"
            >
              {SCAN_SPAN_PRESETS.map((opt) => {
                const active = scanDayCount === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setConfirmingLargeBatch(false)
                      onSelectScanSpanPreset(opt.value)
                    }}
                    aria-pressed={active}
                    className={`px-2 py-0.5 rounded font-semibold transition cursor-pointer ${
                      active
                        ? 'bg-sky-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setConfirmingLargeBatch(false)
                onShiftScanRange(-1)
              }}
              className="h-[38px] px-2 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-300 transition cursor-pointer shrink-0"
              title="Shift entire scan range back 1 day"
              aria-label="Shift scan range back 1 day"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              id="ota-scan-start"
              type="date"
              aria-label="Target scan start date"
              value={scanStartDate}
              onChange={(e) => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) {
                  setConfirmingLargeBatch(false)
                  onSelectScanStartDate(e.target.value)
                }
              }}
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm font-medium text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <span className="text-slate-500 text-xs font-semibold shrink-0" aria-hidden="true">
              →
            </span>
            <input
              id="ota-scan-end"
              type="date"
              aria-label="Target scan end date"
              min={scanStartDate}
              max={maxEndForStart}
              value={scanEndDate}
              onChange={(e) => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) {
                  setConfirmingLargeBatch(false)
                  onSelectScanEndDate(e.target.value)
                }
              }}
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm font-medium text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setConfirmingLargeBatch(false)
                onShiftScanRange(1)
              }}
              className="h-[38px] px-2 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-300 transition cursor-pointer shrink-0"
              title="Shift entire scan range forward 1 day"
              aria-label="Shift scan range forward 1 day"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Cabin (Lowest -> Highest) & Pax */}
        <div className="lg:col-span-3 grid grid-cols-3 gap-2">
          <div className="col-span-2">
            <label
              htmlFor="ota-cabin"
              className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1"
            >
              Target Cabin
            </label>
            <select
              id="ota-cabin"
              value={primaryCabin}
              onChange={(e) => onSelectPrimaryCabin(e.target.value as Cabin)}
              className="w-full h-[38px] rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-sm font-medium text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {PRIMARY_CABIN_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {CABIN_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="ota-pax"
              className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1"
            >
              Pax
            </label>
            <select
              id="ota-pax"
              value={filters.quantity}
              onChange={(e) => onUpdateFilters({ quantity: Number(e.target.value) })}
              className="w-full h-[38px] rounded-lg border border-slate-700 bg-slate-950 px-2 text-sm font-medium text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Smart Delta Fetch Live CTA */}
        <div className="lg:col-span-3">
          <div className="flex items-center justify-between text-[11px] mb-1">
            <label className="inline-flex items-center gap-1.5 text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={!forceRefresh}
                onChange={(e) => {
                  setConfirmingLargeBatch(false)
                  onToggleForceRefresh(!e.target.checked)
                }}
                className="accent-sky-500"
              />
              <span>Skip cached (&lt;{freshnessTtlHours}h)</span>
            </label>
            {totalSkippedFresh > 0 && !forceRefresh && (
              <span className="text-[10px] font-mono text-emerald-300">
                −{totalSkippedFresh} cached
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={runnableLiveEngines.length === 0 || allSameSingleAirport}
            onClick={handleClickFetchLive}
            className="w-full h-[38px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-500 px-3 text-xs font-semibold text-slate-950 transition cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5" />
            <span>
              {runnableLiveEngines.length > 0
                ? `Fetch Live (${runnableLiveEngines.join('+')}${
                    maxRunNow > 0 ? ` · ${maxRunNow}q` : ''
                  })`
                : 'Live Unavailable'}
            </span>
          </button>
        </div>
      </div>

      {/* Per-Program Live Burst Plan Preview */}
      {eligiblePlans.length > 0 && (fromCities.length > 1 || toCities.length > 1 || scanDayCount > 1) && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-400">
            Live burst plan ({scanDayCount}d scan: {scanStartDate}
            {scanEndDate > scanStartDate ? ` → ${scanEndDate}` : ''}
            {!forceRefresh ? `, skipping <${freshnessTtlHours}h cached` : ', force-refreshing all'}):
          </span>
          <div className="flex flex-wrap items-center gap-2.5 font-mono">
            {eligiblePlans.map((ep) => (
              <span
                key={ep.engine}
                className={
                  ep.willPauseForCooldown > 0 ? 'text-amber-300' : 'text-emerald-300'
                }
              >
                <strong>{ep.engine}:</strong> {ep.willRunNow}/{ep.quotaRemaining} now
                {ep.willPauseForCooldown > 0
                  ? ` (+${ep.willPauseForCooldown} paused)`
                  : ep.skippedFreshCached > 0
                    ? ` (${ep.skippedFreshCached} cached)`
                    : ''}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Confirmation Prompt when Live Batch > 15 Queries/Program */}
      {confirmingLargeBatch && livePlan && (
        <div className="rounded-xl border border-amber-500/50 bg-amber-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-amber-100">
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
            <span>
              Large live batch: up to <strong>{livePlan.maxQueriesForSingleEngine}</strong> uncached queries per program. Excess cells beyond a program&apos;s 20-minute burst limit will pause cleanly for manual Continue.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmingLargeBatch(false)}
              className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1 font-medium text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmingLargeBatch(false)
                onFetchLiveWindow()
              }}
              className="rounded-lg bg-amber-400 hover:bg-amber-300 px-3 py-1 font-semibold text-slate-950 cursor-pointer"
            >
              Confirm &amp; Start Burst
            </button>
          </div>
        </div>
      )}

      {/* Active / Paused-on-Cooldown Job Progress Bar */}
      {activeJob && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 ${
            activeJob.status === 'paused_cooldown'
              ? 'border-amber-500/40 bg-amber-950/25'
              : 'border-sky-500/30 bg-sky-950/30'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            {activeJob.status === 'paused_cooldown' ? (
              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
            ) : (
              <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" />
            )}
            <span className="font-medium text-slate-100">
              {activeJob.status === 'paused_cooldown'
                ? `Burst paused (${pausedTasksCount} remaining):`
                : `Live Fetch (${CABIN_LABELS[activeJob.cabin]}):`}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {activeJob.tasks.slice(0, 14).map((t, i) => (
                <span
                  key={`${t.engine}-${t.fromCity ?? activeJob.fromCity}-${t.toCity ?? activeJob.toCity}-${t.departDate}-${i}`}
                  className={`px-2 py-0.5 rounded text-[11px] border ${
                    t.status === 'done'
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                      : t.status === 'running'
                        ? 'border-sky-500/50 bg-sky-500/20 text-sky-200'
                        : t.status === 'paused_cooldown'
                          ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                          : t.status === 'skipped'
                            ? 'border-slate-700 bg-slate-800/80 text-slate-400'
                            : t.status === 'failed'
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                              : 'border-slate-700 bg-slate-900 text-slate-400'
                  }`}
                >
                  {t.engine} {t.fromCity ? `${t.fromCity}→${t.toCity} ` : ''}
                  {t.departDate.slice(5)}:{' '}
                  {t.status === 'done'
                    ? `✓ ${t.awardsIngested ?? 0}`
                    : t.status === 'running'
                      ? 'fetching...'
                      : t.status === 'paused_cooldown'
                        ? 'paused'
                        : t.status}
                </span>
              ))}
              {activeJob.tasks.length > 14 && (
                <span className="text-[11px] text-slate-400">
                  +{activeJob.tasks.length - 14} more
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {pausedTasksCount > 0 && (
              <button
                type="button"
                disabled={!canContinuePaused}
                onClick={() => onContinueJob(activeJob.id)}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-400 hover:bg-amber-300 disabled:bg-slate-800 disabled:text-slate-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 transition cursor-pointer"
                title={
                  canContinuePaused
                    ? 'Resume remaining paused cells using refreshed burst quota'
                    : 'Waiting for 20-minute burst cooldown window to free up'
                }
              >
                <Play className="w-3 h-3" />
                Continue Remaining ({pausedTasksCount})
              </button>
            )}

            <button
              type="button"
              onClick={() => onCancelJob(activeJob.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition cursor-pointer"
            >
              <Square className="w-3 h-3" />
              {activeJob.status === 'paused_cooldown' ? 'Dismiss' : 'Cancel Pending'}
            </button>
          </div>
        </div>
      )}

      {/* Cached Route Quick Chips */}
      {stats && stats.routes.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pt-1 text-[11px]">
          <span className="text-slate-500 shrink-0">Cached routes:</span>
          {stats.routes.slice(0, 8).map((r) => (
            <button
              key={`${r.engine}-${r.fromCity}-${r.toCity}`}
              type="button"
              onClick={() => onSelectCachedRoute(r)}
              className="shrink-0 rounded-md border border-slate-800 bg-slate-950/70 hover:border-slate-700 px-2 py-0.5 text-slate-300 hover:text-sky-300 transition cursor-pointer"
            >
              <strong className="text-slate-400">{r.engine}</strong> {r.fromCity}→{r.toCity} (
              {r.awardCount})
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
