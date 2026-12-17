import type { Cabin, CalendarMonth, DayEngineSummary } from '../types'

interface MultiMonthGridProps {
  months: CalendarMonth[]
  selectedDate: string | null
  onSelectDate: (date: string) => void
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const CABIN_SHORT: Record<Cabin, string> = {
  first: 'F',
  business: 'J',
  premium: 'W',
  economy: 'Y'
}

function pillStyle(summary: DayEngineSummary): string {
  const waitlistOnly = summary.confirmedCount === 0 && summary.waitlistedCount > 0
  if (waitlistOnly) {
    return 'border border-dashed border-amber-400/70 bg-amber-500/15 text-amber-200'
  }
  if (summary.engine === 'NH') {
    return 'border border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
  }
  if (summary.engine === 'CX') {
    return 'border border-blue-500/60 bg-blue-500/20 text-blue-200'
  }
  return 'border border-slate-500/60 bg-slate-700/40 text-slate-200'
}

export function MultiMonthGrid({
  months,
  selectedDate,
  onSelectDate
}: MultiMonthGridProps) {
  if (months.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-10 text-center text-sm text-slate-400">
        Enter a valid 3-letter origin/destination and date range to view the availability calendar.
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      {months.map((month) => (
        <div
          key={month.key}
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
              <div key={`empty-${month.key}-${idx}`} className="h-14" />
            ))}

            {month.days.map((day) => {
              const hasAwards = day.awards.length > 0
              const isSelected = selectedDate === day.date

              return (
                <button
                  key={day.date}
                  type="button"
                  disabled={!hasAwards}
                  onClick={() => hasAwards && onSelectDate(day.date)}
                  title={
                    hasAwards
                      ? `${day.date}: ${day.awards.length} award(s) — click to inspect`
                      : day.date
                  }
                  className={`h-14 rounded-lg p-1 flex flex-col justify-between text-left transition-all ${
                    isSelected
                      ? 'ring-2 ring-sky-400 bg-sky-500/15 border border-sky-400/60'
                      : hasAwards
                        ? 'border border-slate-700/90 bg-slate-950/90 hover:border-slate-500 hover:bg-slate-800/80 cursor-pointer'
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
                    {day.awards.length > 0 && (
                      <span className="text-[10px] text-slate-400 tabular-nums leading-none">
                        {day.awards.length}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-col gap-0.5 w-full overflow-hidden">
                    {day.summaries.slice(0, 2).map((s) => (
                      <div
                        key={s.engine}
                        className={`px-1 py-px rounded text-[10px] leading-tight font-mono truncate ${pillStyle(s)}`}
                      >
                        {s.engine} {s.cabins.map((c) => CABIN_SHORT[c]).join('/')}
                        {s.hasInbound && !s.hasOutbound ? ' ←' : ''}
                      </div>
                    ))}
                    {day.summaries.length > 2 && (
                      <div className="text-[10px] text-slate-400 leading-none">
                        +{day.summaries.length - 2} more
                      </div>
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
