import { AlertCircle, Loader2 } from 'lucide-react'

interface LegendBarProps {
  loading: boolean
  error: string | null
  awardCount: number
  matchingDays: number
}

export function LegendBar({
  loading,
  error,
  awardCount,
  matchingDays
}: LegendBarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs">
      <div className="flex flex-wrap items-center gap-4 text-slate-300">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />
          NH (ANA Mileage Club)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-blue-500 inline-block" />
          CX (Cathay)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm border border-dashed border-amber-400 bg-amber-500/30 inline-block" />
          Waitlisted
        </span>
        <span className="text-slate-400 hidden sm:inline">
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
            <strong className="text-slate-200">{awardCount}</strong> awards across{' '}
            <strong className="text-slate-200">{matchingDays}</strong>{' '}
            {matchingDays === 1 ? 'date' : 'dates'}
          </span>
        )}
      </div>
    </div>
  )
}
