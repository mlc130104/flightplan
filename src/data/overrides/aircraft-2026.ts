import type { AircraftInfo } from '../../types.js'

/**
 * Curated modern commercial aircraft codes (IATA + ICAO) to supplement/correct
 * OpenFlights planes.dat for newer narrowbody and widebody types.
 */
export const CURATED_AIRCRAFT: AircraftInfo[] = [
  { iata: '221', icao: 'BCS1', name: 'Airbus A220-100' },
  { iata: '223', icao: 'BCS3', name: 'Airbus A220-300' },
  { iata: '319', icao: 'A319', name: 'Airbus A319' },
  { iata: '320', icao: 'A320', name: 'Airbus A320' },
  { iata: '321', icao: 'A321', name: 'Airbus A321' },
  { iata: '32N', icao: 'A20N', name: 'Airbus A320neo' },
  { iata: '32Q', icao: 'A21N', name: 'Airbus A321neo' },
  { iata: '32X', icao: 'A21N', name: 'Airbus A321XLR' },
  { iata: '332', icao: 'A332', name: 'Airbus A330-200' },
  { iata: '333', icao: 'A333', name: 'Airbus A330-300' },
  { iata: '338', icao: 'A338', name: 'Airbus A330-800neo' },
  { iata: '339', icao: 'A339', name: 'Airbus A330-900neo' },
  { iata: '359', icao: 'A359', name: 'Airbus A350-900' },
  { iata: '351', icao: 'A35K', name: 'Airbus A350-1000' },
  { iata: '388', icao: 'A388', name: 'Airbus A380-800' },
  { iata: '737', icao: 'B737', name: 'Boeing 737-700' },
  { iata: '738', icao: 'B738', name: 'Boeing 737-800' },
  { iata: '739', icao: 'B739', name: 'Boeing 737-900' },
  { iata: '7M7', icao: 'B37M', name: 'Boeing 737 MAX 7' },
  { iata: '7M8', icao: 'B38M', name: 'Boeing 737 MAX 8' },
  { iata: '7M9', icao: 'B39M', name: 'Boeing 737 MAX 9' },
  { iata: '7MJ', icao: 'B3JM', name: 'Boeing 737 MAX 10' },
  { iata: '763', icao: 'B763', name: 'Boeing 767-300' },
  { iata: '764', icao: 'B764', name: 'Boeing 767-400' },
  { iata: '772', icao: 'B772', name: 'Boeing 777-200' },
  { iata: '77L', icao: 'B77L', name: 'Boeing 777-200LR' },
  { iata: '773', icao: 'B773', name: 'Boeing 777-300' },
  { iata: '77W', icao: 'B77W', name: 'Boeing 777-300ER' },
  { iata: '779', icao: 'B779', name: 'Boeing 777-9' },
  { iata: '788', icao: 'B788', name: 'Boeing 787-8' },
  { iata: '789', icao: 'B789', name: 'Boeing 787-9' },
  { iata: '781', icao: 'B78X', name: 'Boeing 787-10' },
  { iata: '78J', icao: 'B78X', name: 'Boeing 787-10' },
  { iata: '74H', icao: 'B748', name: 'Boeing 747-8i' },
  { iata: '290', icao: 'E290', name: 'Embraer E190-E2' },
  { iata: '295', icao: 'E295', name: 'Embraer E195-E2' },
  { iata: 'E75', icao: 'E75L', name: 'Embraer 175' },
  { iata: 'E90', icao: 'E190', name: 'Embraer 190' },
  { iata: '919', icao: 'C919', name: 'COMAC C919' }
]
