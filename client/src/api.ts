import type { AppConfig, AwardWithSegments, Cabin, DbStats, Direction } from './types'

export interface SearchApiParams {
  fromCity: string
  toCity: string
  startDate: string
  endDate: string
  direction: Direction
  quantity: number
  cabins: Cabin[]
  engines?: string[]
}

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

export function fetchConfig(signal?: AbortSignal): Promise<AppConfig> {
  return fetchJson<AppConfig>('/api/config', signal)
}

export function fetchStats(signal?: AbortSignal): Promise<DbStats> {
  return fetchJson<DbStats>('/api/stats', signal)
}

export function searchAwards(
  params: SearchApiParams,
  signal?: AbortSignal
): Promise<AwardWithSegments[]> {
  const query = new URLSearchParams({
    fromCity: params.fromCity.trim().toUpperCase(),
    toCity: params.toCity.trim().toUpperCase(),
    startDate: params.startDate,
    endDate: params.endDate,
    direction: params.direction,
    quantity: String(params.quantity)
  })
  if (params.cabins.length > 0) {
    query.set('cabin', params.cabins.join(','))
  }
  if (params.engines && params.engines.length > 0) {
    query.set('engine', params.engines.join(','))
  }
  return fetchJson<AwardWithSegments[]>(`/api/search?${query.toString()}`, signal)
}
