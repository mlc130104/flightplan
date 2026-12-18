import type {
  AppConfig,
  CalendarResponse,
  DbStats,
  SearchFilters,
  SearchPageResult
} from './types'

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal })
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      const body = (await res.json()) as { error?: string }
      if (body?.error) {
        message = body.error
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(message)
  }
  return (await res.json()) as T
}

function buildFilterQuery(filters: SearchFilters): URLSearchParams {
  const query = new URLSearchParams({
    fromCity: filters.fromCity.trim().toUpperCase(),
    toCity: filters.toCity.trim().toUpperCase(),
    startDate: filters.startDate,
    endDate: filters.endDate,
    direction: filters.direction,
    quantity: String(filters.quantity),
    maxStops: String(filters.maxStops),
    showPartner: String(filters.showPartner),
    showWaitlisted: String(filters.showWaitlisted),
    showNonSaver: String(filters.showNonSaver),
    showMixedCabin: String(filters.showMixedCabin)
  })
  if (filters.cabins.length > 0) {
    query.set('cabin', filters.cabins.join(','))
  }
  if (filters.selectedEngines.length > 0) {
    query.set('engine', filters.selectedEngines.join(','))
  }
  if (filters.selectedAirlines.length > 0) {
    query.set('airline', filters.selectedAirlines.join(','))
  }
  return query
}

export function fetchConfig(signal?: AbortSignal): Promise<AppConfig> {
  return fetchJson<AppConfig>('/api/config', signal)
}

export function fetchStats(signal?: AbortSignal): Promise<DbStats> {
  return fetchJson<DbStats>('/api/stats', signal)
}

export function fetchCalendar(
  filters: SearchFilters,
  signal?: AbortSignal
): Promise<CalendarResponse> {
  const query = buildFilterQuery(filters)
  return fetchJson<CalendarResponse>(`/api/calendar?${query.toString()}`, signal)
}

export function searchAwardsPage(
  filters: SearchFilters,
  options: { date?: string; offset?: number; limit?: number } = {},
  signal?: AbortSignal
): Promise<SearchPageResult> {
  const query = buildFilterQuery(filters)
  if (options.date) {
    query.set('date', options.date)
  }
  if (options.offset !== undefined) {
    query.set('offset', String(options.offset))
  }
  if (options.limit !== undefined) {
    query.set('limit', String(options.limit))
  }
  return fetchJson<SearchPageResult>(`/api/search?${query.toString()}`, signal)
}
