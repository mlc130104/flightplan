import type { AppConfig, Cabin, DbStats, SearchFilters } from '../types'

const VALID_CABINS = new Set<Cabin>(['first', 'business', 'premium', 'economy'])

function formatIso(year: number, monthZero: number, day: number): string {
  const d = new Date(Date.UTC(year, monthZero, day))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

export function computeDefaultDateRange(todayIso?: string): {
  startDate: string
  endDate: string
} {
  let year: number
  let month: number
  if (todayIso && /^\d{4}-\d{2}-\d{2}$/.test(todayIso)) {
    year = Number(todayIso.slice(0, 4))
    month = Number(todayIso.slice(5, 7)) - 1
  } else {
    const now = new Date()
    year = now.getFullYear()
    month = now.getMonth()
  }

  const startDate = formatIso(year, month, 1)
  // Last day of month + 2 (total 3 months window)
  const endObj = new Date(Date.UTC(year, month + 3, 0))
  const endDate = `${endObj.getUTCFullYear()}-${String(endObj.getUTCMonth() + 1).padStart(2, '0')}-${String(endObj.getUTCDate()).padStart(2, '0')}`
  return { startDate, endDate }
}

export function buildDefaultFilters(todayIso?: string): SearchFilters {
  const { startDate, endDate } = computeDefaultDateRange(todayIso)
  return {
    fromCity: 'HKG',
    toCity: 'HND',
    startDate,
    endDate,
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
}

export function deriveRouteDateRange(
  stats: DbStats | null,
  fromCity: string,
  toCity: string,
  todayIso?: string
): { startDate: string; endDate: string } {
  if (stats && stats.routes.length > 0) {
    const from = fromCity.trim().toUpperCase()
    const to = toCity.trim().toUpperCase()
    const matching = stats.routes.filter(
      (r) =>
        (r.fromCity === from && r.toCity === to) ||
        (r.fromCity === to && r.toCity === from)
    )
    if (matching.length > 0) {
      const startDate = matching.reduce(
        (min, r) => (r.minDate < min ? r.minDate : min),
        matching[0].minDate
      )
      const endDate = matching.reduce(
        (max, r) => (r.maxDate > max ? r.maxDate : max),
        matching[0].maxDate
      )
      return { startDate, endDate }
    }
  }
  return computeDefaultDateRange(todayIso)
}

export function sanitizePersistedFilters(
  raw: Partial<SearchFilters>,
  config: AppConfig | null,
  todayIso?: string
): SearchFilters {
  const defaults = buildDefaultFilters(todayIso)
  const cabins = Array.isArray(raw.cabins)
    ? raw.cabins.filter((c): c is Cabin => VALID_CABINS.has(c))
    : defaults.cabins

  const validEngineIds = config ? new Set(config.engines.map((e) => e.id.toUpperCase())) : null
  const selectedEngines = Array.isArray(raw.selectedEngines)
    ? raw.selectedEngines
        .map((e) => String(e).toUpperCase())
        .filter((e) => (validEngineIds ? validEngineIds.has(e) : true))
    : []

  return {
    fromCity: typeof raw.fromCity === 'string' ? raw.fromCity.toUpperCase() : defaults.fromCity,
    toCity: typeof raw.toCity === 'string' ? raw.toCity.toUpperCase() : defaults.toCity,
    startDate: typeof raw.startDate === 'string' ? raw.startDate : defaults.startDate,
    endDate: typeof raw.endDate === 'string' ? raw.endDate : defaults.endDate,
    direction:
      raw.direction === 'oneway' || raw.direction === 'roundtrip'
        ? raw.direction
        : defaults.direction,
    quantity:
      typeof raw.quantity === 'number' && raw.quantity >= 1 && raw.quantity <= 9
        ? raw.quantity
        : defaults.quantity,
    cabins: cabins.length > 0 ? cabins : defaults.cabins,
    selectedEngines,
    selectedAirlines: Array.isArray(raw.selectedAirlines) ? raw.selectedAirlines : [],
    maxStops: typeof raw.maxStops === 'number' ? raw.maxStops : -1,
    showPartner: typeof raw.showPartner === 'boolean' ? raw.showPartner : true,
    showWaitlisted: typeof raw.showWaitlisted === 'boolean' ? raw.showWaitlisted : true,
    showNonSaver: typeof raw.showNonSaver === 'boolean' ? raw.showNonSaver : true,
    showMixedCabin: typeof raw.showMixedCabin === 'boolean' ? raw.showMixedCabin : true
  }
}
