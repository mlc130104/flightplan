import { getAllAircraft, getAllAirlines } from '../data/store.js'
import type {
  AircraftInfo,
  AirlineInfo,
  CabinOption,
  EngineConfigSummary
} from '../types.js'

export const CABINS: CabinOption[] = [
  { value: 'first', label: 'First' },
  { value: 'business', label: 'Business' },
  { value: 'premium', label: 'Prem. Economy' },
  { value: 'economy', label: 'Economy' }
]

export const ENGINES: EngineConfigSummary[] = [
  {
    id: 'NH',
    name: 'ANA Mileage Club',
    website: 'https://www.ana.co.jp',
    fares: [
      { code: 'FS', cabin: 'first', saver: true, name: 'First' },
      { code: 'CS', cabin: 'business', saver: true, name: 'Business' },
      { code: 'WS', cabin: 'premium', saver: true, name: 'Premium Economy' },
      { code: 'YS', cabin: 'economy', saver: true, name: 'Economy' }
    ]
  },
  {
    id: 'CX',
    name: 'Cathay',
    website: 'https://www.cathaypacific.com',
    fares: [
      { code: 'FS', cabin: 'first', saver: true, name: 'First Standard' },
      { code: 'F1', cabin: 'first', saver: false, name: 'First Choice' },
      { code: 'CS', cabin: 'business', saver: true, name: 'Business Standard' },
      { code: 'C1', cabin: 'business', saver: false, name: 'Business Choice' },
      { code: 'WS', cabin: 'premium', saver: true, name: 'Prem. Econ. Standard' },
      { code: 'W1', cabin: 'premium', saver: false, name: 'Prem. Econ. Choice' },
      { code: 'YS', cabin: 'economy', saver: true, name: 'Economy Standard' },
      { code: 'Y1', cabin: 'economy', saver: false, name: 'Economy Choice' }
    ]
  }
]

export const AIRLINES: AirlineInfo[] = getAllAirlines()

export const AIRCRAFT: AircraftInfo[] = getAllAircraft()
