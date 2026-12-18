import type {
  CalendarDay,
  CalendarDaySummary,
  CalendarMonth,
  CalendarResponse,
  CalendarWindow,
  CoverageState,
  DateCoverageEntry
} from '../types'

export const MAX_MONTHS = 13

const MONTH_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC'
})

const SPOKEN_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC'
})

function parseIsoDateUtc(dateStr: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const d = new Date(Date.UTC(year, month, day))
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month ||
    d.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

function formatIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function todayLocalIso(): string {
  const now = new Date()
  return formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate())
}

function deriveDayCoverageState(
  summary: CalendarDaySummary | null,
  coverage: DateCoverageEntry[]
): { state: CoverageState; hasWarning: boolean } {
  const hasWarning =
    (summary?.summaries.some((s) => s.hasStaleWarning || s.hasRefreshFailureWarning) ?? false) ||
    coverage.some((c) => c.state === 'failed' || c.state === 'stale' || c.lastAttemptStatus === 'failed')

  if (summary && summary.awardCount > 0) {
    if (coverage.some((c) => c.state === 'stale')) {
      return { state: 'stale', hasWarning: true }
    }
    return { state: 'available', hasWarning }
  }

  if (coverage.some((c) => c.state === 'failed')) {
    return { state: 'failed', hasWarning: true }
  }
  if (coverage.some((c) => c.state === 'stale')) {
    return { state: 'stale', hasWarning: true }
  }
  if (coverage.some((c) => c.state === 'checked-empty')) {
    return { state: 'checked-empty', hasWarning }
  }
  return { state: 'unchecked', hasWarning }
}

function buildSpokenDayAriaLabel(
  isoDate: string,
  summary: CalendarDaySummary | null,
  coverageState: CoverageState,
  coverage: DateCoverageEntry[]
): string {
  const parsed = parseIsoDateUtc(isoDate)
  const spokenDate = parsed
    ? SPOKEN_DATE_FORMATTER.format(new Date(Date.UTC(parsed.year, parsed.month, parsed.day)))
    : isoDate

  if (summary && summary.awardCount > 0) {
    const dirs = new Set<string>()
    for (const s of summary.summaries) {
      if (s.hasOutbound) dirs.add('outbound')
      if (s.hasInbound) dirs.add('return')
    }
    const dirText = dirs.size > 0 ? [...dirs].join(' and ') : 'available'
    const progText = summary.summaries
      .map((s) => {
        const status = s.confirmedCount > 0 ? `${s.confirmedCount} open` : `${s.waitlistedCount} waitlisted`
        return `${s.engine} ${s.cabins.join('/')} (${status})`
      })
      .join(', ')
    const warnText = coverage.some((c) => c.lastAttemptStatus === 'failed')
      ? ', refresh warning'
      : coverageState === 'stale'
        ? ', stale cache'
        : ''
    return `${spokenDate}, ${dirText}: ${summary.awardCount} itineraries, ${progText}${warnText}`
  }

  switch (coverageState) {
    case 'checked-empty':
      return `${spokenDate}, checked, no matching awards found`
    case 'failed':
      return `${spokenDate}, search failed, click to inspect error`
    case 'stale':
      return `${spokenDate}, stale cache, no matching awards`
    default:
      return `${spokenDate}, unchecked`
  }
}

export function buildCalendarWindow(
  startDate: string,
  endDate: string,
  calendarData: CalendarResponse | null,
  todayIso = todayLocalIso()
): CalendarWindow {
  const start = parseIsoDateUtc(startDate)
  const end = parseIsoDateUtc(endDate)
  if (!start || !end) {
    return {
      months: [],
      totalMonthsInRange: 0,
      isWindowCapped: false,
      displayedStartDate: startDate,
      displayedEndDate: endDate,
      nextWindowStartDate: null,
      prevWindowStartDate: null
    }
  }

  const startTotal = start.year * 12 + start.month
  const endTotal = end.year * 12 + end.month
  if (endTotal < startTotal) {
    return {
      months: [],
      totalMonthsInRange: 0,
      isWindowCapped: false,
      displayedStartDate: startDate,
      displayedEndDate: endDate,
      nextWindowStartDate: null,
      prevWindowStartDate: null
    }
  }

  const totalMonthsInRange = endTotal - startTotal + 1
  const monthCount = Math.min(MAX_MONTHS, totalMonthsInRange)
  const isWindowCapped = totalMonthsInRange > MAX_MONTHS

  const months: CalendarMonth[] = []
  for (let offset = 0; offset < monthCount; offset++) {
    const total = startTotal + offset
    const year = Math.floor(total / 12)
    const month = total % 12
    const firstUtc = new Date(Date.UTC(year, month, 1))
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
    const startDay = firstUtc.getUTCDay()
    const label = MONTH_FORMATTER.format(firstUtc)
    const key = `${year}-${String(month + 1).padStart(2, '0')}`

    const days: CalendarDay[] = []
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = formatIsoDate(year, month, d)
      const dow = new Date(Date.UTC(year, month, d)).getUTCDay()
      const summary = calendarData?.days[iso] ?? null
      const coverage = calendarData?.coverage[iso] ?? []
      const { state: coverageState, hasWarning } = deriveDayCoverageState(summary, coverage)
      days.push({
        date: iso,
        dayOfMonth: d,
        isWeekend: dow === 0 || dow === 6,
        isToday: iso === todayIso,
        summary,
        coverage,
        coverageState,
        hasWarning,
        ariaLabel: buildSpokenDayAriaLabel(iso, summary, coverageState, coverage)
      })
    }

    months.push({ key, label, year, month, startDay, days })
  }

  const displayedStartDate = months[0]?.days[0]?.date ?? startDate
  const lastMonth = months[months.length - 1]
  const displayedEndDate =
    lastMonth?.days[lastMonth.days.length - 1]?.date ?? endDate

  let nextWindowStartDate: string | null = null
  if (isWindowCapped) {
    const nextTotal = startTotal + MAX_MONTHS
    nextWindowStartDate = formatIsoDate(Math.floor(nextTotal / 12), nextTotal % 12, 1)
  }

  const prevTotal = startTotal - MAX_MONTHS
  const prevWindowStartDate = formatIsoDate(Math.floor(prevTotal / 12), prevTotal % 12, 1)

  return {
    months,
    totalMonthsInRange,
    isWindowCapped,
    displayedStartDate,
    displayedEndDate,
    nextWindowStartDate,
    prevWindowStartDate
  }
}

export function computeNextFocusedDate(
  currentDate: string,
  key: string,
  minDate: string,
  maxDate: string
): string | null {
  const parsed = parseIsoDateUtc(currentDate)
  if (!parsed) return null

  const d = new Date(Date.UTC(parsed.year, parsed.month, parsed.day))
  switch (key) {
    case 'ArrowLeft':
      d.setUTCDate(d.getUTCDate() - 1)
      break
    case 'ArrowRight':
      d.setUTCDate(d.getUTCDate() + 1)
      break
    case 'ArrowUp':
      d.setUTCDate(d.getUTCDate() - 7)
      break
    case 'ArrowDown':
      d.setUTCDate(d.getUTCDate() + 7)
      break
    case 'PageUp': {
      const targetDay = d.getUTCDate()
      d.setUTCDate(1)
      d.setUTCMonth(d.getUTCMonth() - 1)
      const maxDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
      d.setUTCDate(Math.min(targetDay, maxDay))
      break
    }
    case 'PageDown': {
      const targetDay = d.getUTCDate()
      d.setUTCDate(1)
      d.setUTCMonth(d.getUTCMonth() + 1)
      const maxDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
      d.setUTCDate(Math.min(targetDay, maxDay))
      break
    }
    case 'Home':
      d.setUTCDate(1)
      break
    case 'End':
      d.setUTCMonth(d.getUTCMonth() + 1, 0)
      break
    default:
      return null
  }

  const candidate = formatIsoDate(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  if (candidate < minDate) return minDate
  if (candidate > maxDate) return maxDate
  return candidate
}
