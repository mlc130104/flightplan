import { useCallback, useEffect, useState } from 'react'

import type { Cabin, DbStats, RouteStatRow, SearchFilters } from '../types'

const STORAGE_KEY = 'flightplan_v2_settings'

const DEFAULT_FILTERS: SearchFilters = {
  fromCity: 'HKG',
  toCity: 'HND',
  startDate: '2027-01-01',
  endDate: '2027-03-31',
  direction: 'roundtrip',
  quantity: 1,
  cabins: ['first', 'business', 'premium', 'economy'],
  selectedEngines: [],
  selectedAirlines: [],
  maxStops: -1,
  showPartner: true,
  showWaitlisted: true,
  showNonSaver: true,
  showMixedCabin: true
}

const VALID_CABINS = new Set<Cabin>(['first', 'business', 'premium', 'economy'])

function loadInitialFilters(): { filters: SearchFilters; hadSavedSettings: boolean } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return { filters: DEFAULT_FILTERS, hadSavedSettings: false }
    }
    const parsed = JSON.parse(raw) as Partial<SearchFilters>
    const cabins = Array.isArray(parsed.cabins)
      ? parsed.cabins.filter((c): c is Cabin => VALID_CABINS.has(c))
      : DEFAULT_FILTERS.cabins

    return {
      hadSavedSettings: true,
      filters: {
        fromCity: typeof parsed.fromCity === 'string' ? parsed.fromCity.toUpperCase() : DEFAULT_FILTERS.fromCity,
        toCity: typeof parsed.toCity === 'string' ? parsed.toCity.toUpperCase() : DEFAULT_FILTERS.toCity,
        startDate: typeof parsed.startDate === 'string' ? parsed.startDate : DEFAULT_FILTERS.startDate,
        endDate: typeof parsed.endDate === 'string' ? parsed.endDate : DEFAULT_FILTERS.endDate,
        direction: parsed.direction === 'oneway' || parsed.direction === 'roundtrip' ? parsed.direction : DEFAULT_FILTERS.direction,
        quantity: typeof parsed.quantity === 'number' && parsed.quantity >= 1 && parsed.quantity <= 9 ? parsed.quantity : DEFAULT_FILTERS.quantity,
        cabins: cabins.length > 0 ? cabins : DEFAULT_FILTERS.cabins,
        selectedEngines: Array.isArray(parsed.selectedEngines) ? parsed.selectedEngines : [],
        selectedAirlines: Array.isArray(parsed.selectedAirlines) ? parsed.selectedAirlines : [],
        maxStops: typeof parsed.maxStops === 'number' ? parsed.maxStops : -1,
        showPartner: typeof parsed.showPartner === 'boolean' ? parsed.showPartner : true,
        showWaitlisted: typeof parsed.showWaitlisted === 'boolean' ? parsed.showWaitlisted : true,
        showNonSaver: typeof parsed.showNonSaver === 'boolean' ? parsed.showNonSaver : true,
        showMixedCabin: typeof parsed.showMixedCabin === 'boolean' ? parsed.showMixedCabin : true
      }
    }
  } catch {
    return { filters: DEFAULT_FILTERS, hadSavedSettings: false }
  }
}

export function useSearchSettings(stats: DbStats | null) {
  const [initial] = useState(loadInitialFilters)
  const [filters, setFilters] = useState<SearchFilters>(initial.filters)
  const [autoSeededFromStats, setAutoSeededFromStats] = useState(initial.hadSavedSettings)

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(filters))
    } catch {
      // ignore storage quota errors
    }
  }, [filters])

  // If no saved settings existed, initialize route/dates from first cached route in /api/stats
  useEffect(() => {
    if (autoSeededFromStats || !stats || stats.routes.length === 0) {
      return
    }
    const best = [...stats.routes].sort((a, b) => b.awardCount - a.awardCount)[0]
    const samePairRoutes = stats.routes.filter(
      (r) =>
        (r.fromCity === best.fromCity && r.toCity === best.toCity) ||
        (r.fromCity === best.toCity && r.toCity === best.fromCity)
    )
    const minDate = samePairRoutes.reduce((min, r) => (r.minDate < min ? r.minDate : min), best.minDate)
    const maxDate = samePairRoutes.reduce((max, r) => (r.maxDate > max ? r.maxDate : max), best.maxDate)

    setFilters((prev) => ({
      ...prev,
      fromCity: best.fromCity,
      toCity: best.toCity,
      startDate: minDate,
      endDate: maxDate
    }))
    setAutoSeededFromStats(true)
  }, [autoSeededFromStats, stats])

  const updateFilters = useCallback((patch: Partial<SearchFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }))
  }, [])

  const applyCachedRoute = useCallback((route: RouteStatRow) => {
    setFilters((prev) => ({
      ...prev,
      fromCity: route.fromCity,
      toCity: route.toCity,
      startDate: route.minDate,
      endDate: route.maxDate,
      selectedAirlines: []
    }))
  }, [])

  return { filters, updateFilters, applyCachedRoute }
}
