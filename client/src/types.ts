export type Cabin = 'first' | 'business' | 'premium' | 'economy'

export type Direction = 'oneway' | 'roundtrip'

export type LegDirection = 'outbound' | 'inbound'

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

export interface AwardWithSegments {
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
  requestStatus?: string | null
  refreshWarning?: string | null
  segments: SegmentRow[]
  offers: OfferRow[]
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

export interface CalendarDay {
  date: string
  dayOfMonth: number
  isWeekend: boolean
  isToday: boolean
  summary: CalendarDaySummary | null
  coverage: DateCoverageEntry[]
  coverageState: CoverageState
  hasWarning: boolean
  ariaLabel: string
}

export interface CalendarMonth {
  key: string
  label: string
  year: number
  month: number
  startDay: number
  days: CalendarDay[]
}

export interface CalendarWindow {
  months: CalendarMonth[]
  totalMonthsInRange: number
  isWindowCapped: boolean
  displayedStartDate: string
  displayedEndDate: string
  nextWindowStartDate: string | null
  prevWindowStartDate: string | null
}
