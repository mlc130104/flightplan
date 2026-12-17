export type Cabin = 'first' | 'business' | 'premium' | 'economy'

export type Direction = 'oneway' | 'roundtrip'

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

export interface AirportInfo {
  iata: string
  icao: string | null
  name: string
  city: string
  country: string
  timezone: string
}

export interface DataMeta {
  generatedAt: string
  sources: Record<string, string>
  counts: {
    airports: number
    airlines: number
    aircraft: number
  }
}

export interface CabinOption {
  value: Cabin
  label: string
}

export interface RequestInput {
  engine: string
  partners: boolean
  fromCity: string
  toCity: string
  departDate: string
  returnDate?: string | null
  cabin?: Cabin | null
  quantity?: number
  assets: string
}

export interface RequestRow {
  id: number
  engine: string
  partners: number
  fromCity: string
  toCity: string
  departDate: string
  returnDate: string | null
  cabin: string | null
  quantity: number
  assets: string
  updatedAt: string
}

export interface AwardInput {
  requestId?: number | null
  engine: string
  partner: boolean
  fromCity: string
  toCity: string
  date: string
  cabin: Cabin
  mixed: boolean
  duration?: number | null
  stops?: number
  quantity?: number
  mileage?: number | null
  fees?: string | null
  fares: string
}

export interface AwardRow {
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
}

export interface SegmentInput {
  position: number
  airline: string
  flight: string
  aircraft?: string | null
  fromCity: string
  toCity: string
  date: string
  departure: string
  arrival: string
  duration?: number | null
  nextConnection?: number | null
  cabin?: Cabin | null
  stops?: number
  lagDays?: number
  bookingCode?: string | null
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

export interface AwardWithSegments extends AwardRow {
  segments: SegmentRow[]
}

export interface SearchParams {
  fromCity: string
  toCity: string
  startDate: string
  endDate: string
  direction: Direction
  quantity: number
  cabins?: Cabin[]
  engines?: string[]
  limit?: number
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
