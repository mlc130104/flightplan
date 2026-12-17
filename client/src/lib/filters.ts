import type {
  AirlineInfo,
  AppConfig,
  AwardWithSegments,
  FareDefinition,
  FilteredAward,
  ParsedFareToken,
  SearchFilters
} from '../types'

export interface RawFareToken {
  raw: string
  code: string
  waitlisted: boolean
}

export function parseFareTokens(faresStr: string): RawFareToken[] {
  return faresStr
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((raw) => {
      const last = raw.slice(-1)
      if (last === '@' || last === '+') {
        return {
          raw,
          code: raw.slice(0, -1),
          waitlisted: last === '@'
        }
      }
      return {
        raw,
        code: raw,
        waitlisted: false
      }
    })
}

export function filterAwards(
  awards: AwardWithSegments[],
  filters: SearchFilters,
  config: AppConfig | null
): FilteredAward[] {
  const fareLookup = new Map<string, Map<string, FareDefinition>>()
  if (config) {
    for (const engine of config.engines) {
      const map = new Map<string, FareDefinition>()
      for (const fare of engine.fares) {
        map.set(fare.code, fare)
      }
      fareLookup.set(engine.id.toUpperCase(), map)
    }
  }

  const allowedEngines =
    filters.selectedEngines.length > 0
      ? new Set(filters.selectedEngines.map((e) => e.toUpperCase()))
      : null

  const allowedAirlines =
    filters.selectedAirlines.length > 0
      ? new Set(filters.selectedAirlines.map((a) => a.toUpperCase()))
      : null

  const searchFrom = filters.fromCity.trim().toUpperCase()
  const searchTo = filters.toCity.trim().toUpperCase()
  const requestedCabins = new Set(filters.cabins)

  const filtered: FilteredAward[] = []

  for (const award of awards) {
    const engineId = award.engine.toUpperCase()
    if (allowedEngines && !allowedEngines.has(engineId)) continue
    if (!filters.showPartner && award.partner === 1) continue
    if (!filters.showMixedCabin && award.mixed === 1) continue
    if (filters.maxStops >= 0 && award.stops > filters.maxStops) continue

    if (allowedAirlines) {
      const allAllowed = award.segments.every((seg) =>
        allowedAirlines.has(seg.airline.toUpperCase())
      )
      if (!allAllowed) continue
    }

    const engineFares = fareLookup.get(engineId)
    const rawTokens = parseFareTokens(award.fares)
    const parsedFares: ParsedFareToken[] = []

    for (const token of rawTokens) {
      if (!filters.showWaitlisted && token.waitlisted) continue
      const def = engineFares?.get(token.code)
      const saver = def ? def.saver : !token.code.endsWith('1')
      if (!filters.showNonSaver && !saver) continue
      if (requestedCabins.size > 0 && def && !requestedCabins.has(def.cabin)) {
        // Keep the primary cabin matching the award row if fare map matches requested cabin
        continue
      }

      parsedFares.push({
        raw: token.raw,
        code: token.code,
        waitlisted: token.waitlisted,
        saver,
        name: def ? def.name : token.code,
        cabin: def ? def.cabin : null
      })
    }

    if (parsedFares.length === 0) continue

    const isInbound =
      award.fromCity.toUpperCase() === searchTo &&
      award.toCity.toUpperCase() === searchFrom &&
      searchFrom !== searchTo

    filtered.push({
      ...award,
      leg: isInbound ? 'inbound' : 'outbound',
      parsedFares
    })
  }

  return filtered
}

export function extractOperatingAirlines(
  awards: AwardWithSegments[],
  airlinesList: AirlineInfo[]
): Array<{ code: string; name: string }> {
  const byIata = new Map<string, string>()
  for (const airline of airlinesList) {
    byIata.set(airline.iata.toUpperCase(), airline.name)
  }

  const codes = new Set<string>()
  for (const award of awards) {
    for (const seg of award.segments) {
      if (seg.airline) {
        codes.add(seg.airline.toUpperCase())
      }
    }
  }

  return [...codes]
    .map((code) => ({
      code,
      name: byIata.get(code) ?? code
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function formatDuration(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) {
    return '—'
  }
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m}m`
  return `${h}h ${String(m).padStart(2, '0')}m`
}

export function formatMileage(mileage: number | null): string {
  if (mileage === null || !Number.isFinite(mileage)) {
    return '—'
  }
  return mileage.toLocaleString('en-US')
}
