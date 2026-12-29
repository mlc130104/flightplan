import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Layers,
  Plane
} from 'lucide-react'
import { useState } from 'react'

import { getEngineTheme } from '../lib/engineTheme'
import {
  buildExternalBookingLink,
  buildOfferPinKey,
  buildScratchpadUpsertPayload,
  CABIN_LABELS,
  formatDurationMinutes,
  formatRelativeFreshness,
  pointsUnitForEngine,
  selectRepresentativeOfferForCabin
} from '../lib/ota'
import type {
  AppConfig,
  Cabin,
  GroupedFlightGroup,
  ScratchpadUpsertInput
} from '../types'

interface GroupedFlightCardProps {
  group: GroupedFlightGroup
  primaryCabin: Cabin
  quantity: number
  config: AppConfig | null
  showDateBadge?: boolean
  pinnedKeys?: ReadonlySet<string>
  onTogglePinOffer?: (payload: ScratchpadUpsertInput, isCurrentlyPinned: boolean) => void
}

function formatCardDateBadge(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  })
}

function lookupAirlineName(code: string, config: AppConfig | null): string {
  const upper = code.toUpperCase()
  return config?.airlines.find((a) => a.iata.toUpperCase() === upper)?.name ?? upper
}

function lookupAircraftName(code: string | null, config: AppConfig | null): string {
  if (!code) return ''
  const upper = code.toUpperCase()
  const match = config?.aircraft.find(
    (a) => a.iata?.toUpperCase() === upper || a.icao?.toUpperCase() === upper
  )
  return match?.name ?? code
}

export function GroupedFlightCard({
  group,
  primaryCabin,
  quantity,
  config,
  showDateBadge = false,
  pinnedKeys,
  onTogglePinOffer
}: GroupedFlightCardProps) {
  const [expanded, setExpanded] = useState(false)
  const { representative, cabinsPresent, programAwards } = group

  const firstSeg = representative.segments[0]
  const lastSeg = representative.segments[representative.segments.length - 1]
  const totalLagDays = representative.segments.reduce((acc, s) => acc + (s.lagDays ?? 0), 0)

  const carrierCodes = [
    ...new Set(representative.segments.map((s) => s.airline.toUpperCase()))
  ]
  const carrierLabel = carrierCodes.map((c) => lookupAirlineName(c, config)).join(' + ')

  // Collect unique flight number strings across programs (e.g. codeshare variants if any)
  const distinctFlightDesignators = [
    ...new Set(programAwards.map((pa) => pa.segments.map((s) => s.flight).join(' · ')))
  ]
  const flightNumsLabel = distinctFlightDesignators.join(' / ')

  const primaryAircraft =
    representative.segments.length === 1
      ? lookupAircraftName(firstSeg?.aircraft ?? null, config)
      : [...new Set(representative.segments.map((s) => s.aircraft).filter(Boolean))].join(' / ')

  const stopCities =
    representative.segments.length > 1
      ? representative.segments.slice(0, -1).map((s) => s.toCity)
      : []

  const columnsToRender = cabinsPresent.length > 0 ? cabinsPresent : [primaryCabin]

  return (
    <article className="rounded-2xl border border-slate-800 bg-slate-900/75 hover:border-slate-700/90 transition overflow-hidden">
      <div className="p-4 space-y-3.5">
        {/* Shared Physical Flight Header & Schedule Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
          <div className="flex flex-wrap items-center gap-3">
            {showDateBadge && (
              <span className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-500/40 text-xs font-semibold text-sky-200">
                {formatCardDateBadge(representative.date)}
              </span>
            )}
            {/* Compact Schedule Pill */}
            <div className="inline-flex items-center gap-3 bg-slate-950/70 border border-slate-800/90 rounded-xl px-3.5 py-2">
              <div>
                <div className="text-lg font-bold tracking-tight text-slate-100 leading-tight">
                  {firstSeg?.departure ?? '—'}
                </div>
                <div className="text-[11px] font-mono font-semibold text-slate-400">
                  {representative.fromCity}
                </div>
              </div>

              <div className="px-2 text-center min-w-[84px]">
                <div className="text-[11px] text-slate-400 font-medium">
                  {formatDurationMinutes(representative.duration)}
                </div>
                <div className="relative my-1 flex items-center">
                  <div className="h-px bg-slate-700 flex-1" />
                  <Plane className="w-3.5 h-3.5 text-sky-400 mx-1.5 shrink-0" />
                  <div className="h-px bg-slate-700 flex-1" />
                </div>
                <div className="text-[11px] font-medium">
                  {representative.stops === 0 ? (
                    <span className="text-emerald-400">Nonstop</span>
                  ) : (
                    <span className="text-amber-300">
                      {representative.stops} {representative.stops === 1 ? 'stop' : 'stops'}
                      {stopCities.length > 0 ? ` (${stopCities.join(', ')})` : ''}
                    </span>
                  )}
                </div>
              </div>

              <div className="text-right">
                <div className="text-lg font-bold tracking-tight text-slate-100 leading-tight inline-flex items-start gap-1">
                  <span>{lastSeg?.arrival ?? '—'}</span>
                  {totalLagDays !== 0 && (
                    <span className="text-[10px] font-semibold text-amber-300 mt-0.5">
                      {totalLagDays > 0 ? `+${totalLagDays}d` : `${totalLagDays}d`}
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono font-semibold text-slate-400">
                  {representative.toCity}
                </div>
              </div>
            </div>

            {/* Carrier + Flight Designator + Equipment */}
            <div className="space-y-0.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-100">{carrierLabel}</span>
                <span className="font-mono text-sky-300 font-semibold">{flightNumsLabel}</span>
                {programAwards.length > 1 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/40 text-[11px] font-semibold text-sky-200">
                    <Layers className="w-3 h-3" />
                    {programAwards.length} programs
                  </span>
                )}
              </div>
              {primaryAircraft && (
                <div className="text-[11px] text-slate-400">{primaryAircraft}</div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-300 transition cursor-pointer"
          >
            <span>{expanded ? 'Hide Details' : 'Flight Details'}</span>
            {expanded ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {/* Strictly Isolated Per-Program Rows (Cabins ordered Lowest -> Highest: Economy -> Prem. Economy -> Business -> First) */}
        <div className="space-y-2">
          {programAwards.map((award) => {
            const theme = getEngineTheme(award.engine, config?.engines)
            const engineSummary = config?.engines.find(
              (e) => e.id.toUpperCase() === award.engine.toUpperCase()
            )
            const booking = buildExternalBookingLink(award, primaryCabin, quantity)
            const unit = pointsUnitForEngine(award.engine)

            return (
              <div
                key={`${award.engine}-${award.id}`}
                className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-center rounded-xl border border-slate-800/80 bg-slate-950/55 px-3 py-2.5"
              >
                {/* Program Identity & Own Freshness */}
                <div className="lg:col-span-3 flex flex-wrap lg:flex-col items-center lg:items-start justify-between gap-1.5 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`px-2 py-0.5 rounded-md font-bold tracking-wide ${theme.badge}`}>
                      {award.engine} · {engineSummary?.name ?? award.engine}
                    </span>
                    {award.partner === 1 ? (
                      <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-[10px] font-medium text-violet-200">
                        Partner
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-[10px] font-medium text-emerald-300">
                        Own Metal
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-[11px] text-slate-400">
                    {award.refreshWarning && (
                      <span
                        className="inline-flex items-center gap-1 text-amber-300"
                        title={award.refreshWarning}
                      >
                        <AlertTriangle className="w-3 h-3" />
                        Refresh failed
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-500" />
                      {formatRelativeFreshness(award.capturedAt)}
                    </span>
                  </div>
                </div>

                {/* Cabin Columns (Lowest -> Highest), strictly scoped to THIS program's own offers */}
                <div className="lg:col-span-7 flex flex-wrap items-stretch gap-2">
                  {columnsToRender.map((cabin) => {
                    const offer = selectRepresentativeOfferForCabin(award.offers, cabin)
                    const isHighlighted = cabin === primaryCabin

                    if (!offer) {
                      return (
                        <div
                          key={cabin}
                          className="flex-1 min-w-[132px] rounded-xl border border-dashed border-slate-800/80 bg-slate-950/30 px-3 py-2 flex flex-col justify-between opacity-70"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-medium text-slate-400">
                              {CABIN_LABELS[cabin]}
                            </span>
                          </div>
                          <div className="mt-1.5 text-xs text-slate-500 italic">
                            Not available
                          </div>
                        </div>
                      )
                    }

                    const isWaitlist = offer.status === 'waitlisted'
                    const seatText = isWaitlist
                      ? 'Waitlisted'
                      : offer.seatsExact === 1 && offer.seatsKnown !== null
                        ? `${offer.seatsKnown} ${offer.seatsKnown === 1 ? 'seat' : 'seats'}`
                        : offer.seatsKnown !== null
                          ? `${offer.seatsKnown}+ avail`
                          : 'Available'

                    const pinKey = buildOfferPinKey(award, cabin)
                    const isPinned = Boolean(pinnedKeys?.has(pinKey))
                    const awardFlightNums = award.segments.map((s) => s.flight).join(' · ')

                    return (
                      <div
                        key={cabin}
                        className={`flex-1 min-w-[138px] rounded-xl border px-3 py-2 flex flex-col justify-between ${
                          isPinned
                            ? 'border-sky-500/70 bg-sky-500/10 ring-1 ring-sky-500/30'
                            : isWaitlist
                              ? 'border-dashed border-amber-500/50 bg-amber-500/10'
                              : isHighlighted
                                ? 'border-emerald-500/50 bg-emerald-500/10'
                                : 'border-slate-800 bg-slate-900/75'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] font-semibold text-slate-200">
                            {CABIN_LABELS[cabin]}
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                              isWaitlist
                                ? 'bg-amber-500/20 text-amber-200'
                                : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {seatText}
                          </span>
                        </div>

                        <div className="mt-1.5">
                          <div className="text-sm font-bold text-slate-100">
                            {offer.mileage !== null ? (
                              <>
                                {offer.mileage.toLocaleString()}{' '}
                                <span className="text-[11px] font-normal text-slate-300">
                                  {unit}
                                </span>
                              </>
                            ) : (
                              <span className="text-xs text-slate-400">{offer.fareName}</span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {offer.fees ? `+ ${offer.fees}` : 'Taxes at checkout'}
                          </div>
                        </div>

                        {offer.mixed === 1 && (
                          <div className="mt-1 text-[10px] text-amber-300 truncate">
                            Mixed · Longest {CABIN_LABELS[offer.longestCabin ?? cabin]}
                          </div>
                        )}

                        {onTogglePinOffer && (
                          <button
                            type="button"
                            onClick={() =>
                              onTogglePinOffer(
                                buildScratchpadUpsertPayload({
                                  award,
                                  cabin,
                                  offer,
                                  carrierLabel,
                                  aircraftLabel: primaryAircraft,
                                  flightDesignators: awardFlightNums || flightNumsLabel
                                }),
                                isPinned
                              )
                            }
                            className={`mt-2 w-full inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition cursor-pointer ${
                              isPinned
                                ? 'border-sky-500 bg-sky-500 text-slate-950'
                                : 'border-slate-700/80 bg-slate-950/70 hover:border-sky-500/60 text-slate-300 hover:text-white'
                            }`}
                          >
                            {isPinned ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>Pinned</span>
                              </>
                            ) : (
                              <>
                                <Bookmark className="w-3 h-3" />
                                <span>+ Pin</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>

                {/* Program-Specific External Booking Link */}
                <div className="lg:col-span-2 flex justify-end">
                  <a
                    href={booking.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-100 hover:bg-white px-3 py-2 text-xs font-semibold text-slate-950 transition"
                    title="Opens airline page in a new browser tab without touching warm scraping Chrome sessions"
                  >
                    <span>{booking.label}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Expandable Segment-by-Segment Timeline + Per-Program RBD Breakdown */}
      {expanded && (
        <div className="border-t border-slate-800/80 bg-slate-950/70 px-4 py-3.5 space-y-3 text-xs">
          {representative.segments.map((seg, idx) => {
            const segAirline = lookupAirlineName(seg.airline, config)
            const segAircraft = lookupAircraftName(seg.aircraft, config)
            return (
              <div key={seg.id ?? idx} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/60 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-sky-300">{seg.flight}</span>
                    <span className="text-slate-300">{segAirline}</span>
                    {segAircraft && <span className="text-slate-400">· {segAircraft}</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-slate-300">
                    <span className="font-mono">
                      {seg.departure} <strong>{seg.fromCity}</strong> → {seg.arrival}{' '}
                      <strong>{seg.toCity}</strong>
                      {seg.lagDays
                        ? ` (${seg.lagDays > 0 ? `+${seg.lagDays}d` : `${seg.lagDays}d`})`
                        : ''}
                    </span>
                    {seg.duration !== null && (
                      <span className="text-slate-400">({formatDurationMinutes(seg.duration)})</span>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {programAwards.map((pa) => {
                        const pSeg = pa.segments[idx]
                        if (!pSeg?.cabin && !pSeg?.bookingCode) return null
                        return (
                          <span
                            key={`${pa.engine}-seg-${idx}`}
                            className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 capitalize"
                          >
                            <strong>{pa.engine}:</strong> {pSeg.cabin ?? '—'}
                            {pSeg.bookingCode ? ` (${pSeg.bookingCode})` : ''}
                          </span>
                        )
                      })}
                    </div>
                  </div>
                </div>

                {seg.nextConnection !== null && seg.nextConnection > 0 && (
                  <div className="pl-4 text-[11px] text-amber-300/90">
                    Layover in {seg.toCity}: {formatDurationMinutes(seg.nextConnection)}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </article>
  )
}
