import { ArrowRight, Pin, X } from 'lucide-react'

import { getEngineTheme } from '../lib/engineTheme'
import { getArrivalInfo, getLongestSegmentCabin } from '../lib/pairing'
import type { AppConfig, AwardWithSegments } from '../types'

interface PinnedOutboundBarProps {
  pinnedOutbound: AwardWithSegments
  config: AppConfig | null
  onInspect: (date: string) => void
  onClear: () => void
}

export function PinnedOutboundBar({
  pinnedOutbound,
  config,
  onInspect,
  onClear
}: PinnedOutboundBarProps) {
  const theme = getEngineTheme(pinnedOutbound.engine, config?.engines)
  const arrival = getArrivalInfo(pinnedOutbound)
  const firstSeg = pinnedOutbound.segments[0]
  const flightLabel = pinnedOutbound.segments.map((s) => s.flight).join(' · ')
  const longestCabin = getLongestSegmentCabin(pinnedOutbound)

  return (
    <div className="rounded-xl border border-sky-500/40 bg-sky-950/30 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex items-center gap-1 font-semibold text-sky-300">
          <Pin className="w-3.5 h-3.5" />
          Pinned Outbound
        </span>
        <span className={`px-2 py-0.5 rounded font-semibold ${theme.badge}`}>
          {pinnedOutbound.engine}
        </span>
        <span className="font-mono text-slate-100 font-semibold">
          {pinnedOutbound.fromCity} <ArrowRight className="w-3 h-3 inline text-slate-400" />{' '}
          {pinnedOutbound.toCity}
        </span>
        {flightLabel && <span className="font-mono text-slate-300">{flightLabel}</span>}
        <span className="text-slate-300">
          Departs <strong className="text-slate-100 font-mono">{pinnedOutbound.date}</strong>{' '}
          {firstSeg?.departure ?? ''} · Arrives{' '}
          <strong className="text-slate-100 font-mono">{arrival.arrivalDate}</strong>{' '}
          {arrival.arrivalTime}
        </span>
        <span className="px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-200 capitalize">
          Longest leg: {longestCabin}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onInspect(pinnedOutbound.date)}
          className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 cursor-pointer"
        >
          View {pinnedOutbound.date}
        </button>
        <button
          type="button"
          onClick={onClear}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          Clear pin
        </button>
      </div>
    </div>
  )
}
