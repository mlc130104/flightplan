import type { AirportSearchItem } from '../types.js'
import { getAllAirports } from './store.js'

export interface MetroDefinition {
  code: string
  name: string
  city: string
  country: string
  timezone: string
  airports: readonly string[]
}

export interface CityMultiAirportPreset {
  id: string
  city: string
  country: string
  timezone: string
  label: string
  aliases: readonly string[]
  airports: readonly string[]
}

/**
 * Pure virtual IATA metropolitan city umbrella codes.
 * IMPORTANT: Airport-colliding codes (`SHA` Hongqiao, `TPE` Taoyuan, `BKK` Suvarnabhumi) are
 * intentionally excluded here so physical airport searches are never conflated with city-wide umbrellas.
 */
export const METRO_DEFINITIONS: readonly MetroDefinition[] = Object.freeze([
  {
    code: 'TYO',
    name: 'Tokyo (All Airports: HND, NRT)',
    city: 'Tokyo',
    country: 'JP',
    timezone: 'Asia/Tokyo',
    airports: ['HND', 'NRT']
  },
  {
    code: 'OSA',
    name: 'Osaka (All Airports: KIX, ITM, UKB)',
    city: 'Osaka',
    country: 'JP',
    timezone: 'Asia/Tokyo',
    airports: ['KIX', 'ITM', 'UKB']
  },
  {
    code: 'LON',
    name: 'London (All Airports: LHR, LGW, LCY, STN, LTN)',
    city: 'London',
    country: 'GB',
    timezone: 'Europe/London',
    airports: ['LHR', 'LGW', 'LCY', 'STN', 'LTN']
  },
  {
    code: 'NYC',
    name: 'New York (All Airports: JFK, EWR, LGA)',
    city: 'New York',
    country: 'US',
    timezone: 'America/New_York',
    airports: ['JFK', 'EWR', 'LGA']
  },
  {
    code: 'PAR',
    name: 'Paris (All Airports: CDG, ORY)',
    city: 'Paris',
    country: 'FR',
    timezone: 'Europe/Paris',
    airports: ['CDG', 'ORY']
  },
  {
    code: 'SEL',
    name: 'Seoul (All Airports: ICN, GMP)',
    city: 'Seoul',
    country: 'KR',
    timezone: 'Asia/Seoul',
    airports: ['ICN', 'GMP']
  },
  {
    code: 'BJS',
    name: 'Beijing (All Airports: PEK, PKX)',
    city: 'Beijing',
    country: 'CN',
    timezone: 'Asia/Shanghai',
    airports: ['PEK', 'PKX']
  },
  {
    code: 'CHI',
    name: 'Chicago (All Airports: ORD, MDW)',
    city: 'Chicago',
    country: 'US',
    timezone: 'America/Chicago',
    airports: ['ORD', 'MDW']
  },
  {
    code: 'WAS',
    name: 'Washington D.C. (All Airports: IAD, DCA, BWI)',
    city: 'Washington',
    country: 'US',
    timezone: 'America/New_York',
    airports: ['IAD', 'DCA', 'BWI']
  },
  {
    code: 'MIL',
    name: 'Milan (All Airports: MXP, LIN, BGY)',
    city: 'Milan',
    country: 'IT',
    timezone: 'Europe/Rome',
    airports: ['MXP', 'LIN', 'BGY']
  },
  {
    code: 'ROM',
    name: 'Rome (All Airports: FCO, CIA)',
    city: 'Rome',
    country: 'IT',
    timezone: 'Europe/Rome',
    airports: ['FCO', 'CIA']
  },
  {
    code: 'YTO',
    name: 'Toronto (All Airports: YYZ, YTZ)',
    city: 'Toronto',
    country: 'CA',
    timezone: 'America/Toronto',
    airports: ['YYZ', 'YTZ']
  },
  {
    code: 'STO',
    name: 'Stockholm (All Airports: ARN, BMA)',
    city: 'Stockholm',
    country: 'SE',
    timezone: 'Europe/Stockholm',
    airports: ['ARN', 'BMA']
  },
  {
    code: 'SAO',
    name: 'Sao Paulo (All Airports: GRU, CGH, VCP)',
    city: 'Sao Paulo',
    country: 'BR',
    timezone: 'America/Sao_Paulo',
    airports: ['GRU', 'CGH', 'VCP']
  },
  {
    code: 'RIO',
    name: 'Rio de Janeiro (All Airports: GIG, SDU)',
    city: 'Rio de Janeiro',
    country: 'BR',
    timezone: 'America/Sao_Paulo',
    airports: ['GIG', 'SDU']
  }
])

/**
 * Fuzzy GUI-only multi-airport city presets for cities/regions that lack a clean,
 * non-colliding IATA virtual metro umbrella (e.g. Shanghai `PVG+SHA`, Taipei `TPE+TSA`,
 * Bangkok `BKK+DMK`, SF Bay Area `SFO+OAK+SJC`). Cities with clean IATA metros (`TYO`,
 * `LON`, `NYC`, `PAR`, `SEL`, `OSA`, `BJS`) appear once as `METRO` and are translated
 * automatically in the background per airline via `resolveLiveTargetsForEngine()`.
 */
export const CITY_MULTI_AIRPORT_PRESETS: readonly CityMultiAirportPreset[] = Object.freeze([
  {
    id: 'CITY_SHANGHAI',
    city: 'Shanghai',
    country: 'CN',
    timezone: 'Asia/Shanghai',
    label: 'Shanghai — Add PVG + SHA',
    aliases: ['shanghai', 'pudong', 'hongqiao'],
    airports: ['PVG', 'SHA']
  },
  {
    id: 'CITY_TAIPEI',
    city: 'Taipei',
    country: 'TW',
    timezone: 'Asia/Taipei',
    label: 'Taipei — Add TPE + TSA',
    aliases: ['taipei', 'taoyuan', 'songshan'],
    airports: ['TPE', 'TSA']
  },
  {
    id: 'CITY_BANGKOK',
    city: 'Bangkok',
    country: 'TH',
    timezone: 'Asia/Bangkok',
    label: 'Bangkok — Add BKK + DMK',
    aliases: ['bangkok', 'suvarnabhumi', 'don mueang'],
    airports: ['BKK', 'DMK']
  },
  {
    id: 'CITY_BAY_AREA',
    city: 'San Francisco Bay Area',
    country: 'US',
    timezone: 'America/Los_Angeles',
    label: 'SF Bay Area — Add SFO + OAK + SJC',
    aliases: ['bay area', 'san francisco', 'silicon valley', 'qsf', 'oakland', 'san jose'],
    airports: ['SFO', 'OAK', 'SJC']
  },
  {
    id: 'CITY_LOS_ANGELES',
    city: 'Los Angeles Basin',
    country: 'US',
    timezone: 'America/Los_Angeles',
    label: 'LA Basin — Add LAX + SNA + BUR + ONT',
    aliases: ['los angeles', 'socal', 'qla', 'orange county', 'burbank', 'ontario'],
    airports: ['LAX', 'SNA', 'BUR', 'ONT']
  },
  {
    id: 'CITY_PEARL_RIVER',
    city: 'Greater Bay Area (HKG/MFM/CAN)',
    country: 'HK',
    timezone: 'Asia/Hong_Kong',
    label: 'HK / Macau / Guangzhou — Add HKG + MFM + CAN',
    aliases: ['greater bay', 'pearl river', 'prd'],
    airports: ['HKG', 'MFM', 'CAN']
  }
])

const metroByCode = new Map<string, MetroDefinition>()
const parentMetroByAirport = new Map<string, string>()

for (const metro of METRO_DEFINITIONS) {
  metroByCode.set(metro.code, metro)
  for (const airport of metro.airports) {
    parentMetroByAirport.set(airport, metro.code)
  }
}

const MAJOR_HUB_CODES = new Set([
  'HKG',
  'HND',
  'NRT',
  'TPE',
  'TSA',
  'KIX',
  'ICN',
  'GMP',
  'SIN',
  'BKK',
  'KUL',
  'MNL',
  'SGN',
  'HAN',
  'CGK',
  'PVG',
  'SHA',
  'PEK',
  'PKX',
  'CAN',
  'CTS',
  'FUK',
  'NGO',
  'OKA',
  'LHR',
  'LGW',
  'CDG',
  'FRA',
  'MUC',
  'AMS',
  'ZRH',
  'MAD',
  'MXP',
  'FCO',
  'HEL',
  'IST',
  'DOH',
  'DXB',
  'SYD',
  'MEL',
  'BNE',
  'AKL',
  'SFO',
  'LAX',
  'SEA',
  'YVR',
  'YYZ',
  'JFK',
  'EWR',
  'ORD',
  'BOS',
  'IAD',
  'DFW',
  'IAH'
])

export function getMetro(code: string): MetroDefinition | undefined {
  return metroByCode.get(code.trim().toUpperCase())
}

export function getAllMetros(): readonly MetroDefinition[] {
  return METRO_DEFINITIONS
}

/**
 * Expands a pure IATA metro code (e.g. `TYO` -> `['TYO', 'HND', 'NRT']`) for matching `awards.fromCity`/`toCity`.
 * Physical airport codes (e.g. `HND`, `HKG`, `TPE`, `SHA`) remain strict (`['HND']`).
 */
export function expandMetroCode(code: string): string[] {
  const upper = code.trim().toUpperCase()
  const metro = metroByCode.get(upper)
  if (!metro) return [upper]
  return [upper, ...metro.airports]
}

/**
 * Unions `expandMetroCode` across 1..N selected origin or destination codes for SQLite `IN (...)` filtering.
 */
export function expandMultiAirportFilterCodes(codes: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of codes) {
    const trimmed = raw.trim().toUpperCase()
    if (!trimmed) continue
    for (const expanded of expandMetroCode(trimmed)) {
      if (!seen.has(expanded)) {
        seen.add(expanded)
        out.push(expanded)
      }
    }
  }
  return out
}

/**
 * Expands a code for `requests` coverage matching:
 * - If `code` is a metro (`TYO`), matches requests for `TYO`, `HND`, or `NRT`.
 * - If `code` is a member airport (`HND`), matches requests for `HND` OR its parent metro `TYO`
 *   (because a `TYO` search checks both `HND` and `NRT`).
 */
export function expandRequestCoverageCodes(code: string): string[] {
  const upper = code.trim().toUpperCase()
  const metro = metroByCode.get(upper)
  if (metro) {
    return [upper, ...metro.airports]
  }
  const parent = parentMetroByAirport.get(upper)
  return parent ? [upper, parent] : [upper]
}

export function expandMultiRequestCoverageCodes(codes: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of codes) {
    const trimmed = raw.trim().toUpperCase()
    if (!trimmed) continue
    for (const expanded of expandRequestCoverageCodes(trimmed)) {
      if (!seen.has(expanded)) {
        seen.add(expanded)
        out.push(expanded)
      }
    }
  }
  return out
}

export interface LiveTargetResolution {
  liveTargets: string[]
  compressedMetros: string[]
  expandedMetros: string[]
}

/**
 * Resolves user-selected airport/metro chips into safe live-scraper query targets FOR A SPECIFIC ENGINE:
 * 1. Compresses member airport sets (e.g. `['HND', 'NRT']` -> `['TYO']`) ONLY when every member of that
 *    metro is selected AND the metro is explicitly live-verified in `supportedMetros`.
 * 2. Expands any virtual metro code (e.g. `'LON'` or `'TYO'`) into individual physical airports if the
 *    target engine does NOT list that metro in `supportedMetros`.
 * 3. Preserves single specific airports (`['HND']`, `['PVG', 'SHA']`, `['TPE', 'TSA']`) untouched.
 */
export function resolveLiveTargetsForEngine(
  codes: readonly string[],
  supportedMetros: Readonly<Record<string, readonly string[]>> = {}
): LiveTargetResolution {
  const normalizedInputs: string[] = []
  for (const raw of codes) {
    const upper = raw.trim().toUpperCase()
    if (upper && !normalizedInputs.includes(upper)) {
      normalizedInputs.push(upper)
    }
  }

  const expandedMetros: string[] = []
  const workingCodes: string[] = []

  const pushUnique = (c: string) => {
    if (!workingCodes.includes(c)) workingCodes.push(c)
  }

  for (const code of normalizedInputs) {
    if (supportedMetros[code]) {
      pushUnique(code)
      continue
    }
    const pureMetro = metroByCode.get(code)
    if (pureMetro) {
      expandedMetros.push(code)
      for (const member of pureMetro.airports) {
        pushUnique(member)
      }
      continue
    }
    pushUnique(code)
  }

  const compressedMetros: string[] = []
  let finalTargets = [...workingCodes]

  for (const [metroCode, members] of Object.entries(supportedMetros)) {
    const upperMetro = metroCode.trim().toUpperCase()
    const upperMembers = members.map((m) => m.trim().toUpperCase())
    if (upperMembers.length < 2) continue

    const hasMetroExplicitly = finalTargets.includes(upperMetro)
    const allMembersPresent = upperMembers.every((m) => finalTargets.includes(m))

    if (hasMetroExplicitly || allMembersPresent) {
      if (allMembersPresent && !hasMetroExplicitly) {
        compressedMetros.push(upperMetro)
      }
      const next: string[] = []
      let inserted = false
      for (const t of finalTargets) {
        if (t === upperMetro || upperMembers.includes(t)) {
          if (!inserted) {
            next.push(upperMetro)
            inserted = true
          }
        } else {
          next.push(t)
        }
      }
      finalTargets = next
    }
  }

  return {
    liveTargets: finalTargets,
    compressedMetros,
    expandedMetros
  }
}

export function matchesAirportOrMetro(actualAirport: string, requestedCode: string): boolean {
  const actual = actualAirport.trim().toUpperCase()
  const expanded = expandMetroCode(requestedCode)
  return expanded.includes(actual)
}

export function matchesAnyAirportOrMetro(
  actualAirport: string,
  requestedCodes: readonly string[]
): boolean {
  return requestedCodes.some((c) => matchesAirportOrMetro(actualAirport, c))
}

export function isValidAirportOrMetroCode(code: string): boolean {
  const upper = code.trim().toUpperCase()
  if (metroByCode.has(upper)) return true
  const airports = getAllAirports()
  return Boolean(airports[upper])
}

let cachedSearchCatalog: AirportSearchItem[] | null = null

function getSearchCatalog(): AirportSearchItem[] {
  if (cachedSearchCatalog) return cachedSearchCatalog

  const items: AirportSearchItem[] = []

  // 1. Fuzzy multi-airport city presets (expand to explicit IATA airport chips in UI)
  for (const preset of CITY_MULTI_AIRPORT_PRESETS) {
    items.push({
      code: preset.airports.join('+'),
      name: preset.label,
      city: preset.city,
      country: preset.country,
      timezone: preset.timezone,
      isMetro: false,
      isCityPreset: true,
      presetAirports: [...preset.airports]
    })
  }

  // 2. Pure IATA virtual metro umbrellas
  for (const m of METRO_DEFINITIONS) {
    items.push({
      code: m.code,
      name: m.name,
      city: m.city,
      country: m.country,
      timezone: m.timezone,
      isMetro: true,
      airports: [...m.airports]
    })
  }

  // 3. All 8,798 physical IATA airports
  const allAirports = getAllAirports()
  for (const a of Object.values(allAirports)) {
    items.push({
      code: a.iata.toUpperCase(),
      name: a.name,
      city: a.city,
      country: a.country,
      timezone: a.timezone,
      isMetro: false
    })
  }

  cachedSearchCatalog = items
  return items
}

export function searchAirportsAndMetros(query: string, limit = 15): AirportSearchItem[] {
  const catalog = getSearchCatalog()
  const q = query.trim().toLowerCase()
  const clampedLimit = Math.min(50, Math.max(1, limit))

  if (!q) {
    const featuredCodes = [
      'HKG',
      'TYO',
      'HND',
      'NRT',
      'TPE+TSA',
      'TPE',
      'OSA',
      'SEL',
      'PVG+SHA',
      'SIN',
      'BKK+DMK',
      'LON',
      'NYC',
      'SFO+OAK+SJC',
      'LAX'
    ]
    const byCode = new Map<string, AirportSearchItem>()
    for (const item of catalog) {
      if (!byCode.has(item.code) || item.isCityPreset || item.isMetro) {
        byCode.set(item.code, item)
      }
    }
    return featuredCodes
      .map((c) => byCode.get(c))
      .filter((x): x is AirportSearchItem => Boolean(x))
      .slice(0, clampedLimit)
  }

  const presetAliasByCode = new Map<string, readonly string[]>()
  for (const p of CITY_MULTI_AIRPORT_PRESETS) {
    presetAliasByCode.set(p.airports.join('+'), p.aliases)
  }

  const scored: Array<{ item: AirportSearchItem; score: number }> = []

  for (const item of catalog) {
    const codeLower = item.code.toLowerCase()
    const cityLower = item.city.toLowerCase()
    const nameLower = item.name.toLowerCase()
    const memberMatch =
      (item.airports?.some((m) => m.toLowerCase() === q) ?? false) ||
      (item.presetAirports?.some((m) => m.toLowerCase() === q) ?? false)
    const aliases = presetAliasByCode.get(item.code) ?? []
    const exactAlias = aliases.some((a) => a === q)
    const prefixAlias = aliases.some((a) => a.startsWith(q) && q.length >= 2)

    let score = -1
    if (codeLower === q && !item.isCityPreset) {
      score = item.isMetro ? 1000 : 960
    } else if (item.isMetro && (cityLower === q || memberMatch)) {
      score = 995
    } else if (item.isCityPreset && (exactAlias || cityLower === q)) {
      score = 980
    } else if (item.isMetro && cityLower.startsWith(q)) {
      score = 910
    } else if (item.isCityPreset && prefixAlias) {
      score = 890
    } else if (memberMatch) {
      score = item.isCityPreset ? 930 : 920
    } else if (!item.isCityPreset && codeLower.startsWith(q)) {
      score = item.isMetro ? 850 : 800
    } else if (cityLower === q) {
      score = item.isMetro ? 780 : 740
    } else if (cityLower.startsWith(q)) {
      score = item.isMetro ? 700 : 650
    } else if (nameLower.startsWith(q)) {
      score = 550
    } else if (cityLower.includes(q) || nameLower.includes(q)) {
      score = 400
    }

    if (score >= 0) {
      if (MAJOR_HUB_CODES.has(item.code)) {
        score += 30
      }
      if (item.isMetro) {
        score += 20
      }
      scored.push({ item, score })
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.item.code.localeCompare(b.item.code)
  })

  return scored.slice(0, clampedLimit).map((s) => s.item)
}
