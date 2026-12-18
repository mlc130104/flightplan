export type Cabin = 'first' | 'business' | 'premium' | 'economy'

export type Direction = 'oneway' | 'roundtrip'

export type LegDirection = 'outbound' | 'inbound'

export type RequestSource = 'search' | 'import' | 'seed'

export type RequestStatus = 'pending' | 'success' | 'failed'

export type OfferStatus = 'open' | 'waitlisted'

export type PricingBasis = 'per_passenger' | 'total_party' | 'oneway' | 'roundtrip'

export type CoverageState = 'unchecked' | 'checked-empty' | 'failed' | 'stale' | 'available'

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
  accent: string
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

export interface RequestScopeKey {
  engine: string
  accountScope: string
  partners: boolean
  fromCity: string
  toCity: string
  departDate: string
  returnDate: string | null
  cabin: Cabin | null
  quantity: number
}

export interface RequestInput {
  engine: string
  accountScope?: string
  partners: boolean
  fromCity: string
  toCity: string
  departDate: string
  returnDate?: string | null
  cabin?: Cabin | null
  quantity?: number
  assets: string
  source?: RequestSource
  status?: RequestStatus
  errorMessage?: string | null
  capturedAt?: string
  parsedAt?: string | null
  parserVersion?: string | null
  contentHash?: string | null
  offerCount?: number
  isLatestSuccess?: boolean
}

export interface RequestRow {
  id: number
  engine: string
  accountScope: string
  partners: number
  fromCity: string
  toCity: string
  departDate: string
  returnDate: string | null
  cabin: string | null
  quantity: number
  assets: string
  source: RequestSource
  status: RequestStatus
  errorMessage: string | null
  capturedAt: string
  parsedAt: string | null
  parserVersion: string | null
  contentHash: string | null
  offerCount: number
  isLatestSuccess: number
  updatedAt: string
}

export interface OfferInput {
  requestId?: number | null
  engine: string
  legDirection: LegDirection
  fareCode: string
  fareName: string
  saver: boolean
  cabin: Cabin
  segmentCabins: Cabin[]
  longestCabin?: Cabin | null
  mixed: boolean
  status: OfferStatus
  requestedPassengers: number
  seatsKnown?: number | null
  seatsExact: boolean
  mileage?: number | null
  cashAmount?: number | null
  cashCurrency?: string | null
  fees?: string | null
  pricingBasis?: PricingBasis | null
  isConfirmedPair?: boolean
}

export interface OfferRow {
  id: number
  awardId: number
  requestId: number | null
  engine: string
  legDirection: LegDirection
  fareCode: string
  fareName: string
  saver: number
  cabin: Cabin
  segmentCabins: Cabin[]
  longestCabin: Cabin | null
  mixed: number
  status: OfferStatus
  requestedPassengers: number
  seatsKnown: number | null
  seatsExact: number
  mileage: number | null
  cashAmount: number | null
  cashCurrency: string | null
  fees: string | null
  pricingBasis: PricingBasis | null
  isConfirmedPair: number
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
  longestCabin?: Cabin | null
  mixed: boolean
  duration?: number | null
  stops?: number
  quantity?: number
  mileage?: number | null
  fees?: string | null
  fares: string
  itineraryKey?: string | null
  legDirection?: LegDirection
  capturedAt?: string | null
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
  longestCabin: Cabin | null
  mixed: number
  duration: number | null
  stops: number
  quantity: number
  mileage: number | null
  fees: string | null
  fares: string
  itineraryKey: string | null
  legDirection: LegDirection
  capturedAt: string | null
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
  offers: OfferRow[]
  requestStatus?: RequestStatus | null
  refreshWarning?: string | null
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

export interface SearchFilterParams extends SearchParams {
  date?: string
  airlines?: string[]
  maxStops?: number
  showPartner?: boolean
  showWaitlisted?: boolean
  showNonSaver?: boolean
  showMixedCabin?: boolean
  offset?: number
  staleAfterHours?: number
}

export interface SearchPageResult {
  items: AwardWithSegments[]
  total: number
  offset: number
  limit: number
  hasMore: boolean
  truncated: boolean
}

export interface DateCoverageEntry {
  date: string
  engine: string
  direction: LegDirection
  state: CoverageState
  capturedAt: string | null
  lastAttemptAt: string | null
  lastAttemptStatus: 'success' | 'failed' | null
  lastAttemptError: string | null
  offerCount: number
}

export interface DayEngineSummary {
  engine: string
  cabins: Cabin[]
  longestCabins: Cabin[]
  hasMixedCabinMismatch: boolean
  confirmedCount: number
  waitlistedCount: number
  hasOutbound: boolean
  hasInbound: boolean
  confirmedPairCount: number
  latestCapturedAt: string | null
  hasStaleWarning: boolean
  hasRefreshFailureWarning: boolean
}

export interface CalendarDaySummary {
  date: string
  awardCount: number
  offerCount: number
  summaries: DayEngineSummary[]
}

export interface CalendarResponse {
  range: {
    startDate: string
    endDate: string
  }
  totalMatchingAwards: number
  totalMatchingOffers: number
  operatingAirlines: Array<{ code: string; name: string }>
  days: Record<string, CalendarDaySummary>
  coverage: Record<string, DateCoverageEntry[]>
}

export interface RouteStatRow {
  engine: string
  fromCity: string
  toCity: string
  awardCount: number
  offerCount: number
  checkedDatesCount: number
  minDate: string
  maxDate: string
  lastCapturedAt: string | null
  lastUpdated: string
}

export interface DbStats {
  totalRequests: number
  totalAwards: number
  totalOffers: number
  routes: RouteStatRow[]
}
