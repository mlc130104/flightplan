import { parse } from 'csv-parse/sync'
import { IANAZone } from 'luxon'
import fs from 'node:fs'
import path from 'node:path'
import tzlookup from 'tz-lookup'

import { CURATED_AIRCRAFT } from '../src/data/overrides/aircraft-2026.js'
import { CURATED_AIRLINES, get2026Alliances } from '../src/data/overrides/alliances-2026.js'
import type { AircraftInfo, AirlineInfo, AirportInfo, DataMeta } from '../src/types.js'

const SOURCES = {
  ourAirports: 'https://davidmegginson.github.io/ourairports-data/airports.csv',
  openFlightsAirports: 'https://raw.githubusercontent.com/jpatokal/openflights/master/data/airports.dat',
  openFlightsAirlines: 'https://raw.githubusercontent.com/jpatokal/openflights/master/data/airlines.dat',
  openFlightsPlanes: 'https://raw.githubusercontent.com/jpatokal/openflights/master/data/planes.dat'
}

const VALID_AIRPORT_TYPES = new Set(['large_airport', 'medium_airport', 'small_airport'])
const TYPE_PRIORITY: Record<string, number> = {
  large_airport: 3,
  medium_airport: 2,
  small_airport: 1
}

interface OurAirportCsvRow {
  ident?: string
  type?: string
  name?: string
  latitude_deg?: string
  longitude_deg?: string
  iso_country?: string
  municipality?: string
  scheduled_service?: string
  gps_code?: string
  icao_code?: string
  iata_code?: string
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`)
  }
  return res.text()
}

function cleanField(val: string | undefined | null): string | null {
  if (!val) return null
  const trimmed = val.trim()
  if (!trimmed || trimmed === '\\N' || trimmed === '-' || trimmed === 'N/A') {
    return null
  }
  return trimmed
}

function isValidTimezone(tz: string | null): tz is string {
  return Boolean(tz && IANAZone.isValidZone(tz))
}

function buildOpenFlightsTzMap(rawDat: string): Map<string, string> {
  const rows = parse(rawDat, {
    relax_quotes: true,
    relax_column_count: true,
    skip_empty_lines: true
  }) as string[][]

  const map = new Map<string, string>()
  for (const row of rows) {
    const iata = cleanField(row[4])?.toUpperCase()
    const tz = cleanField(row[11])
    if (iata && /^[A-Z0-9]{3}$/.test(iata) && isValidTimezone(tz)) {
      if (!map.has(iata)) {
        map.set(iata, tz)
      }
    }
  }
  return map
}

function buildAirports(
  ourAirportsCsv: string,
  openFlightsTz: Map<string, string>
): Record<string, AirportInfo> {
  const rows = parse(ourAirportsCsv, {
    columns: true,
    skip_empty_lines: true,
    relax_quotes: true
  }) as OurAirportCsvRow[]

  const candidates = new Map<string, { score: number; airport: AirportInfo }>()

  for (const row of rows) {
    const iata = cleanField(row.iata_code)?.toUpperCase()
    const type = cleanField(row.type)
    if (!iata || !/^[A-Z0-9]{3}$/.test(iata)) continue
    if (!type || !VALID_AIRPORT_TYPES.has(type)) continue

    const name = cleanField(row.name)
    if (!name) continue

    const lat = Number(row.latitude_deg)
    const lon = Number(row.longitude_deg)

    let timezone: string | null = openFlightsTz.get(iata) ?? null
    if (!isValidTimezone(timezone) && Number.isFinite(lat) && Number.isFinite(lon)) {
      try {
        const lookedUp = tzlookup(lat, lon)
        if (isValidTimezone(lookedUp)) {
          timezone = lookedUp
        }
      } catch {
        timezone = null
      }
    }
    if (!isValidTimezone(timezone)) {
      timezone = 'UTC'
    }

    const icaoCandidate =
      cleanField(row.icao_code) ?? cleanField(row.gps_code) ?? cleanField(row.ident)
    const icao =
      icaoCandidate && /^[A-Z0-9]{4}$/i.test(icaoCandidate)
        ? icaoCandidate.toUpperCase()
        : null

    const scheduledBonus = row.scheduled_service === 'yes' ? 10 : 0
    const score = scheduledBonus + (TYPE_PRIORITY[type] ?? 0)

    const existing = candidates.get(iata)
    if (!existing || score > existing.score) {
      candidates.set(iata, {
        score,
        airport: {
          iata,
          icao,
          name,
          city: cleanField(row.municipality) ?? name,
          country: cleanField(row.iso_country)?.toUpperCase() ?? '',
          timezone
        }
      })
    }
  }

  const out: Record<string, AirportInfo> = {}
  for (const iata of [...candidates.keys()].sort()) {
    out[iata] = candidates.get(iata)!.airport
  }
  return out
}

function buildAirlines(airlinesDat: string): AirlineInfo[] {
  const rows = parse(airlinesDat, {
    relax_quotes: true,
    relax_column_count: true,
    skip_empty_lines: true
  }) as string[][]

  const map = new Map<string, AirlineInfo>()

  for (const row of rows) {
    const active = cleanField(row[7])?.toUpperCase()
    if (active !== 'Y') continue

    const iata = cleanField(row[3])?.toUpperCase()
    const name = cleanField(row[1])
    if (!iata || !/^[A-Z0-9]{2}$/.test(iata) || !name) continue

    const icaoRaw = cleanField(row[4])?.toUpperCase() ?? null
    const icao = icaoRaw && /^[A-Z0-9]{3}$/.test(icaoRaw) ? icaoRaw : null

    if (!map.has(iata)) {
      map.set(iata, { iata, icao, name })
    }
  }

  // Apply 2026 curated airline updates (take precedence over stale OpenFlights rows)
  for (const curated of CURATED_AIRLINES) {
    map.set(curated.iata.toUpperCase(), {
      iata: curated.iata.toUpperCase(),
      icao: curated.icao,
      name: curated.name
    })
  }

  // Attach 2026 alliances
  const list: AirlineInfo[] = []
  for (const iata of [...map.keys()].sort()) {
    const item = map.get(iata)!
    const alliances = get2026Alliances(iata)
    list.push(alliances ? { ...item, alliances } : item)
  }
  return list
}

function buildAircraft(planesDat: string): AircraftInfo[] {
  const rows = parse(planesDat, {
    relax_quotes: true,
    relax_column_count: true,
    skip_empty_lines: true
  }) as string[][]

  const byKey = new Map<string, AircraftInfo>()

  const keyFor = (a: AircraftInfo): string =>
    `${a.iata ?? ''}|${a.icao ?? ''}|${a.name}`

  for (const row of rows) {
    const name = cleanField(row[0])
    const iata = cleanField(row[1])?.toUpperCase() ?? null
    const icao = cleanField(row[2])?.toUpperCase() ?? null
    if (!name || (!iata && !icao)) continue

    const validIata = iata && /^[A-Z0-9]{3}$/.test(iata) ? iata : null
    const validIcao = icao && /^[A-Z0-9]{2,4}$/.test(icao) ? icao : null
    if (!validIata && !validIcao) continue

    const entry: AircraftInfo = { iata: validIata, icao: validIcao, name }
    byKey.set(keyFor(entry), entry)
  }

  // Remove stale entries colliding on IATA or ICAO with curated 2026 aircraft
  const curatedIatas = new Set(CURATED_AIRCRAFT.map((a) => a.iata).filter(Boolean))
  const curatedIcaos = new Set(CURATED_AIRCRAFT.map((a) => a.icao).filter(Boolean))
  for (const [k, v] of [...byKey.entries()]) {
    if ((v.iata && curatedIatas.has(v.iata)) || (v.icao && curatedIcaos.has(v.icao))) {
      byKey.delete(k)
    }
  }
  for (const entry of CURATED_AIRCRAFT) {
    byKey.set(keyFor(entry), { ...entry })
  }

  return [...byKey.values()].sort((a, b) =>
    `${a.iata ?? ''}:${a.icao ?? ''}:${a.name}`.localeCompare(
      `${b.iata ?? ''}:${b.icao ?? ''}:${b.name}`
    )
  )
}

async function main() {
  console.log('Downloading reference aviation datasets...')
  const [ourAirportsCsv, openFlightsAirportsDat, airlinesDat, planesDat] = await Promise.all([
    fetchText(SOURCES.ourAirports),
    fetchText(SOURCES.openFlightsAirports),
    fetchText(SOURCES.openFlightsAirlines),
    fetchText(SOURCES.openFlightsPlanes)
  ])

  const openFlightsTz = buildOpenFlightsTzMap(openFlightsAirportsDat)
  const airports = buildAirports(ourAirportsCsv, openFlightsTz)
  const airlines = buildAirlines(airlinesDat)
  const aircraft = buildAircraft(planesDat)

  const outDir = path.resolve('src/data/generated')
  fs.mkdirSync(outDir, { recursive: true })

  const meta: DataMeta = {
    generatedAt: new Date().toISOString(),
    sources: SOURCES,
    counts: {
      airports: Object.keys(airports).length,
      airlines: airlines.length,
      aircraft: aircraft.length
    }
  }

  fs.writeFileSync(path.join(outDir, 'airports.json'), JSON.stringify(airports, null, 2))
  fs.writeFileSync(path.join(outDir, 'airlines.json'), JSON.stringify(airlines, null, 2))
  fs.writeFileSync(path.join(outDir, 'aircraft.json'), JSON.stringify(aircraft, null, 2))
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2))

  console.log(
    `Generated datasets in ${outDir}: ${meta.counts.airports} airports, ${meta.counts.airlines} airlines, ${meta.counts.aircraft} aircraft`
  )
}

await main()
