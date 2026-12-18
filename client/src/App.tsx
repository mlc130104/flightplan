import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Compass } from 'lucide-react'

import { fetchCalendar, fetchConfig, fetchStats, searchAwardsPage } from './api'
import { AwardDetailDrawer } from './components/AwardDetailDrawer'
import { LegendBar } from './components/LegendBar'
import { MultiMonthGrid } from './components/MultiMonthGrid'
import { PinnedOutboundBar } from './components/PinnedOutboundBar'
import { SearchBar } from './components/SearchBar'
import { useSearchSettings } from './hooks/useSearchSettings'
import { buildCalendarWindow } from './lib/calendar'
import type {
  AppConfig,
  AwardWithSegments,
  CalendarResponse,
  DbStats
} from './types'

const DRAWER_PAGE_SIZE = 50

function isValidIata(code: string): boolean {
  return /^[A-Z0-9]{3}$/.test(code.trim().toUpperCase())
}

function isValidDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function addMonthsIso(isoDate: string, monthsDelta: number): string {
  const [y, m] = isoDate.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + monthsDelta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [stats, setStats] = useState<DbStats | null>(null)
  const [calendarData, setCalendarData] = useState<CalendarResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [drawerItems, setDrawerItems] = useState<AwardWithSegments[]>([])
  const [drawerTotal, setDrawerTotal] = useState(0)
  const [drawerHasMore, setDrawerHasMore] = useState(false)
  const [drawerTruncated, setDrawerTruncated] = useState(false)
  const [drawerLoading, setDrawerLoading] = useState(false)
  const [pinnedOutbound, setPinnedOutbound] = useState<AwardWithSegments | null>(null)

  const lastFocusedDateRef = useRef<string | null>(null)
  const { filters, updateFilters, applyCachedRoute } = useSearchSettings(stats, config)

  // Load config and stats on startup
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      fetchConfig(controller.signal),
      fetchStats(controller.signal)
    ])
      .then(([cfg, st]) => {
        setConfig(cfg)
        setStats(st)
      })
      .catch((err) => {
        if ((err as Error).name !== 'AbortError') {
          setError((err as Error).message || 'Failed to load server configuration')
        }
      })
    return () => controller.abort()
  }, [])

  // Clear pinned outbound if route changes
  useEffect(() => {
    setPinnedOutbound(null)
  }, [filters.fromCity, filters.toCity])

  // Query untruncated calendar summaries & coverage whenever any filter changes
  useEffect(() => {
    if (
      !isValidIata(filters.fromCity) ||
      !isValidIata(filters.toCity) ||
      !isValidDate(filters.startDate) ||
      !isValidDate(filters.endDate) ||
      filters.endDate < filters.startDate
    ) {
      setCalendarData(null)
      return
    }

    const controller = new AbortController()
    setLoading(true)
    setError(null)

    fetchCalendar(filters, controller.signal)
      .then((res) => {
        setCalendarData(res)
        setLoading(false)
      })
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return
        setError((err as Error).message || 'Search failed')
        setLoading(false)
      })

    return () => controller.abort()
  }, [filters])

  // Load paged itineraries for selected date
  useEffect(() => {
    if (!selectedDate) {
      setDrawerItems([])
      setDrawerTotal(0)
      setDrawerHasMore(false)
      setDrawerTruncated(false)
      return
    }

    const controller = new AbortController()
    setDrawerLoading(true)
    searchAwardsPage(
      filters,
      { date: selectedDate, offset: 0, limit: DRAWER_PAGE_SIZE },
      controller.signal
    )
      .then((page) => {
        setDrawerItems(page.items)
        setDrawerTotal(page.total)
        setDrawerHasMore(page.hasMore)
        setDrawerTruncated(page.truncated)
        setDrawerLoading(false)
      })
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return
        setDrawerLoading(false)
      })

    return () => controller.abort()
  }, [selectedDate, filters])

  const handleSelectDate = useCallback((date: string) => {
    lastFocusedDateRef.current = date
    setSelectedDate(date)
  }, [])

  const handleCloseDrawer = useCallback(() => {
    const restoreDate = lastFocusedDateRef.current
    setSelectedDate(null)
    if (restoreDate) {
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLButtonElement>(
          `button[data-date="${restoreDate}"]`
        )
        el?.focus()
      })
    }
  }, [])

  const handleLoadMore = useCallback(() => {
    if (!selectedDate || drawerLoading || !drawerHasMore) return
    setDrawerLoading(true)
    searchAwardsPage(filters, {
      date: selectedDate,
      offset: drawerItems.length,
      limit: DRAWER_PAGE_SIZE
    })
      .then((page) => {
        setDrawerItems((prev) => [...prev, ...page.items])
        setDrawerTotal(page.total)
        setDrawerHasMore(page.hasMore)
        setDrawerTruncated(page.truncated)
        setDrawerLoading(false)
      })
      .catch(() => {
        setDrawerLoading(false)
      })
  }, [selectedDate, drawerLoading, drawerHasMore, filters, drawerItems.length])

  const handleShiftWindow = useCallback(
    (nextStartDate: string) => {
      const nextEnd =
        filters.endDate < nextStartDate
          ? addMonthsIso(nextStartDate, 3)
          : filters.endDate
      updateFilters({ startDate: nextStartDate, endDate: nextEnd })
    },
    [filters.endDate, updateFilters]
  )

  const calendarWindow = useMemo(
    () => buildCalendarWindow(filters.startDate, filters.endDate, calendarData),
    [filters.startDate, filters.endDate, calendarData]
  )

  const matchingDays = useMemo(
    () => Object.keys(calendarData?.days ?? {}).length,
    [calendarData]
  )

  const selectedDayCoverage = useMemo(
    () => (selectedDate && calendarData?.coverage[selectedDate]) || [],
    [selectedDate, calendarData]
  )

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400">
              <Compass className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-slate-100 leading-none">
                Flightplan
              </h1>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Award Availability Explorer
              </p>
            </div>
          </div>

          {stats && (
            <div className="text-xs text-slate-400 hidden sm:block">
              Database: <strong className="text-slate-200">{stats.totalAwards}</strong> awards (
              <strong className="text-slate-200">{stats.totalOffers}</strong> offers) cached
            </div>
          )}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-5 space-y-4">
        <SearchBar
          filters={filters}
          config={config}
          stats={stats}
          operatingAirlines={calendarData?.operatingAirlines ?? []}
          onUpdate={updateFilters}
          onSelectCachedRoute={applyCachedRoute}
        />

        <LegendBar
          config={config}
          loading={loading}
          error={error}
          awardCount={calendarData?.totalMatchingAwards ?? 0}
          offerCount={calendarData?.totalMatchingOffers ?? 0}
          matchingDays={matchingDays}
        />

        {pinnedOutbound && (
          <PinnedOutboundBar
            pinnedOutbound={pinnedOutbound}
            config={config}
            onInspect={handleSelectDate}
            onClear={() => setPinnedOutbound(null)}
          />
        )}

        <MultiMonthGrid
          window={calendarWindow}
          config={config}
          selectedDate={selectedDate}
          pinnedOutbound={pinnedOutbound}
          onSelectDate={handleSelectDate}
          onShiftWindow={handleShiftWindow}
        />
      </main>

      <AwardDetailDrawer
        selectedDate={selectedDate}
        searchFromCity={filters.fromCity}
        searchToCity={filters.toCity}
        direction={filters.direction}
        awards={drawerItems}
        totalCount={drawerTotal}
        hasMore={drawerHasMore}
        truncated={drawerTruncated}
        loading={drawerLoading}
        coverage={selectedDayCoverage}
        config={config}
        pinnedOutbound={pinnedOutbound}
        onPinOutbound={(award) =>
          setPinnedOutbound((prev) => (prev?.id === award.id ? null : award))
        }
        onLoadMore={handleLoadMore}
        onClose={handleCloseDrawer}
      />
    </div>
  )
}

export default App
