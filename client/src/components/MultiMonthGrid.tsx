import { useState, type KeyboardEvent } from 'react'
import { AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react'

import { computeNextFocusedDate } from '../lib/calendar'
import { getEngineTheme } from '../lib/engineTheme'
import { isDateBeforeOutboundArrival } from '../lib/pairing'
import type {
  AppConfig,
  AwardWithSegments,
  Cabin,
  CalendarWindow,
  DayEngineSummary
} from '../types'

interface MultiMonthGridProps {
  window: CalendarWindow
  config: AppConfig | null
  selectedDate: string | null
  pinnedOutbound: AwardWithSegments | null
  onSelectDate: (date: string) => void
  onShiftWindow?: (nextStartDate: string) => void
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const CABIN_SHORT: Record<Cabin, string> = {
  first: 'F',
  business: 'J',
  premium: 'W',
  economy: 'Y'
}

function pillStyle(summary: DayEngineSummary, config: AppConfig | null): string {
  const waitlistOnly = summary.confirmedCount === 0 && summary.waitlistedCount > 0
  if (waitlistOnly) {
    return 'border border-dashed border-amber-400/70 bg-amber-500/15 text-amber-200'
  }
  return getEngineTheme(summary.engine, config?.engines).pill
}

export function MultiMonthGrid({
  window: calWindow,
  config,
  selectedDate,
  pinnedOutbound,
  onSelectDate,
  onShiftWindow
}: MultiMonthGridProps) {
  const [expandedDate, setExpandedDate] = useState<string | null>(null)
  const { months } = calWindow

  if (months.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-10 text-center text-sm text-slate-400">
        Enter a valid 3-letter origin/destination and date range to view the availability calendar.
      </div>
    )
  }

  const handleGridKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentDate: string) => {
    const nextDate = computeNextFocusedDate(
      currentDate,
      e.key,
      calWindow.displayedStartDate,
      calWindow.displayedEndDate
    )
    if (!nextDate) return
    e.preventDefault()
    const target = document.querySelector<HTMLButtonElement>(
      `button[data-date="${nextDate}"]`
    )
    target?.focus()
  }

  return (
    <div className="space-y-3">
      {calWindow.isWindowCapped && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>
            Showing <strong>{months.length}</strong> of{' '}
            <strong>{calWindow.totalMonthsInRange}</strong> months (
            <span className="font-mono">{calWindow.displayedStartDate}</span> to{' '}
            <span className="font-mono">{calWindow.displayedEndDate}</span>).
          </span>
          {calWindow.nextWindowStartDate && onShiftWindow && (
            <div className="flex items-center gap-2">
              {calWindow.prevWindowStartDate && (
                <button
                  type="button"
                  onClick={() => onShiftWindow(calWindow.prevWindowStartDate!)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-400/40 bg-slate-900/70 hover:bg-slate-800 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Prev window
                </button>
              )}
              <button
                type="button"
                onClick={() => onShiftWindow(calWindow.nextWindowStartDate!)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-400/40 bg-slate-900/70 hover:bg-slate-800 cursor-pointer"
              >
                Next window
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {months.map((month) => (
          <section
            key={month.key}
            aria-label={month.label}
            className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5"
          >
            <h2 className="text-sm font-semibold text-slate-100 text-center mb-2.5">
              {month.label}
            </h2>

            <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-slate-400 mb-1.5">
              {WEEKDAYS.map((day) => (
                <div key={day}>{day}</div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: month.startDay }).map((_, idx) => (
                <div key={`empty-${month.key}-${idx}`} className="h-16" />
              ))}

              {month.days.map((day) => {
                const awardCount = day.summary?.awardCount ?? 0
                const hasAwards = awardCount > 0
                const hasCoverage = day.coverage.length > 0
                const interactive = hasAwards || hasCoverage
                const isSelected = selectedDate === day.date
                const summaries = day.summary?.summaries ?? []
                const isExpanded = expandedDate === day.date
                const visibleSummaries = isExpanded ? summaries : summaries.slice(0, 2)
                const beforeOutboundArrival = isDateBeforeOutboundArrival(
                  day.date,
                  pinnedOutbound
                )

                return (
                  <div key={day.date} className="relative">
                    <button
                      type="button"
                      data-date={day.date}
                      aria-label={day.ariaLabel}
                      aria-pressed={isSelected}
                      onKeyDown={(e) => handleGridKeyDown(e, day.date)}
                      onClick={() => interactive && onSelectDate(day.date)}
                      title={day.ariaLabel}
                      className={`w-full h-16 rounded-lg p-1 flex flex-col justify-between text-left transition-all ${
                        isSelected
                          ? 'ring-2 ring-sky-400 bg-sky-500/15 border border-sky-400/60 cursor-pointer'
                          : hasAwards
                            ? beforeOutboundArrival
                              ? 'border border-rose-500/40 bg-slate-950/60 opacity-65 hover:opacity-100 cursor-pointer'
                              : 'border border-slate-700/90 bg-slate-950/90 hover:border-slate-500 hover:bg-slate-800/80 cursor-pointer'
                            : day.coverageState === 'failed'
                              ? 'border border-rose-500/50 bg-rose-950/20 text-rose-200 cursor-pointer'
                              : day.coverageState === 'checked-empty'
                                ? 'border border-slate-800/90 bg-slate-900/40 text-slate-500 cursor-pointer'
                                : day.isWeekend
                                  ? 'border border-slate-800/40 bg-slate-950/30 text-slate-600'
                                  : 'border border-slate-800/30 bg-slate-950/50 text-slate-500'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span
                          className={`text-xs leading-none tabular-nums ${
                            day.isToday
                              ? 'text-rose-400 font-bold'
                              : hasAwards
                                ? 'text-slate-100 font-semibold'
                                : ''
                          }`}
                        >
                          {day.dayOfMonth}
                        </span>

                        <div className="flex items-center gap-0.5">
                          {day.hasWarning && (
                            <AlertTriangle
                              className="w-2.5 h-2.5 text-amber-400"
                              aria-hidden="true"
                            />
                          )}
                          {hasAwards ? (
                            <span className="text-[10px] text-slate-400 tabular-nums leading-none">
                              {awardCount}
                            </span>
                          ) : day.coverageState === 'checked-empty' ? (
                            <span className="text-[9px] text-slate-500 leading-none">·</span>
                          ) : day.coverageState === 'failed' ? (
                            <span className="text-[9px] text-rose-400 leading-none">!</span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-col gap-0.5 w-full overflow-hidden">
                        {visibleSummaries.map((s) => (
                          <div
                            key={s.engine}
                            className={`px-1 py-px rounded text-[10px] leading-tight font-mono truncate ${pillStyle(
                              s,
                              config
                            )}`}
                          >
                            {s.engine} {s.cabins.map((c) => CABIN_SHORT[c]).join('/')}
                            {s.hasMixedCabinMismatch && s.longestCabins[0]
                              ? `→${CABIN_SHORT[s.longestCabins[0]]}`
                              : ''}
                            {s.hasInbound && !s.hasOutbound ? ' ←' : ''}
                          </div>
                        ))}
                        {summaries.length > 2 && !isExpanded && (
                          <span
                            onClick={(e) => {
                              e.stopPropagation()
                              setExpandedDate(day.date)
                              onSelectDate(day.date)
                            }}
                            className="text-[10px] text-sky-400 hover:text-sky-300 leading-none text-left cursor-pointer underline"
                          >
                            +{summaries.length - 2} more
                          </span>
                        )}
                      </div>
                    </button>
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
