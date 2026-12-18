import { AlertCircle, Loader2 } from 'lucide-react'

import { getEngineTheme } from '../lib/engineTheme'
import type { AppConfig } from '../types'

interface LegendBarProps {
  config: AppConfig | null
  loading: boolean
  error: string | null
  awardCount: number
  offerCount: number
  matchingDays: number
}

export function LegendBar({
  config,
  loading,
  error,
  awardCount,
  offerCount,
  matchingDays
}: LegendBarProps) {
  const engines = config?.engines ?? []

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs">
      <div className="flex flex-wrap items-center gap-4 text-slate-300">
        {engines.map((engine) => {
          const theme = getEngineTheme(engine.id, engines)
          return (
            <span key={engine.id} className="inline-flex items-center gap-1.5">
              <span className={`w-2.5 h-2.5 rounded-sm inline-block ${theme.swatch}`} />
              {engine.id} ({engine.name})
            </span>
          )
        })}
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm border border-dashed border-amber-400 bg-amber-500/30 inline-block" />
          Waitlisted
        </span>
        <span className="inline-flex items-center gap-1.5 text-slate-400">
          <span className="w-2.5 h-2.5 rounded-sm border border-slate-700 bg-slate-900/60 inline-block" />
          Checked empty
        </span>
        <span className="inline-flex items-center gap-1.5 text-rose-300">
          <span className="w-2.5 h-2.5 rounded-sm border border-rose-500/60 bg-rose-950/40 inline-block" />
          Refresh failed
        </span>
        <span className="text-slate-400 hidden lg:inline">
          Cabins: <strong className="text-slate-200">F</strong> First ·{' '}
          <strong className="text-slate-200">J</strong> Business ·{' '}
          <strong className="text-slate-200">W</strong> Prem. Econ ·{' '}
          <strong className="text-slate-200">Y</strong> Economy
        </span>
      </div>

      <div className="flex items-center gap-3">
        {loading && (
          <span className="inline-flex items-center gap-1.5 text-sky-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Searching...
          </span>
        )}
        {error && (
          <span className="inline-flex items-center gap-1.5 text-rose-400">
            <AlertCircle className="w-3.5 h-3.5" />
            {error}
          </span>
        )}
        {!loading && !error && (
          <span className="text-slate-400">
            <strong className="text-slate-200">{awardCount}</strong> itineraries (
            <strong className="text-slate-200">{offerCount}</strong> offers) across{' '}
            <strong className="text-slate-200">{matchingDays}</strong>{' '}
            {matchingDays === 1 ? 'date' : 'dates'}
          </span>
        )}
      </div>
    </div>
  )
}
