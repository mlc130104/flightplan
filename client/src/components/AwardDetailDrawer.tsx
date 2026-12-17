import { useEffect } from 'react'
import { ArrowRight, Clock, Plane, Users, X } from 'lucide-react'

import { formatDuration, formatMileage } from '../lib/filters'
import type { AppConfig, FilteredAward } from '../types'

interface AwardDetailDrawerProps {
  selectedDate: string | null
  awards: FilteredAward[]
  config: AppConfig | null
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
  awards,
  config,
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

  const outbound = awards.filter((a) => a.leg === 'outbound')
  const inbound = awards.filter((a) => a.leg === 'inbound')

  const renderAwardCard = (award: FilteredAward) => (
    <div
      key={award.id}
      className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded text-xs font-semibold ${
              award.engine === 'NH'
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/50'
                : 'bg-blue-500/20 text-blue-200 border border-blue-500/50'
            }`}
          >
            {award.engine}
          </span>
          <span className="text-sm font-semibold text-slate-100 font-mono">
            {award.fromCity} → {award.toCity}
          </span>
          <span
            className={`px-2 py-0.5 rounded border text-xs capitalize ${cabinBadgeClass(
              award.cabin
            )}`}
          >
            {award.cabin}
          </span>
          {award.mixed === 1 && (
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

        <div className="text-right">
          <div className="text-sm font-semibold text-slate-100 tabular-nums">
            {formatMileage(award.mileage)} mi
          </div>
          {award.fees && (
            <div className="text-xs text-slate-400">+ {award.fees}</div>
          )}
        </div>
      </div>

      {/* Fare tokens & summary metadata */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-1.5">
          {award.parsedFares.map((fare) => (
            <span
              key={fare.raw}
              className={`px-2 py-0.5 rounded font-mono border ${
                fare.waitlisted
                  ? 'border-dashed border-amber-400/70 bg-amber-500/15 text-amber-200'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              }`}
            >
              {fare.raw} · {fare.name} ({fare.waitlisted ? 'Waitlist' : 'Open'})
            </span>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <Users className="w-3.5 h-3.5" /> {award.quantity}{' '}
            {award.quantity === 1 ? 'seat' : 'seats'}
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" /> {formatDuration(award.duration)}
          </span>
          <span>
            {award.stops === 0
              ? 'Nonstop'
              : `${award.stops} ${award.stops === 1 ? 'stop' : 'stops'}`}
          </span>
        </div>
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

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        className="w-full max-w-2xl bg-slate-900 border-l border-slate-800 h-full overflow-y-auto p-5 space-y-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-100 font-mono">
              {selectedDate}
            </h2>
            <p className="text-xs text-slate-400">
              {awards.length} matching {awards.length === 1 ? 'award' : 'awards'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white hover:bg-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {awards.length === 0 ? (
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
                {outbound.map(renderAwardCard)}
              </div>
            )}

            {inbound.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Return ({inbound.length})
                </h3>
                {inbound.map(renderAwardCard)}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
