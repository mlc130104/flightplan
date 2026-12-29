import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Plane
} from 'lucide-react'
import { useState } from 'react'

import { getEngineTheme } from '../lib/engineTheme'
import {
  buildExternalBookingLink,
  buildOfferPinKey,
  buildScratchpadUpsertPayload,
  CABIN_DISPLAY_ORDER,
  CABIN_LABELS,
  formatDurationMinutes,
  formatRelativeFreshness,
  pointsUnitForEngine,
  selectRepresentativeOfferForCabin
} from '../lib/ota'
import type {
  AppConfig,
  AwardWithSegments,
  Cabin,
  ScratchpadUpsertInput
} from '../types'

interface ProgramFlightCardProps {
  award: AwardWithSegments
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

export function ProgramFlightCard({
  award,
  primaryCabin,
  quantity,
  config,
  showDateBadge = false,
  pinnedKeys,
  onTogglePinOffer
}: ProgramFlightCardProps) {
  const [expanded, setExpanded] = useState(false)
  const theme = getEngineTheme(award.engine, config?.engines)
  const engineSummary = config?.engines.find(
    (e) => e.id.toUpperCase() === award.engine.toUpperCase()
  )

  const firstSeg = award.segments[0]
  const lastSeg = award.segments[award.segments.length - 1]
  const totalLagDays = award.segments.reduce((acc, s) => acc + (s.lagDays ?? 0), 0)

  const carrierCodes = [...new Set(award.segments.map((s) => s.airline.toUpperCase()))]
  const carrierLabel = carrierCodes.map((c) => lookupAirlineName(c, config)).join(' + ')
  const flightNums = award.segments.map((s) => s.flight).join(' · ')
  const primaryAircraft =
    award.segments.length === 1
      ? lookupAircraftName(firstSeg?.aircraft ?? null, config)
      : [...new Set(award.segments.map((s) => s.aircraft).filter(Boolean))].join(' / ')

  const stopCities =
    award.segments.length > 1
      ? award.segments.slice(0, -1).map((s) => s.toCity)
      : []

  const booking = buildExternalBookingLink(award, primaryCabin, quantity)

  // Build cabin offer boxes present on this itinerary
  const cabinOffers = CABIN_DISPLAY_ORDER.map((cabin) => ({
    cabin,
    offer: selectRepresentativeOfferForCabin(award.offers, cabin)
  })).filter((entry) => entry.offer !== null)

  return (
    <article className="rounded-2xl border border-slate-800 bg-slate-900/75 hover:border-slate-700/90 transition overflow-hidden">
      <div className="p-4 space-y-3.5">
        {/* Card Header: Program Badge + Operating Carrier + Freshness */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {showDateBadge && (
              <span className="px-2 py-0.5 rounded-md bg-sky-500/20 border border-sky-500/40 font-semibold text-sky-200">
                {formatCardDateBadge(award.date)}
              </span>
            )}
            <span className={`px-2 py-0.5 rounded-md font-bold tracking-wide ${theme.badge}`}>
              {award.engine} · {engineSummary?.name ?? award.engine}
            </span>
            <span className="font-semibold text-slate-200">{carrierLabel}</span>
            <span className="text-slate-400 font-mono">{flightNums}</span>
            {award.partner === 1 && (
              <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-[10px] font-medium text-violet-200">
                Partner Award
              </span>
            )}
            {primaryAircraft && (
              <span className="text-slate-400 hidden sm:inline">· {primaryAircraft}</span>
            )}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            {award.refreshWarning && (
              <span
                className="inline-flex items-center gap-1 text-amber-300"
                title={award.refreshWarning}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                Last refresh failed
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded bg-slate-950/80 border border-slate-800 px-2 py-0.5">
              <Clock className="w-3 h-3 text-slate-500" />
              {formatRelativeFreshness(award.capturedAt)}
            </span>
          </div>
        </div>

        {/* Main Row: Timeline on Left, Native-Currency Offer Boxes + Book Link on Right */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
          {/* Schedule & Route Timeline */}
          <div className="lg:col-span-5 flex items-center justify-between gap-3 bg-slate-950/60 border border-slate-800/80 rounded-xl px-4 py-3">
            <div>
              <div className="text-xl font-bold tracking-tight text-slate-100">
                {firstSeg?.departure ?? '—'}
              </div>
              <div className="text-xs font-mono font-semibold text-slate-400">
                {award.fromCity}
              </div>
            </div>

            <div className="flex-1 px-2 text-center">
              <div className="text-[11px] text-slate-400 font-medium">
                {formatDurationMinutes(award.duration)}
              </div>
              <div className="relative my-1.5 flex items-center">
                <div className="h-px bg-slate-700 flex-1" />
                <Plane className="w-3.5 h-3.5 text-sky-400 mx-1.5 shrink-0" />
                <div className="h-px bg-slate-700 flex-1" />
              </div>
              <div className="text-[11px] font-medium">
                {award.stops === 0 ? (
                  <span className="text-emerald-400">Nonstop</span>
                ) : (
                  <span className="text-amber-300">
                    {award.stops} {award.stops === 1 ? 'stop' : 'stops'}
                    {stopCities.length > 0 ? ` (${stopCities.join(', ')})` : ''}
                  </span>
                )}
              </div>
            </div>

            <div className="text-right">
              <div className="text-xl font-bold tracking-tight text-slate-100 inline-flex items-start gap-1">
                <span>{lastSeg?.arrival ?? '—'}</span>
                {totalLagDays !== 0 && (
                  <span className="text-[10px] font-semibold text-amber-300 mt-0.5">
                    {totalLagDays > 0 ? `+${totalLagDays}d` : `${totalLagDays}d`}
                  </span>
                )}
              </div>
              <div className="text-xs font-mono font-semibold text-slate-400">{award.toCity}</div>
            </div>
          </div>

          {/* Cabin Offer Boxes (Native Currencies Only) */}
          <div className="lg:col-span-5 flex flex-wrap items-stretch gap-2">
            {cabinOffers.map(({ cabin, offer }) => {
              if (!offer) return null
              const isWaitlist = offer.status === 'waitlisted'
              const isHighlighted = cabin === primaryCabin
              const seatText = isWaitlist
                ? 'Waitlisted'
                : offer.seatsExact === 1 && offer.seatsKnown !== null
                  ? `${offer.seatsKnown} ${offer.seatsKnown === 1 ? 'seat' : 'seats'}`
                  : offer.seatsKnown !== null
                    ? `${offer.seatsKnown}+ avail`
                    : 'Available'

              const pinKey = buildOfferPinKey(award, cabin)
              const isPinned = Boolean(pinnedKeys?.has(pinKey))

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
                          : 'border-slate-800 bg-slate-950/80'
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
                            {pointsUnitForEngine(award.engine)}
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
                            flightDesignators: flightNums
                          }),
                          isPinned
                        )
                      }
                      className={`mt-2 w-full inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition cursor-pointer ${
                        isPinned
                          ? 'border-sky-500 bg-sky-500 text-slate-950'
                          : 'border-slate-700/80 bg-slate-900/80 hover:border-sky-500/60 text-slate-300 hover:text-white'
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

          {/* Simple External Booking Link + Details Toggle */}
          <div className="lg:col-span-2 flex lg:flex-col items-center justify-end gap-2">
            <a
              href={booking.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 lg:w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-100 hover:bg-white px-3 py-2 text-xs font-semibold text-slate-950 transition"
              title="Opens airline page in a new browser tab without touching warm scraping Chrome sessions"
            >
              <span>{booking.label}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-800 bg-slate-950 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-300 transition cursor-pointer lg:w-full"
            >
              <span>{expanded ? 'Hide Details' : 'Flight Details'}</span>
              {expanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Expandable Segment-by-Segment Timeline */}
      {expanded && (
        <div className="border-t border-slate-800/80 bg-slate-950/70 px-4 py-3.5 space-y-2.5 text-xs">
          {award.segments.map((seg, idx) => {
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
                      {seg.lagDays ? ` (${seg.lagDays > 0 ? `+${seg.lagDays}d` : `${seg.lagDays}d`})` : ''}
                    </span>
                    {seg.duration !== null && (
                      <span className="text-slate-400">({formatDurationMinutes(seg.duration)})</span>
                    )}
                    {seg.cabin && (
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 capitalize">
                        {seg.cabin}
                        {seg.bookingCode ? ` (${seg.bookingCode})` : ''}
                      </span>
                    )}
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
