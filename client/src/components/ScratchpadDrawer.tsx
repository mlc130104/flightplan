import {
  AlertTriangle,
  Bookmark,
  Check,
  Copy,
  ExternalLink,
  PanelRight,
  PanelRightClose,
  RefreshCw,
  Trash2,
  X
} from 'lucide-react'
import { useState } from 'react'

import { getEngineTheme } from '../lib/engineTheme'
import {
  buildExternalBookingLink,
  CABIN_LABELS,
  formatRelativeFreshness,
  formatScratchpadMarkdown,
  pointsUnitForEngine
} from '../lib/ota'
import type {
  AppConfig,
  AwardWithSegments,
  ScratchpadItemWithSync,
  ScratchpadRole
} from '../types'

interface ScratchpadDrawerProps {
  items: ScratchpadItemWithSync[]
  isOpen: boolean
  isDocked: boolean
  quantity: number
  config: AppConfig | null
  runnableLiveEngines: string[]
  recheckingId: number | null
  onClose: () => void
  onToggleDocked: () => void
  onToggleRole: (item: ScratchpadItemWithSync, nextRole: ScratchpadRole) => void
  onRemoveItem: (id: number) => void
  onClearAll: () => void
  onRecheckItemLive: (item: ScratchpadItemWithSync) => void
}

function diffCalendarDays(isoA: string, isoB: string): number {
  const a = new Date(`${isoA}T00:00:00Z`).getTime()
  const b = new Date(`${isoB}T00:00:00Z`).getTime()
  return Math.round((b - a) / 86_400_000)
}

function formatShortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  })
}

function buildBookingAwardStub(item: ScratchpadItemWithSync): AwardWithSegments {
  return {
    id: item.id,
    requestId: null,
    engine: item.engine,
    partner: 0,
    fromCity: item.fromCity,
    toCity: item.toCity,
    date: item.flightDate,
    cabin: item.cabin,
    longestCabin: item.snapshotLongestCabin,
    mixed: item.snapshotMixed,
    duration: item.duration,
    stops: item.stops,
    quantity: 1,
    mileage: item.latestMileage ?? item.snapshotMileage,
    fees: item.latestFees ?? item.snapshotFees,
    fares: '',
    itineraryKey: item.physicalFlightKey,
    legDirection: 'outbound',
    capturedAt: item.latestCapturedAt ?? item.pinnedCapturedAt,
    updatedAt: item.updatedAt,
    segments: [],
    offers: []
  }
}

export function ScratchpadDrawer({
  items,
  isOpen,
  isDocked,
  quantity,
  config,
  runnableLiveEngines,
  recheckingId,
  onClose,
  onToggleDocked,
  onToggleRole,
  onRemoveItem,
  onClearAll,
  onRecheckItemLive
}: ScratchpadDrawerProps) {
  const [copied, setCopied] = useState(false)

  if (!isOpen) return null

  const ordered = [...items].sort(
    (a, b) => a.flightDate.localeCompare(b.flightDate) || a.departure.localeCompare(b.departure)
  )
  const primaryLegs = ordered.filter((i) => i.role === 'primary')

  // Strictly isolated per-program points & native-currency fee wallet totals (Primary legs * quantity)
  const totalsByProgram = new Map<
    string,
    { engine: string; miles: number; feesByCurr: Map<string, number>; legs: number }
  >()
  for (const item of primaryLegs) {
    const miles = item.latestMileage ?? item.snapshotMileage ?? 0
    const amt = item.latestCashAmount ?? item.snapshotCashAmount
    const curr = item.latestCashCurrency ?? item.snapshotCashCurrency
    const entry = totalsByProgram.get(item.engine) ?? {
      engine: item.engine,
      miles: 0,
      feesByCurr: new Map<string, number>(),
      legs: 0
    }
    entry.miles += miles * quantity
    entry.legs += 1
    if (amt !== null && curr) {
      entry.feesByCurr.set(curr, (entry.feesByCurr.get(curr) ?? 0) + amt * quantity)
    }
    totalsByProgram.set(item.engine, entry)
  }

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(formatScratchpadMarkdown(ordered, quantity))
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  const panelBody = (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/95 shadow-2xl flex flex-col max-h-[85vh] xl:max-h-[calc(100vh-5.5rem)]">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Bookmark className="w-4 h-4 text-sky-400 shrink-0" />
            <h2 className="text-sm font-bold text-slate-100 truncate">Redemption Scratchpad</h2>
            <span className="px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-500/40 text-[11px] font-mono font-semibold text-sky-200">
              {primaryLegs.length}/{ordered.length}
            </span>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Synced in SQLite across desktop &amp; remote sessions
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleCopyMarkdown}
            disabled={ordered.length === 0}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 disabled:opacity-40 px-2 py-1 text-[11px] font-medium text-slate-200 transition cursor-pointer"
            title="Copy trip summary as Markdown"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleDocked}
            className="hidden xl:inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-300 transition cursor-pointer"
            title={
              isDocked
                ? 'Switch back to slide-over drawer so 4-cabin cards keep full width'
                : 'Dock side-by-side on wide screens'
            }
          >
            {isDocked ? (
              <PanelRightClose className="w-3.5 h-3.5 text-sky-400" />
            ) : (
              <PanelRight className="w-3.5 h-3.5 text-slate-400" />
            )}
            <span>{isDocked ? 'Undock' : 'Dock'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Scratchpad"
            className="rounded-lg p-1 text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Content */}
      <div className="p-4 overflow-y-auto space-y-4 text-xs">
        {/* Per-Program Native Points & Cash Totals */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span className="font-semibold uppercase tracking-wider">Required Points &amp; Taxes</span>
            <span className="font-mono">
              for {quantity} {quantity === 1 ? 'pax' : 'pax'} (Primary legs)
            </span>
          </div>

          {totalsByProgram.size === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/60 px-3 py-2.5 text-slate-400">
              Pin any flight cabin box using <strong>+ Pin</strong> to build your redemption plan.
            </div>
          ) : (
            <div className="space-y-1.5">
              {[...totalsByProgram.values()].map((tot) => {
                const theme = getEngineTheme(tot.engine, config?.engines)
                const unit = pointsUnitForEngine(tot.engine)
                const feesStr = [...tot.feesByCurr.entries()]
                  .map(
                    ([curr, amt]) =>
                      `${amt.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${curr}`
                  )
                  .join(' + ')

                return (
                  <div
                    key={tot.engine}
                    className="rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${theme.badge}`}>
                        {tot.engine}
                      </span>
                      <span className="text-slate-400">
                        {tot.legs} {tot.legs === 1 ? 'leg' : 'legs'}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="font-bold text-slate-100">
                        {tot.miles.toLocaleString()} {unit}
                      </span>
                      {feesStr && <span className="text-slate-400"> + {feesStr}</span>}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Chronological Pinned Flight Candidates */}
        <div className="space-y-2 pt-2 border-t border-slate-800/80">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Pinned Flight Candidates ({ordered.length})
            </span>
            {ordered.length > 0 && (
              <button
                type="button"
                onClick={onClearAll}
                className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-300 transition cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Clear all
              </button>
            )}
          </div>

          {ordered.length === 0 ? (
            <div className="py-6 text-center text-slate-500">
              No flights saved yet. Browse multi-day results and click <strong>+ Pin</strong> on candidate flights.
            </div>
          ) : (
            <div className="space-y-2">
              {ordered.map((item) => {
                const isPrimary = item.role === 'primary'
                const primaryIndex = isPrimary ? primaryLegs.indexOf(item) : -1
                const prevPrimary = primaryIndex > 0 ? primaryLegs[primaryIndex - 1] : null
                const gapDays = prevPrimary
                  ? diffCalendarDays(prevPrimary.flightDate, item.flightDate)
                  : null
                const isOpenJaw = prevPrimary ? prevPrimary.toCity !== item.fromCity : false

                const theme = getEngineTheme(item.engine, config?.engines)
                const unit = pointsUnitForEngine(item.engine)
                const displayMiles = item.latestMileage ?? item.snapshotMileage
                const displayFees = item.latestFees ?? item.snapshotFees
                const displaySeats =
                  item.syncState === 'gone'
                    ? '0 seats (Gone)'
                    : (item.latestStatus ?? item.snapshotStatus) === 'waitlisted'
                      ? 'Waitlisted'
                      : (item.latestSeatsExact || item.snapshotSeatsExact) &&
                          (item.latestSeatsKnown ?? item.snapshotSeatsKnown) !== null
                        ? `${item.latestSeatsKnown ?? item.snapshotSeatsKnown} ${
                            (item.latestSeatsKnown ?? item.snapshotSeatsKnown) === 1
                              ? 'seat'
                              : 'seats'
                          }`
                        : (item.latestSeatsKnown ?? item.snapshotSeatsKnown) !== null
                          ? `${item.latestSeatsKnown ?? item.snapshotSeatsKnown}+ avail`
                          : 'Available'

                const canRecheck = runnableLiveEngines.includes(item.engine.toUpperCase())
                const booking = buildExternalBookingLink(
                  buildBookingAwardStub(item),
                  item.cabin,
                  quantity
                )

                return (
                  <div key={item.id} className="space-y-2">
                    {/* Open-Jaw / Stay-Gap Connector between consecutive Primary legs */}
                    {prevPrimary && gapDays !== null && (
                      <div className="px-2.5 py-1 rounded-lg border border-dashed border-slate-800 bg-slate-950/40 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-1">
                        <span>
                          ↳ {gapDays <= 0 ? 'Same-day transfer' : `${gapDays}d stay`}
                        </span>
                        {isOpenJaw ? (
                          <span className="text-amber-300 font-medium">
                            Open-jaw: {prevPrimary.toCity} → {item.fromCity}
                          </span>
                        ) : (
                          <span className="text-emerald-400">
                            Continues from {prevPrimary.toCity}
                          </span>
                        )}
                      </div>
                    )}

                    <div
                      className={`rounded-xl border p-2.5 space-y-2 ${
                        item.syncState === 'gone'
                          ? 'border-rose-500/50 bg-rose-950/20'
                          : isPrimary
                            ? 'border-sky-500/40 bg-slate-950/80'
                            : 'border-dashed border-slate-800 bg-slate-950/40 opacity-80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              onToggleRole(item, isPrimary ? 'backup' : 'primary')
                            }
                            className={`px-2 py-0.5 rounded text-[10px] font-bold transition cursor-pointer ${
                              isPrimary
                                ? 'bg-sky-500 text-slate-950'
                                : 'border border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
                            }`}
                            title="Toggle between active Primary leg (counted in wallet totals) and Backup option"
                          >
                            {isPrimary ? 'Primary' : 'Backup'}
                          </button>
                          <span className="font-semibold text-slate-200">
                            {formatShortDate(item.flightDate)}
                          </span>
                          <span className="font-mono text-sky-300 font-semibold">
                            {item.flightDesignators}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => onRemoveItem(item.id)}
                          aria-label="Remove pinned flight"
                          className="text-slate-500 hover:text-rose-300 p-0.5 transition cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-slate-100">
                          {item.departure} {item.fromCity} → {item.arrival} {item.toCity}
                          {item.totalLagDays !== 0
                            ? ` (${item.totalLagDays > 0 ? `+${item.totalLagDays}d` : `${item.totalLagDays}d`})`
                            : ''}
                        </span>
                        <span
                          className={`text-[11px] font-semibold ${
                            item.syncState === 'gone' ? 'text-rose-300' : 'text-emerald-300'
                          }`}
                        >
                          {CABIN_LABELS[item.cabin]} · {displaySeats}
                        </span>
                      </div>

                      {/* Sync Status Banners (Gone on last check / Seat or Mileage diff) */}
                      {item.syncState === 'gone' && (
                        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200 flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-300" />
                          <span>
                            <strong>Gone on last check</strong> — consider promoting a Backup leg
                          </span>
                        </div>
                      )}

                      {item.syncState === 'changed' && (
                        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
                          Updated since pin (was{' '}
                          {item.snapshotMileage !== null
                            ? `${item.snapshotMileage.toLocaleString()} ${unit}`
                            : 'N/A'}
                          {item.snapshotSeatsKnown !== null
                            ? `, ${item.snapshotSeatsKnown} seats`
                            : ''}
                          )
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-800/80">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${theme.badge}`}
                          >
                            {item.engine}
                          </span>
                          <span className="font-bold text-slate-100">
                            {displayMiles !== null
                              ? `${displayMiles.toLocaleString()} ${unit}`
                              : 'N/A'}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {displayFees ? `+ ${displayFees}` : '/pax'}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!canRecheck || recheckingId === item.id}
                            onClick={() => onRecheckItemLive(item)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 disabled:opacity-45 px-2 py-1 text-[11px] font-medium text-slate-200 transition cursor-pointer"
                            title={
                              canRecheck
                                ? `Run 1 targeted live query on ${item.engine} (${item.fromCity}→${item.toCity}, ${item.flightDate})`
                                : `${item.engine} live session is not ready/unmuted`
                            }
                          >
                            <RefreshCw
                              className={`w-3 h-3 ${
                                recheckingId === item.id ? 'animate-spin text-sky-400' : ''
                              }`}
                            />
                            <span>
                              {formatRelativeFreshness(
                                item.latestCapturedAt ?? item.pinnedCapturedAt
                              )}
                            </span>
                          </button>

                          <a
                            href={booking.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 hover:bg-white px-2 py-1 text-[11px] font-semibold text-slate-950 transition"
                          >
                            <span>Book</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )

  if (isDocked) {
    return <aside className="xl:col-span-4 xl:sticky xl:top-16 min-w-0">{panelBody}</aside>
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4">
      <div className="w-full max-w-md ml-auto" onClick={(e) => e.stopPropagation()}>
        {panelBody}
      </div>
    </div>
  )
}
