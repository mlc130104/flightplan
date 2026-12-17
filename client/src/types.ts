export type Cabin = 'first' | 'business' | 'premium' | 'economy'

export type Direction = 'oneway' | 'roundtrip'

export type LegDirection = 'outbound' | 'inbound'

export interface FareDefinition {
  code: string
  cabin: Cabin
  saver: boolean
  name: string
}

export interface EngineConfigSummary {
  id: string
  name: string
  website: string
  fares: FareDefinition[]
}

export interface AirlineInfo {
  iata: string
  icao: string | null
  name: string
  alliances?: string[]
}

export interface AircraftInfo {
  iata: string | null
  icao: string | null
  name: string
}

export interface CabinOption {
  value: Cabin
  label: string
}

export interface AppConfig {
  engines: EngineConfigSummary[]
  aircraft: AircraftInfo[]
  airlines: AirlineInfo[]
  cabins: CabinOption[]
}

export interface SegmentRow {
  id: number
  awardId: number
  position: number
  airline: string
  flight: string
  aircraft: string | null
  fromCity: string
  toCity: string
  date: string
  departure: string
  arrival: string
  duration: number | null
  nextConnection: number | null
  cabin: string | null
  stops: number
  lagDays: number
  bookingCode: string | null
  updatedAt: string
}

export interface AwardWithSegments {
  id: number
  requestId: number | null
  engine: string
  partner: number
  fromCity: string
  toCity: string
  date: string
  cabin: Cabin
  mixed: number
  duration: number | null
  stops: number
  quantity: number
  mileage: number | null
  fees: string | null
  fares: string
  updatedAt: string
  segments: SegmentRow[]
}

export interface RouteStatRow {
  engine: string
  fromCity: string
  toCity: string
  awardCount: number
  minDate: string
  maxDate: string
  lastUpdated: string
}

export interface DbStats {
  totalRequests: number
  totalAwards: number
  routes: RouteStatRow[]
}

export interface SearchFilters {
  fromCity: string
  toCity: string
  startDate: string
  endDate: string
  direction: Direction
  quantity: number
  cabins: Cabin[]
  selectedEngines: string[]
  selectedAirlines: string[]
  maxStops: number
  showPartner: boolean
  showWaitlisted: boolean
  showNonSaver: boolean
  showMixedCabin: boolean
}

export interface ParsedFareToken {
  raw: string
  code: string
  waitlisted: boolean
  saver: boolean
  name: string
  cabin: Cabin | null
}

export interface FilteredAward extends AwardWithSegments {
  leg: LegDirection
  parsedFares: ParsedFareToken[]
}

export interface DayEngineSummary {
  engine: string
  cabins: Cabin[]
  confirmedCount: number
  waitlistedCount: number
  hasOutbound: boolean
  hasInbound: boolean
}

export interface CalendarDay {
  date: string
  dayOfMonth: number
  isWeekend: boolean
  isToday: boolean
  awards: FilteredAward[]
  summaries: DayEngineSummary[]
}

export interface CalendarMonth {
  key: string
  label: string
  year: number
  month: number
  startDay: number
  days: CalendarDay[]
}
