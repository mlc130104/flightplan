import type {
  AccountStatusSummary,
  AirportSearchItem,
  AppConfig,
  Cabin,
  CalendarResponse,
  DbStats,
  ExportTransferDownloadResult,
  ExportTransferParams,
  ImportBundleSummary,
  ImportCapturePayload,
  ImportCaptureSummary,
  LiveBatchPlanPreview,
  LiveJobMode,
  LiveSearchJob,
  RibbonResponse,
  ScratchpadItemWithSync,
  ScratchpadRole,
  ScratchpadUpsertInput,
  SearchFilters,
  SearchPageResult
} from './types'

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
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
  const origs =
    filters.fromCities && filters.fromCities.length > 0
      ? filters.fromCities.map((c) => c.trim().toUpperCase())
      : [filters.fromCity.trim().toUpperCase()]
  const dests =
    filters.toCities && filters.toCities.length > 0
      ? filters.toCities.map((c) => c.trim().toUpperCase())
      : [filters.toCity.trim().toUpperCase()]

  const query = new URLSearchParams({
    fromCity: origs[0],
    toCity: dests[0],
    fromCities: origs.join(','),
    toCities: dests.join(','),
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
  return requestJson<AppConfig>('/api/config', { signal })
}

export function fetchStats(signal?: AbortSignal): Promise<DbStats> {
  return requestJson<DbStats>('/api/stats', { signal })
}

export function searchAirports(
  q: string,
  limit = 14,
  signal?: AbortSignal
): Promise<{ items: AirportSearchItem[] }> {
  const params = new URLSearchParams({ q, limit: String(limit) })
  return requestJson<{ items: AirportSearchItem[] }>(`/api/airports?${params.toString()}`, {
    signal
  })
}

export function fetchRibbon(
  params: {
    fromCity: string
    toCity: string
    fromCities?: string[]
    toCities?: string[]
    date?: string
    startDate?: string
    endDate?: string
    quantity: number
    cabin?: Cabin | null
    engines?: string[]
    maxStops?: number
    showPartner?: boolean
    showWaitlisted?: boolean
    radiusDays?: number
  },
  signal?: AbortSignal
): Promise<RibbonResponse> {
  const origs =
    params.fromCities && params.fromCities.length > 0
      ? params.fromCities.map((c) => c.trim().toUpperCase())
      : [params.fromCity.trim().toUpperCase()]
  const dests =
    params.toCities && params.toCities.length > 0
      ? params.toCities.map((c) => c.trim().toUpperCase())
      : [params.toCity.trim().toUpperCase()]

  const q = new URLSearchParams({
    fromCity: origs[0],
    toCity: dests[0],
    fromCities: origs.join(','),
    toCities: dests.join(','),
    quantity: String(params.quantity)
  })
  if (params.startDate) q.set('startDate', params.startDate)
  if (params.endDate) q.set('endDate', params.endDate)
  if (params.date) q.set('date', params.date)
  if (params.cabin) q.set('cabin', params.cabin)
  if (params.engines && params.engines.length > 0) q.set('engine', params.engines.join(','))
  if (params.maxStops !== undefined) q.set('maxStops', String(params.maxStops))
  if (params.showPartner !== undefined) q.set('showPartner', String(params.showPartner))
  if (params.showWaitlisted !== undefined) q.set('showWaitlisted', String(params.showWaitlisted))
  if (params.radiusDays !== undefined) q.set('radiusDays', String(params.radiusDays))
  return requestJson<RibbonResponse>(`/api/ribbon?${q.toString()}`, { signal })
}

export function fetchCalendar(
  filters: SearchFilters,
  signal?: AbortSignal
): Promise<CalendarResponse> {
  const query = buildFilterQuery(filters)
  return requestJson<CalendarResponse>(`/api/calendar?${query.toString()}`, { signal })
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
  return requestJson<SearchPageResult>(`/api/search?${query.toString()}`, { signal })
}

export function fetchAccounts(signal?: AbortSignal): Promise<{ accounts: AccountStatusSummary[] }> {
  return requestJson<{ accounts: AccountStatusSummary[] }>('/api/accounts', { signal })
}

export function connectAccount(engine: string): Promise<{ account: AccountStatusSummary }> {
  return requestJson<{ account: AccountStatusSummary }>(
    `/api/accounts/${encodeURIComponent(engine)}/connect`,
    { method: 'POST' }
  )
}

export function resumeAccount(engine: string): Promise<{ account: AccountStatusSummary }> {
  return requestJson<{ account: AccountStatusSummary }>(
    `/api/accounts/${encodeURIComponent(engine)}/resume`,
    { method: 'POST' }
  )
}

export function disconnectAccount(engine: string): Promise<{ account: AccountStatusSummary }> {
  return requestJson<{ account: AccountStatusSummary }>(
    `/api/accounts/${encodeURIComponent(engine)}/disconnect`,
    { method: 'POST' }
  )
}

export interface LiveJobPayload {
  mode?: LiveJobMode
  fromCity?: string
  toCity?: string
  fromCities?: string[]
  toCities?: string[]
  departDate?: string
  startDate?: string
  endDate?: string
  dates?: string[]
  flexDays?: number
  forceRefresh?: boolean
  cabin: Cabin
  quantity: number
  engines: string[]
}

export function previewLiveJob(
  payload: LiveJobPayload,
  signal?: AbortSignal
): Promise<{ plan: LiveBatchPlanPreview }> {
  return requestJson<{ plan: LiveBatchPlanPreview }>('/api/live/jobs/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal
  })
}

export function enqueueLiveJob(payload: LiveJobPayload): Promise<{ job: LiveSearchJob }> {
  return requestJson<{ job: LiveSearchJob }>('/api/live/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
}

export function continueLiveJob(jobId: string): Promise<{ job: LiveSearchJob }> {
  return requestJson<{ job: LiveSearchJob }>(
    `/api/live/jobs/${encodeURIComponent(jobId)}/continue`,
    { method: 'POST' }
  )
}

export function cancelLiveJob(jobId: string): Promise<{ job: LiveSearchJob }> {
  return requestJson<{ job: LiveSearchJob }>(
    `/api/live/jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: 'POST' }
  )
}

export function fetchScratchpad(
  signal?: AbortSignal
): Promise<{ items: ScratchpadItemWithSync[] }> {
  return requestJson<{ items: ScratchpadItemWithSync[] }>('/api/scratchpad', { signal })
}

export function upsertScratchpadPin(
  payload: ScratchpadUpsertInput
): Promise<{ item: ScratchpadItemWithSync }> {
  return requestJson<{ item: ScratchpadItemWithSync }>('/api/scratchpad', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
}

export function updateScratchpadRole(
  id: number,
  role: ScratchpadRole
): Promise<{ item: ScratchpadItemWithSync }> {
  return requestJson<{ item: ScratchpadItemWithSync }>(`/api/scratchpad/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role })
  })
}

export function removeScratchpadItem(id: number): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/scratchpad/${id}`, {
    method: 'DELETE'
  })
}

export function removeScratchpadByPinKey(pinKey: string): Promise<{ deleted: boolean }> {
  const params = new URLSearchParams({ pinKey })
  return requestJson<{ deleted: boolean }>(`/api/scratchpad?${params.toString()}`, {
    method: 'DELETE'
  })
}

export function clearScratchpadAll(): Promise<{ cleared: number }> {
  return requestJson<{ cleared: number }>('/api/scratchpad', {
    method: 'DELETE'
  })
}

export function buildExportTransferUrl(params: ExportTransferParams): string {
  const q = new URLSearchParams({
    format: params.format,
    includeWaitlisted: String(params.includeWaitlisted),
    includeScratchpad: String(params.includeScratchpad),
    gzip: String(params.gzip)
  })
  if (params.engines && params.engines.length > 0) {
    q.set('engine', params.engines.map((e) => e.trim().toUpperCase()).join(','))
  }
  if (params.fromCities && params.fromCities.length > 0) {
    q.set('fromCities', params.fromCities.map((c) => c.trim().toUpperCase()).join(','))
  }
  if (params.toCities && params.toCities.length > 0) {
    q.set('toCities', params.toCities.map((c) => c.trim().toUpperCase()).join(','))
  }
  if (params.startDate) {
    q.set('startDate', params.startDate)
  }
  if (params.endDate) {
    q.set('endDate', params.endDate)
  }
  if (params.cabins && params.cabins.length > 0) {
    q.set('cabin', params.cabins.join(','))
  }
  return `/api/transfer/export?${q.toString()}`
}

export async function downloadExportTransfer(
  params: ExportTransferParams
): Promise<ExportTransferDownloadResult> {
  const url = buildExportTransferUrl(params)
  const res = await fetch(url)
  if (!res.ok) {
    let message = `Export failed (${res.status})`
    try {
      const body = (await res.json()) as { error?: string }
      if (body?.error) {
        message = body.error
      }
    } catch {
      // ignore non-JSON error
    }
    throw new Error(message)
  }

  const blob = await res.blob()
  const disposition = res.headers.get('Content-Disposition') ?? ''
  const match = /filename="([^"]+)"/.exec(disposition)
  const fallbackExt = `${params.format}${params.gzip ? '.gz' : ''}`
  const filename = match?.[1] ?? `flightplan-export.${fallbackExt}`

  const objectUrl = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = objectUrl
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
  } finally {
    URL.revokeObjectURL(objectUrl)
  }

  return {
    filename,
    awards: Number(res.headers.get('X-Flightplan-Export-Awards') ?? '0') || 0,
    offers: Number(res.headers.get('X-Flightplan-Export-Offers') ?? '0') || 0,
    scratchpad: Number(res.headers.get('X-Flightplan-Export-Scratchpad') ?? '0') || 0,
    bytes: blob.size
  }
}

export function importBundleTransfer(payload: {
  bundle?: unknown
  contentBase64?: string
}): Promise<{ kind: 'bundle'; summary: ImportBundleSummary }> {
  return requestJson<{ kind: 'bundle'; summary: ImportBundleSummary }>(
    '/api/transfer/import-bundle',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }
  )
}

export function importCaptureTransfer(
  payload: ImportCapturePayload
): Promise<{ kind: 'capture'; summary: ImportCaptureSummary }> {
  return requestJson<{ kind: 'capture'; summary: ImportCaptureSummary }>(
    '/api/transfer/import-capture',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }
  )
}
