import { useEffect, useMemo, useState } from 'react'
import { Compass } from 'lucide-react'

import { fetchConfig, fetchStats, searchAwards } from './api'
import { AwardDetailDrawer } from './components/AwardDetailDrawer'
import { LegendBar } from './components/LegendBar'
import { MultiMonthGrid } from './components/MultiMonthGrid'
import { SearchBar } from './components/SearchBar'
import { useSearchSettings } from './hooks/useSearchSettings'
import { buildCalendarMonths } from './lib/calendar'
import { extractOperatingAirlines, filterAwards } from './lib/filters'
import type { AppConfig, AwardWithSegments, DbStats } from './types'

function isValidIata(code: string): boolean {
  return /^[A-Z0-9]{3}$/.test(code.trim().toUpperCase())
}

function isValidDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [stats, setStats] = useState<DbStats | null>(null)
  const [rawAwards, setRawAwards] = useState<AwardWithSegments[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)

  const { filters, updateFilters, applyCachedRoute } = useSearchSettings(stats)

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

  // Query backend whenever server-level search parameters change
  useEffect(() => {
    if (
      !isValidIata(filters.fromCity) ||
      !isValidIata(filters.toCity) ||
      !isValidDate(filters.startDate) ||
      !isValidDate(filters.endDate) ||
      filters.endDate < filters.startDate
    ) {
      setRawAwards([])
      return
    }

    const controller = new AbortController()
    setLoading(true)
    setError(null)

    searchAwards(
      {
        fromCity: filters.fromCity,
        toCity: filters.toCity,
        startDate: filters.startDate,
        endDate: filters.endDate,
        direction: filters.direction,
        quantity: filters.quantity,
        cabins: filters.cabins,
        engines: filters.selectedEngines
      },
      controller.signal
    )
      .then((results) => {
        setRawAwards(results)
        setLoading(false)
      })
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return
        setError((err as Error).message || 'Search failed')
        setLoading(false)
      })

    return () => controller.abort()
  }, [
    filters.fromCity,
    filters.toCity,
    filters.startDate,
    filters.endDate,
    filters.direction,
    filters.quantity,
    filters.cabins,
    filters.selectedEngines
  ])

  const operatingAirlines = useMemo(
    () => extractOperatingAirlines(rawAwards, config?.airlines ?? []),
    [rawAwards, config]
  )

  const filteredAwards = useMemo(
    () => filterAwards(rawAwards, filters, config),
    [rawAwards, filters, config]
  )

  const months = useMemo(
    () => buildCalendarMonths(filters.startDate, filters.endDate, filteredAwards),
    [filters.startDate, filters.endDate, filteredAwards]
  )

  const matchingDays = useMemo(() => {
    const dates = new Set(filteredAwards.map((a) => a.date))
    return dates.size
  }, [filteredAwards])

  const selectedDayAwards = useMemo(
    () =>
      selectedDate ? filteredAwards.filter((a) => a.date === selectedDate) : [],
    [selectedDate, filteredAwards]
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
              Database: <strong className="text-slate-200">{stats.totalAwards}</strong> awards cached
            </div>
          )}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-5 space-y-4">
        <SearchBar
          filters={filters}
          config={config}
          stats={stats}
          operatingAirlines={operatingAirlines}
          onUpdate={updateFilters}
          onSelectCachedRoute={applyCachedRoute}
        />

        <LegendBar
          loading={loading}
          error={error}
          awardCount={filteredAwards.length}
          matchingDays={matchingDays}
        />

        <MultiMonthGrid
          months={months}
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
        />
      </main>

      <AwardDetailDrawer
        selectedDate={selectedDate}
        awards={selectedDayAwards}
        config={config}
        onClose={() => setSelectedDate(null)}
      />
    </div>
  )
}

export default App
