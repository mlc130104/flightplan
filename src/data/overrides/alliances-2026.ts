import type { AirlineInfo } from '../../types.js'

export const STAR_ALLIANCE_2026 = new Set([
  'A3', 'AC', 'AI', 'AV', 'BR', 'CA', 'CM', 'ET', 'LH', 'LO',
  'LX', 'MS', 'NH', 'NZ', 'OS', 'OU', 'OZ', 'SA', 'SN', 'SQ',
  'TG', 'TK', 'TP', 'UA', 'ZH'
])

export const ONEWORLD_2026 = new Set([
  'AA', 'AS', 'AT', 'AY', 'BA', 'CX', 'FJ', 'IB', 'JL', 'MH',
  'QF', 'QR', 'RJ', 'UL', 'WY'
])

export const SKYTEAM_2026 = new Set([
  'AF', 'AM', 'AR', 'CI', 'DL', 'GA', 'KE', 'KL', 'KQ', 'ME',
  'MF', 'MU', 'RO', 'SK', 'SV', 'UX', 'VN', 'VS'
])

export function get2026Alliances(iata: string): string[] | undefined {
  const code = iata.toUpperCase()
  const alliances: string[] = []
  if (STAR_ALLIANCE_2026.has(code)) alliances.push('*A')
  if (ONEWORLD_2026.has(code)) alliances.push('OW')
  if (SKYTEAM_2026.has(code)) alliances.push('ST')
  return alliances.length > 0 ? alliances : undefined
}

/**
 * Curated carriers to correct stale OpenFlights entries, recycled IATA codes,
 * and post-2019 airlines (e.g. AZ -> ITA Airways, JX -> STARLUX, SK -> SkyTeam).
 */
export const CURATED_AIRLINES: AirlineInfo[] = [
  { iata: 'NH', icao: 'ANA', name: 'All Nippon Airways' },
  { iata: 'NQ', icao: 'AJX', name: 'Air Japan' },
  { iata: 'CX', icao: 'CPA', name: 'Cathay Pacific' },
  { iata: 'UO', icao: 'HKE', name: 'HK Express' },
  { iata: 'HB', icao: 'HGB', name: 'Greater Bay Airlines' },
  { iata: 'HX', icao: 'CRK', name: 'Hong Kong Airlines' },
  { iata: 'JL', icao: 'JAL', name: 'Japan Airlines' },
  { iata: 'ZG', icao: 'TZP', name: 'ZIPAIR Tokyo' },
  { iata: 'MM', icao: 'APJ', name: 'Peach Aviation' },
  { iata: 'JX', icao: 'SJX', name: 'STARLUX Airlines' },
  { iata: 'BR', icao: 'EVA', name: 'EVA Air' },
  { iata: 'CI', icao: 'CAL', name: 'China Airlines' },
  { iata: 'SQ', icao: 'SIA', name: 'Singapore Airlines' },
  { iata: 'TR', icao: 'TGW', name: 'Scoot' },
  { iata: 'KE', icao: 'KAL', name: 'Korean Air' },
  { iata: 'OZ', icao: 'AAR', name: 'Asiana Airlines' },
  { iata: 'YP', icao: 'APZ', name: 'Air Premia' },
  { iata: 'TG', icao: 'THA', name: 'Thai Airways' },
  { iata: 'MH', icao: 'MAS', name: 'Malaysia Airlines' },
  { iata: 'GA', icao: 'GIA', name: 'Garuda Indonesia' },
  { iata: 'VN', icao: 'HVN', name: 'Vietnam Airlines' },
  { iata: 'PR', icao: 'PAL', name: 'Philippine Airlines' },
  { iata: 'CA', icao: 'CCA', name: 'Air China' },
  { iata: 'MU', icao: 'CES', name: 'China Eastern Airlines' },
  { iata: 'CZ', icao: 'CSN', name: 'China Southern Airlines' },
  { iata: 'MF', icao: 'CXA', name: 'XiamenAir' },
  { iata: 'ZH', icao: 'CSZ', name: 'Shenzhen Airlines' },
  { iata: 'HU', icao: 'CHH', name: 'Hainan Airlines' },
  { iata: 'AI', icao: 'AIC', name: 'Air India' },
  { iata: 'UL', icao: 'ALK', name: 'SriLankan Airlines' },
  { iata: 'QR', icao: 'QTR', name: 'Qatar Airways' },
  { iata: 'EK', icao: 'UAE', name: 'Emirates' },
  { iata: 'EY', icao: 'ETD', name: 'Etihad Airways' },
  { iata: 'WY', icao: 'OMA', name: 'Oman Air' },
  { iata: 'RJ', icao: 'RJA', name: 'Royal Jordanian' },
  { iata: 'TK', icao: 'THY', name: 'Turkish Airlines' },
  { iata: 'SV', icao: 'SVA', name: 'Saudia' },
  { iata: 'ET', icao: 'ETH', name: 'Ethiopian Airlines' },
  { iata: 'KQ', icao: 'KQA', name: 'Kenya Airways' },
  { iata: 'AT', icao: 'RAM', name: 'Royal Air Maroc' },
  { iata: 'MS', icao: 'MSR', name: 'EgyptAir' },
  { iata: 'SA', icao: 'SAA', name: 'South African Airways' },
  { iata: 'BA', icao: 'BAW', name: 'British Airways' },
  { iata: 'VS', icao: 'VIR', name: 'Virgin Atlantic' },
  { iata: 'AF', icao: 'AFR', name: 'Air France' },
  { iata: 'KL', icao: 'KLM', name: 'KLM' },
  { iata: 'LH', icao: 'DLH', name: 'Lufthansa' },
  { iata: '4Y', icao: 'OCN', name: 'Discover Airlines' },
  { iata: 'LX', icao: 'SWR', name: 'SWISS' },
  { iata: 'OS', icao: 'AUA', name: 'Austrian Airlines' },
  { iata: 'SN', icao: 'BEL', name: 'Brussels Airlines' },
  { iata: 'AZ', icao: 'ITY', name: 'ITA Airways' },
  { iata: 'IB', icao: 'IBE', name: 'Iberia' },
  { iata: 'UX', icao: 'AEA', name: 'Air Europa' },
  { iata: 'TP', icao: 'TAP', name: 'TAP Air Portugal' },
  { iata: 'AY', icao: 'FIN', name: 'Finnair' },
  { iata: 'SK', icao: 'SAS', name: 'SAS Scandinavian Airlines' },
  { iata: 'LO', icao: 'LOT', name: 'LOT Polish Airlines' },
  { iata: 'A3', icao: 'AEE', name: 'Aegean Airlines' },
  { iata: 'OU', icao: 'CTN', name: 'Croatia Airlines' },
  { iata: 'RO', icao: 'ROT', name: 'TAROM' },
  { iata: 'EI', icao: 'EIN', name: 'Aer Lingus' },
  { iata: 'FI', icao: 'ICE', name: 'Icelandair' },
  { iata: 'UA', icao: 'UAL', name: 'United Airlines' },
  { iata: 'AA', icao: 'AAL', name: 'American Airlines' },
  { iata: 'DL', icao: 'DAL', name: 'Delta Air Lines' },
  { iata: 'AS', icao: 'ASA', name: 'Alaska Airlines' },
  { iata: 'HA', icao: 'HAL', name: 'Hawaiian Airlines' },
  { iata: 'B6', icao: 'JBU', name: 'JetBlue' },
  { iata: 'AC', icao: 'ACA', name: 'Air Canada' },
  { iata: 'WS', icao: 'WJA', name: 'WestJet' },
  { iata: 'AM', icao: 'AMX', name: 'Aeromexico' },
  { iata: 'AV', icao: 'AVA', name: 'Avianca' },
  { iata: 'CM', icao: 'CMP', name: 'Copa Airlines' },
  { iata: 'AR', icao: 'ARG', name: 'Aerolineas Argentinas' },
  { iata: 'LA', icao: 'LAN', name: 'LATAM Airlines' },
  { iata: 'QF', icao: 'QFA', name: 'Qantas' },
  { iata: 'NZ', icao: 'ANZ', name: 'Air New Zealand' },
  { iata: 'FJ', icao: 'FJI', name: 'Fiji Airways' }
]
