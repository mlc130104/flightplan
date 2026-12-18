import { getAllAircraft, getAllAirlines } from '../data/store.js'
import type { AircraftInfo, AirlineInfo, CabinOption } from '../types.js'

export const CABINS: CabinOption[] = [
  { value: 'first', label: 'First' },
  { value: 'business', label: 'Business' },
  { value: 'premium', label: 'Prem. Economy' },
  { value: 'economy', label: 'Economy' }
]

export const AIRLINES: AirlineInfo[] = getAllAirlines()

export const AIRCRAFT: AircraftInfo[] = getAllAircraft()
