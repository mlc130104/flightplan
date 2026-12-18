import { useEffect } from 'react'
import { AlertTriangle, ArrowRight, Clock, Pin, Plane, Users, X } from 'lucide-react'

import { getEngineTheme } from '../lib/engineTheme'
import { formatDuration, formatMileage } from '../lib/filters'
import {
  evaluateReturnCompatibility,
  getLongestSegmentCabin,
  hasCabinDowngrade
} from '../lib/pairing'
import type {
  AppConfig,
  AwardWithSegments,
  DateCoverageEntry,
  Direction
} from '../types'

interface AwardDetailDrawerProps {
  selectedDate: string | null
  searchFromCity: string
  searchToCity: string
  direction: Direction
  awards: AwardWithSegments[]
  totalCount: number
  hasMore: boolean
  truncated: boolean
  loading: boolean
  coverage: DateCoverageEntry[]
  config: AppConfig | null
  pinnedOutbound: AwardWithSegments | null
  onPinOutbound: (award: AwardWithSegments) => void
  onLoadMore: () => void
  onClose: () => void
}

function cabinBadgeClass(cabin: string | null): string {
  switch (cabin) {
    case 'first':
      return 'bg-purple-500/20 text-purple-200 border-purple-500/50'
    case 'business':
      return 'bg-sky-500/20 text-sky-200 border-sky-500/50'
    case 'premium':
      return 'bg-teal-500/20 text-teal-200 border-teal-500/50'
    default:
      return 'bg-slate-700/50 text-slate-200 border-slate-600'
  }
}

export function AwardDetailDrawer({
  selectedDate,
  searchFromCity,
  searchToCity,
  direction,
  awards,
  totalCount,
  hasMore,
  truncated,
  loading,
  coverage,
  config,
  pinnedOutbound,
  onPinOutbound,
  onLoadMore,
  onClose
}: AwardDetailDrawerProps) {
  useEffect(() => {
    if (!selectedDate) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedDate, onClose])

  if (!selectedDate) return null

  const airlineName = (code: string) =>
    config?.airlines.find((a) => a.iata === code)?.name ?? code

  const aircraftName = (code: string | null) => {
    if (!code) return 'Unknown aircraft'
    return (
      config?.aircraft.find((a) => a.iata === code || a.icao === code)?.name ?? code
    )
  }

  const from = searchFromCity.trim().toUpperCase()
  const to = searchToCity.trim().toUpperCase()
  const isInboundAward = (a: AwardWithSegments) =>
    a.fromCity.toUpperCase() === to && a.toCity.toUpperCase() === from && from !== to

  const outbound = awards.filter((a) => !isInboundAward(a))
  const inbound = awards.filter((a) => isInboundAward(a))

  const renderAwardCard = (award: AwardWithSegments, leg: 'outbound' | 'inbound') => {
    const theme = getEngineTheme(award.engine, config?.engines)
    const longestCabin = getLongestSegmentCabin(award)
    const downgrade = hasCabinDowngrade(award.cabin, longestCabin)
    const isPinned = pinnedOutbound?.id === award.id
    const compat =
      leg === 'inbound' && pinnedOutbound
        ? evaluateReturnCompatibility(pinnedOutbound, award)
        : null

    return (
      <div
        key={award.id}
        className={`rounded-xl border p-4 space-y-3 ${
          isPinned
            ? 'border-sky-500/70 bg-sky-950/20'
            : 'border-slate-800 bg-slate-950/80'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`px-2 py-0.5 rounded text-xs font-semibold ${theme.badge}`}>
              {award.engine}
            </span>
            <span className="text-sm font-semibold text-slate-100 font-mono">
              {award.fromCity} → {award.toCity}
            </span>
            <span
              className={`px-2 py-0.5 rounded border text-xs capitalize ${cabinBadgeClass(
                longestCabin
              )}`}
            >
              Longest leg: {longestCabin}
            </span>
            {downgrade && (
              <span className="px-2 py-0.5 rounded border border-amber-500/50 bg-amber-500/10 text-amber-200 text-xs">
                Mixed ({award.cabin} feeder → {longestCabin} main)
              </span>
            )}
            {!downgrade && award.mixed === 1 && (
              <span className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-xs">
                Mixed cabin
              </span>
            )}
            {award.partner === 1 && (
              <span className="px-2 py-0.5 rounded border border-slate-700 bg-slate-800 text-slate-300 text-xs">
                Partner
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {leg === 'outbound' && direction === 'roundtrip' && (
              <button
                type="button"
                onClick={() => onPinOutbound(award)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-xs cursor-pointer ${
                  isPinned
                    ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800'
                }`}
              >
                <Pin className="w-3 h-3" />
                {isPinned ? 'Pinned' : 'Pin outbound'}
              </button>
            )}
            <div className="text-right">
              <div className="text-sm font-semibold text-slate-100 tabular-nums">
                {formatMileage(award.mileage)} mi
              </div>
              {award.fees && (
                <div className="text-xs text-slate-400">+ {award.fees}</div>
              )}
            </div>
          </div>
        </div>

        {award.refreshWarning && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{award.refreshWarning} (showing prior observation)</span>
          </div>
        )}

        {compat && (
          <div
            className={`rounded-lg border px-3 py-1.5 text-xs ${
              compat.status === 'invalid_before_arrival'
                ? 'border-rose-500/50 bg-rose-500/10 text-rose-200'
                : compat.status === 'confirmed_pair'
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            {compat.reason}
          </div>
        )}

        {/* Individual Offer Rows (never merged across fares) */}
        <div className="space-y-1.5">
          {award.offers.map((offer) => {
            const seatLabel =
              offer.seatsKnown === null
                ? 'Seats unknown'
                : offer.seatsExact
                  ? `${offer.seatsKnown} exact`
                  : `>= ${offer.seatsKnown} seats`
            return (
              <div
                key={offer.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-slate-900/50 px-2.5 py-1.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-1.5 py-0.5 rounded font-mono border ${
                      offer.status === 'waitlisted'
                        ? 'border-dashed border-amber-400/70 bg-amber-500/15 text-amber-200'
                        : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {offer.fareCode}
                    {offer.status === 'waitlisted' ? '@' : '+'} · {offer.fareName} (
                    {offer.status === 'waitlisted' ? 'Waitlist' : 'Open'})
                  </span>
                  <span className="text-slate-300 inline-flex items-center gap-1">
                    <Users className="w-3 h-3 text-slate-400" />
                    {seatLabel}
                  </span>
                  {offer.pricingBasis && (
                    <span className="text-slate-400">({offer.pricingBasis})</span>
                  )}
                </div>

                <div className="font-mono text-slate-200">
                  {formatMileage(offer.mileage)} mi
                  {offer.fees ? ` + ${offer.fees}` : ''}
                </div>
              </div>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" /> {formatDuration(award.duration)}
            </span>
            <span>
              {award.stops === 0
                ? 'Nonstop'
                : `${award.stops} ${award.stops === 1 ? 'stop' : 'stops'}`}
            </span>
          </div>
          {award.capturedAt && (
            <span className="font-mono text-[11px] text-slate-500">
              Checked {award.capturedAt}
            </span>
          )}
        </div>

        {/* Segment timeline */}
        <div className="space-y-2 pt-2 border-t border-slate-800/80">
          {award.segments.map((seg) => (
            <div key={seg.id} className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-slate-900/70 rounded-lg px-3 py-2 border border-slate-800/70">
                <div className="flex items-center gap-2.5">
                  <Plane className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <div>
                    <div className="font-semibold text-slate-100">
                      <span className="font-mono">{seg.flight}</span> ·{' '}
                      {airlineName(seg.airline)}
                    </div>
                    <div className="text-slate-400">
                      {aircraftName(seg.aircraft)}
                      {seg.cabin ? ` · ${seg.cabin}` : ''}
                      {seg.bookingCode ? ` (Class ${seg.bookingCode})` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 font-mono text-slate-200">
                  <span>
                    {seg.fromCity} {seg.departure}
                  </span>
                  <ArrowRight className="w-3 h-3 text-slate-500" />
                  <span>
                    {seg.toCity} {seg.arrival}
                    {seg.lagDays > 0 && (
                      <sup className="text-amber-300 ml-0.5">+{seg.lagDays}d</sup>
                    )}
                  </span>
                  {seg.duration !== null && (
                    <span className="text-slate-400 font-sans ml-1">
                      ({formatDuration(seg.duration)})
                    </span>
                  )}
                </div>
              </div>

              {seg.nextConnection !== null && seg.nextConnection > 0 && (
                <div className="text-[11px] text-amber-300/90 pl-3">
                  Layover in {seg.toCity}: {formatDuration(seg.nextConnection)}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Availability details for ${selectedDate}`}
        className="w-full max-w-2xl bg-slate-900 border-l border-slate-800 h-full overflow-y-auto p-5 space-y-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-100 font-mono">
              {selectedDate}
            </h2>
            <p className="text-xs text-slate-400">
              Showing {awards.length} of {totalCount} matching{' '}
              {totalCount === 1 ? 'itinerary' : 'itineraries'}
              {truncated ? ' (partial results — load more below)' : ''}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close details"
            onClick={onClose}
            className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white hover:bg-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Coverage & Freshness */}
        {coverage.length > 0 && (
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1.5 text-xs">
            <div className="font-semibold text-slate-300 uppercase tracking-wider text-[11px]">
              Coverage & Freshness
            </div>
            {coverage.map((cov, idx) => (
              <div
                key={`${cov.engine}-${cov.direction}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 text-slate-300"
              >
                <span className="font-mono">
                  {cov.engine} ({cov.direction}):{' '}
                  <strong className="capitalize">{cov.state}</strong>
                </span>
                <span className="text-slate-400 font-mono text-[11px]">
                  {cov.capturedAt ? `Last good: ${cov.capturedAt}` : 'No successful check'}
                  {cov.lastAttemptStatus === 'failed' && cov.lastAttemptError
                    ? ` · Warning: ${cov.lastAttemptError}`
                    : ''}
                </span>
              </div>
            ))}
          </div>
        )}

        {loading && awards.length === 0 ? (
          <p className="text-sm text-slate-400">Loading itineraries...</p>
        ) : awards.length === 0 ? (
          <p className="text-sm text-slate-400">
            No awards match current filters on this date.
          </p>
        ) : (
          <div className="space-y-5">
            {outbound.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Outbound ({outbound.length})
                </h3>
                {outbound.map((a) => renderAwardCard(a, 'outbound'))}
              </div>
            )}

            {inbound.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Return ({inbound.length})
                </h3>
                {inbound.map((a) => renderAwardCard(a, 'inbound'))}
              </div>
            )}

            {hasMore && (
              <div className="pt-2">
                <button
                  type="button"
                  disabled={loading}
                  onClick={onLoadMore}
                  className="w-full py-2 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                >
                  {loading ? 'Loading...' : `Load more (${awards.length} / ${totalCount})`}
                </button>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
