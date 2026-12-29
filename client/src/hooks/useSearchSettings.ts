import { useCallback, useEffect, useState } from 'react'

import {
  buildDefaultFilters,
  deriveRouteDateRange,
  sanitizePersistedFilters
} from '../lib/settings'
import type { AppConfig, DbStats, RouteStatRow, SearchFilters } from '../types'

const STORAGE_KEY = 'flightplan_v2_settings'

function loadInitialFilters(): { filters: SearchFilters; hadSavedSettings: boolean } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return { filters: buildDefaultFilters(), hadSavedSettings: false }
    }
    const parsed = JSON.parse(raw) as Partial<SearchFilters>
    return {
      hadSavedSettings: true,
      filters: sanitizePersistedFilters(parsed, null)
    }
  } catch {
    return { filters: buildDefaultFilters(), hadSavedSettings: false }
  }
}

export function useSearchSettings(stats: DbStats | null, config: AppConfig | null) {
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

  // Validate persisted engines against live engine registry
  useEffect(() => {
    if (!config) return
    setFilters((prev) => {
      const sanitized = sanitizePersistedFilters(prev, config)
      if (
        sanitized.selectedEngines.length === prev.selectedEngines.length &&
        sanitized.selectedEngines.every((e, i) => e === prev.selectedEngines[i])
      ) {
        return prev
      }
      return sanitized
    })
  }, [config])

  // If no saved settings existed, initialize route/dates from best cached route coverage in /api/stats
  useEffect(() => {
    if (autoSeededFromStats || !stats || stats.routes.length === 0) {
      return
    }
    const best = [...stats.routes].sort((a, b) => b.awardCount - a.awardCount)[0]
    const { startDate, endDate } = deriveRouteDateRange(stats, best.fromCity, best.toCity)

    setFilters((prev) => ({
      ...prev,
      fromCity: best.fromCity,
      toCity: best.toCity,
      fromCities: [best.fromCity],
      toCities: [best.toCity],
      startDate,
      endDate
    }))
    setAutoSeededFromStats(true)
  }, [autoSeededFromStats, stats])

  const updateFilters = useCallback((patch: Partial<SearchFilters>) => {
    setFilters((prev) => {
      const next: SearchFilters = { ...prev, ...patch }
      if (patch.fromCities && patch.fromCities.length > 0) {
        next.fromCities = patch.fromCities.slice(0, 4)
        next.fromCity = next.fromCities[0]
      } else if (patch.fromCity) {
        next.fromCity = patch.fromCity.trim().toUpperCase()
        next.fromCities = [next.fromCity]
      }
      if (patch.toCities && patch.toCities.length > 0) {
        next.toCities = patch.toCities.slice(0, 4)
        next.toCity = next.toCities[0]
      } else if (patch.toCity) {
        next.toCity = patch.toCity.trim().toUpperCase()
        next.toCities = [next.toCity]
      }
      return next
    })
  }, [])

  const applyCachedRoute = useCallback(
    (route: RouteStatRow) => {
      const { startDate, endDate } = deriveRouteDateRange(stats, route.fromCity, route.toCity)
      setFilters((prev) => ({
        ...prev,
        fromCity: route.fromCity,
        toCity: route.toCity,
        fromCities: [route.fromCity],
        toCities: [route.toCity],
        startDate,
        endDate,
        selectedAirlines: []
      }))
    },
    [stats]
  )

  return { filters, updateFilters, applyCachedRoute }
}
