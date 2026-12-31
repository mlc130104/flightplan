import { FastForward, Loader2 } from 'lucide-react'

import { getEngineTheme } from '../lib/engineTheme'
import { formatRelativeFreshness } from '../lib/ota'
import type { AppConfig, RibbonDayItem, RibbonResponse } from '../types'

interface SevenDayRibbonProps {
  ribbon: RibbonResponse | null
  loading: boolean
  scanStartDate: string
  scanEndDate: string
  selectedWindowDay: string | null
  config: AppConfig | null
  canFetchLive: boolean
  isJobRunning: boolean
  onSelectDay: (date: string | null) => void
  onStepFetchDates: (radius: 1 | 3) => void
}

function formatRibbonDayHeader(isoDate: string): { weekday: string; monthDay: string } {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const weekday = dt.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
  const monthDay = dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  })
  return { weekday, monthDay }
}

export function SevenDayRibbon({
  ribbon,
  loading,
  scanStartDate,
  scanEndDate,
  selectedWindowDay,
  config,
  canFetchLive,
  isJobRunning,
  onSelectDay,
  onStepFetchDates
}: SevenDayRibbonProps) {
  const days: RibbonDayItem[] = ribbon?.days ?? []
  const isMultiDayRange = scanEndDate > scanStartDate
  const totalWindowAwards = days.reduce((sum, d) => sum + d.awardCount, 0)

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-slate-200">
            {isMultiDayRange
              ? `Target Scan Strip (${days.length}d · ${scanStartDate} → ${scanEndDate})`
              : '7-Day Context Ribbon'}
          </span>
          <span className="text-slate-500">·</span>
          <span className="text-slate-400">
            {isMultiDayRange
              ? 'Filter down to one day or view all days in your scan range'
              : 'Click any adjacent date to jump, or step live via arrow/upsell'}
          </span>
          {loading && <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin" />}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isMultiDayRange && (
            <button
              type="button"
              onClick={() => onSelectDay(null)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                selectedWindowDay === null
                  ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-300'
              }`}
            >
              Show All {days.length} Days ({totalWindowAwards})
            </button>
          )}

          {!isMultiDayRange && (
            <>
              <button
                type="button"
                disabled={!canFetchLive || isJobRunning}
                onClick={() => onStepFetchDates(1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 hover:border-sky-500/50 disabled:opacity-40 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition cursor-pointer"
              >
                <FastForward className="w-3 h-3 text-sky-400" />
                Fetch ±1d Live
              </button>
              <button
                type="button"
                disabled={!canFetchLive || isJobRunning}
                onClick={() => onStepFetchDates(3)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 hover:border-sky-500/50 disabled:opacity-40 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition cursor-pointer"
              >
                <FastForward className="w-3 h-3 text-sky-400" />
                Fetch ±3d Live
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        {days.map((day) => {
          const { weekday, monthDay } = formatRibbonDayHeader(day.date)
          const active = isMultiDayRange
            ? selectedWindowDay === day.date
            : day.date === scanStartDate

          return (
            <button
              key={day.date}
              type="button"
              onClick={() => {
                if (isMultiDayRange && selectedWindowDay === day.date) {
                  onSelectDay(null)
                } else {
                  onSelectDay(day.date)
                }
              }}
              className={`text-left rounded-xl border p-2.5 transition cursor-pointer flex flex-col justify-between min-h-[86px] ${
                active
                  ? 'border-sky-500 bg-sky-500/15 ring-1 ring-sky-500/40'
                  : day.awardCount > 0
                    ? 'border-slate-800 bg-slate-950/80 hover:border-slate-700'
                    : 'border-slate-800/70 bg-slate-950/40 hover:border-slate-700/80'
              }`}
            >
              <div className="flex items-center justify-between gap-1 w-full">
                <span
                  className={`text-xs font-semibold ${
                    active ? 'text-sky-200' : 'text-slate-200'
                  }`}
                >
                  {weekday}, {monthDay}
                </span>
                <div className="flex items-center gap-1">
                  {day.engines.map((e) => {
                    const theme = getEngineTheme(e.engine, config?.engines)
                    return (
                      <span
                        key={e.engine}
                        className={`w-2 h-2 rounded-full ${
                          e.hasOpen
                            ? theme.swatch
                            : e.hasWaitlisted
                              ? 'bg-amber-400'
                              : 'bg-slate-600'
                        }`}
                        title={`${e.engine}: ${
                          e.minMileage !== null ? `${e.minMileage.toLocaleString()} mi` : e.state
                        }`}
                      />
                    )
                  })}
                </div>
              </div>

              <div className="mt-2">
                {day.lowestMileage !== null ? (
                  <>
                    <div className="text-sm font-bold text-emerald-300 leading-tight">
                      {day.lowestMileage.toLocaleString()}{' '}
                      <span className="text-[11px] font-medium">pts/mi</span>
                    </div>
                    <div className="text-[10px] text-slate-400 truncate mt-0.5">
                      {day.lowestFees ? `+ ${day.lowestFees}` : `${day.awardCount} flights`} ·{' '}
                      {formatRelativeFreshness(day.latestCapturedAt)}
                    </div>
                  </>
                ) : day.awardCount > 0 ? (
                  <>
                    <div className="text-xs font-semibold text-emerald-300">
                      {day.awardCount} {day.awardCount === 1 ? 'flight' : 'flights'}
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      {formatRelativeFreshness(day.latestCapturedAt)}
                    </div>
                  </>
                ) : day.state === 'checked-empty' ? (
                  <>
                    <div className="text-xs font-medium text-slate-400">No seats</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      {formatRelativeFreshness(day.latestCapturedAt)}
                    </div>
                  </>
                ) : day.state === 'failed' ? (
                  <div className="text-xs font-medium text-rose-300">Check failed</div>
                ) : (
                  <div className="text-xs text-slate-500">Not checked</div>
                )}
              </div>
            </button>
          )
        })}
      </div>
    </section>
  )
}
