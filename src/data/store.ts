import type { AircraftInfo, AirlineInfo, AirportInfo, DataMeta } from '../types.js'
import aircraftData from './generated/aircraft.json' with { type: 'json' }
import airlinesData from './generated/airlines.json' with { type: 'json' }
import airportsData from './generated/airports.json' with { type: 'json' }
import metaData from './generated/meta.json' with { type: 'json' }

const airportsMap = airportsData as Record<string, AirportInfo>
const airlinesList = airlinesData as AirlineInfo[]
const aircraftList = aircraftData as AircraftInfo[]
const dataMeta = metaData as DataMeta

const airlineByIata = new Map<string, AirlineInfo>()
for (const airline of airlinesList) {
  airlineByIata.set(airline.iata.toUpperCase(), airline)
}

const aircraftByIata = new Map<string, AircraftInfo>()
const aircraftByIcao = new Map<string, AircraftInfo>()
for (const plane of aircraftList) {
  if (plane.iata && !aircraftByIata.has(plane.iata.toUpperCase())) {
    aircraftByIata.set(plane.iata.toUpperCase(), plane)
  }
  if (plane.icao && !aircraftByIcao.has(plane.icao.toUpperCase())) {
    aircraftByIcao.set(plane.icao.toUpperCase(), plane)
  }
}

export function getAirport(iataCode: string): AirportInfo | undefined {
  return airportsMap[iataCode.trim().toUpperCase()]
}

export function getAirportTimezone(iataCode: string): string {
  return getAirport(iataCode)?.timezone ?? 'UTC'
}

export function getAllAirports(): Record<string, AirportInfo> {
  return airportsMap
}

export function getAirline(iataCode: string): AirlineInfo | undefined {
  return airlineByIata.get(iataCode.trim().toUpperCase())
}

export function getAirlineName(iataCode: string): string {
  const code = iataCode.trim().toUpperCase()
  return airlineByIata.get(code)?.name ?? code
}

export function getAllAirlines(): AirlineInfo[] {
  return airlinesList
}

export function getAircraft(code: string): AircraftInfo | undefined {
  const upper = code.trim().toUpperCase()
  return aircraftByIata.get(upper) ?? aircraftByIcao.get(upper)
}

export function getAircraftName(code: string): string {
  return getAircraft(code)?.name ?? code
}

export function getAllAircraft(): AircraftInfo[] {
  return aircraftList
}

export function getDataMeta(): DataMeta {
  return dataMeta
}
