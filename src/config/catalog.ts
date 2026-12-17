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

export const AIRLINES: AirlineInfo[] = [
  { iata: 'NH', icao: 'ANA', name: 'All Nippon Airways', alliances: ['*A'] },
  { iata: 'CX', icao: 'CPA', name: 'Cathay Pacific', alliances: ['OW'] },
  { iata: 'JL', icao: 'JAL', name: 'Japan Airlines', alliances: ['OW'] },
  { iata: 'SQ', icao: 'SIA', name: 'Singapore Airlines', alliances: ['*A'] },
  { iata: 'UA', icao: 'UAL', name: 'United Airlines', alliances: ['*A'] },
  { iata: 'AC', icao: 'ACA', name: 'Air Canada', alliances: ['*A'] },
  { iata: 'BR', icao: 'EVA', name: 'EVA Air', alliances: ['*A'] },
  { iata: 'TG', icao: 'THA', name: 'Thai Airways', alliances: ['*A'] },
  { iata: 'OZ', icao: 'AAR', name: 'Asiana Airlines', alliances: ['*A'] },
  { iata: 'LH', icao: 'DLH', name: 'Lufthansa', alliances: ['*A'] },
  { iata: 'LX', icao: 'SWR', name: 'SWISS', alliances: ['*A'] },
  { iata: 'BA', icao: 'BAW', name: 'British Airways', alliances: ['OW'] },
  { iata: 'AA', icao: 'AAL', name: 'American Airlines', alliances: ['OW'] },
  { iata: 'QF', icao: 'QFA', name: 'Qantas', alliances: ['OW'] },
  { iata: 'AS', icao: 'ASA', name: 'Alaska Airlines', alliances: ['OW'] },
  { iata: 'AY', icao: 'FIN', name: 'Finnair', alliances: ['OW'] },
  { iata: 'QR', icao: 'QTR', name: 'Qatar Airways', alliances: ['OW'] },
  { iata: 'KE', icao: 'KAL', name: 'Korean Air', alliances: ['ST'] },
  { iata: 'DL', icao: 'DAL', name: 'Delta Air Lines', alliances: ['ST'] }
]

export const AIRCRAFT: AircraftInfo[] = [
  { iata: '77W', icao: 'B77W', name: 'Boeing 777-300ER' },
  { iata: '789', icao: 'B789', name: 'Boeing 787-9' },
  { iata: '788', icao: 'B788', name: 'Boeing 787-8' },
  { iata: '78J', icao: 'B78X', name: 'Boeing 787-10' },
  { iata: '359', icao: 'A359', name: 'Airbus A350-900' },
  { iata: '351', icao: 'A35K', name: 'Airbus A350-1000' },
  { iata: '333', icao: 'A333', name: 'Airbus A330-300' },
  { iata: '339', icao: 'A339', name: 'Airbus A330-900neo' },
  { iata: '321', icao: 'A321', name: 'Airbus A321' },
  { iata: '32Q', icao: 'A21N', name: 'Airbus A321neo' },
  { iata: '388', icao: 'A388', name: 'Airbus A380-800' },
  { iata: '738', icao: 'B738', name: 'Boeing 737-800' },
  { iata: '7M8', icao: 'B38M', name: 'Boeing 737 MAX 8' }
]
