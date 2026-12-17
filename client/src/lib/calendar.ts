import type {
  Cabin,
  CalendarDay,
  CalendarMonth,
  DayEngineSummary,
  FilteredAward
} from '../types'

const MAX_MONTHS = 13

const MONTH_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC'
})

const CABIN_ORDER: Record<Cabin, number> = {
  first: 0,
  business: 1,
  premium: 2,
  economy: 3
}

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

function summarizeDayAwards(awards: FilteredAward[]): DayEngineSummary[] {
  const byEngine = new Map<
    string,
    {
      cabins: Set<Cabin>
      confirmedCount: number
      waitlistedCount: number
      hasOutbound: boolean
      hasInbound: boolean
    }
  >()

  for (const award of awards) {
    const engine = award.engine.toUpperCase()
    let entry = byEngine.get(engine)
    if (!entry) {
      entry = {
        cabins: new Set<Cabin>(),
        confirmedCount: 0,
        waitlistedCount: 0,
        hasOutbound: false,
        hasInbound: false
      }
      byEngine.set(engine, entry)
    }

    const hasConfirmed = award.parsedFares.some((f) => !f.waitlisted)
    const hasWaitlisted = award.parsedFares.some((f) => f.waitlisted)
    if (hasConfirmed) entry.confirmedCount += 1
    if (hasWaitlisted && !hasConfirmed) entry.waitlistedCount += 1
    else if (hasWaitlisted) entry.waitlistedCount += 1

    for (const f of award.parsedFares) {
      entry.cabins.add(f.cabin ?? award.cabin)
    }
    if (entry.cabins.size === 0) {
      entry.cabins.add(award.cabin)
    }

    if (award.leg === 'inbound') entry.hasInbound = true
    else entry.hasOutbound = true
  }

  return [...byEngine.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([engine, data]) => ({
      engine,
      cabins: [...data.cabins].sort((a, b) => CABIN_ORDER[a] - CABIN_ORDER[b]),
      confirmedCount: data.confirmedCount,
      waitlistedCount: data.waitlistedCount,
      hasOutbound: data.hasOutbound,
      hasInbound: data.hasInbound
    }))
}

export function buildCalendarMonths(
  startDate: string,
  endDate: string,
  awards: FilteredAward[],
  todayIso = todayLocalIso()
): CalendarMonth[] {
  const start = parseIsoDateUtc(startDate)
  const end = parseIsoDateUtc(endDate)
  if (!start || !end) return []

  const startTotal = start.year * 12 + start.month
  const endTotal = end.year * 12 + end.month
  if (endTotal < startTotal) return []

  const awardsByDate = new Map<string, FilteredAward[]>()
  for (const award of awards) {
    let list = awardsByDate.get(award.date)
    if (!list) {
      list = []
      awardsByDate.set(award.date, list)
    }
    list.push(award)
  }

  const months: CalendarMonth[] = []
  const monthCount = Math.min(MAX_MONTHS, endTotal - startTotal + 1)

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
      const dayAwards = awardsByDate.get(iso) ?? []
      days.push({
        date: iso,
        dayOfMonth: d,
        isWeekend: dow === 0 || dow === 6,
        isToday: iso === todayIso,
        awards: dayAwards,
        summaries: summarizeDayAwards(dayAwards)
      })
    }

    months.push({
      key,
      label,
      year,
      month,
      startDay,
      days
    })
  }

  return months
}
