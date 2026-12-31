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
  supportedMetros?: Record<string, string[]>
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

export interface MetroDefinition {
  code: string
  name: string
  city: string
  country: string
  timezone: string
  airports: string[]
}

export type ExportFormat = 'json' | 'csv'

export type ExportScope = 'all' | 'filtered'

export interface AppDefaultsConfig {
  search: {
    oneWay: boolean
    partners: boolean
    cabin: Cabin
    quantity: number
    freshnessTtlHours: number
    freshnessTtlMinutes: number
  }
  export: {
    scope: ExportScope
    format: ExportFormat
    includeWaitlisted: boolean
    includeScratchpad: boolean
    gzip: boolean
  }
  harUrlMatchByEngine: Record<string, string>
}

export interface AppConfig {
  engines: EngineConfigSummary[]
  aircraft: AircraftInfo[]
  airlines: AirlineInfo[]
  cabins: CabinOption[]
  metros?: MetroDefinition[]
  defaults?: AppDefaultsConfig
}

export interface ExportTransferParams {
  format: ExportFormat
  engines?: string[]
  fromCities?: string[]
  toCities?: string[]
  startDate?: string
  endDate?: string
  cabins?: Cabin[]
  includeWaitlisted: boolean
  includeScratchpad: boolean
  gzip: boolean
}

export interface ExportTransferDownloadResult {
  filename: string
  awards: number
  offers: number
  scratchpad: number
  bytes: number
}

export interface ImportBundleSummary {
  schema: 'flightplan-bundle/v1'
  importedRequests: number
  skippedRequests: number
  awardsSaved: number
  offersSaved: number
  scratchpadUpserted: number
}

export interface ImportCaptureSummary {
  requestId: number
  skippedDuplicate: boolean
  awardsSaved: number
  offersSaved: number
  capturedAt: string
  contentHash: string
}

export interface ImportCapturePayload {
  engine: string
  fromCity: string
  toCity: string
  departDate: string
  returnDate?: string | null
  cabin?: Cabin | null
  quantity?: number
  partners?: boolean
  filename?: string
  urlMatch?: string
  contentBase64: string
}

export interface AirportSearchItem {
  code: string
  name: string
  city: string
  country: string
  timezone: string
  isMetro: boolean
  isCityPreset?: boolean
  airports?: string[]
  presetAirports?: string[]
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
  fromCities?: string[]
  toCities?: string[]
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

export interface RibbonEnginePrice {
  engine: string
  minMileage: number | null
  fees: string | null
  cabins: Cabin[]
  hasOpen: boolean
  hasWaitlisted: boolean
  capturedAt: string | null
  state: CoverageState
}

export interface RibbonDayItem {
  date: string
  isSelected: boolean
  lowestMileage: number | null
  lowestFees: string | null
  lowestCabin: Cabin | null
  awardCount: number
  offerCount: number
  state: CoverageState
  latestCapturedAt: string | null
  engines: RibbonEnginePrice[]
}

export interface RibbonResponse {
  fromCity: string
  toCity: string
  fromCities?: string[]
  toCities?: string[]
  selectedDate: string
  startDate?: string
  endDate?: string
  cabin: Cabin | null
  quantity: number
  days: RibbonDayItem[]
}

export type AccountState =
  | 'uninitialized'
  | 'signed_out'
  | 'signing_in'
  | 'ready'
  | 'busy'
  | 'attention_needed'

export type AttentionReason = 'captcha' | 'session_expired' | 'blocked' | 'cooldown'

export interface BurstQuotaStatus {
  limit: number
  used: number
  remaining: number
  windowMs: number
  resetAt: string | null
  tabUpsellsUsed?: number
  tabUpsellsLimit?: number
}

export interface AccountStatusSummary {
  engine: string
  name: string
  state: AccountState
  attentionReason: AttentionReason | null
  attentionMessage: string | null
  hasProfileOnDisk: boolean
  browserOpen: boolean
  lastVerifiedAt: string | null
  cooldownUntil: string | null
  quota: BurstQuotaStatus
  paceHint: string
}

export type LiveJobMode = 'exact' | 'step_dates' | 'extra_cabin'

export type LiveJobStatus =
  | 'queued'
  | 'running'
  | 'paused_cooldown'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled'

export interface LiveJobTaskProgress {
  engine: string
  fromCity?: string
  toCity?: string
  departDate: string
  cabin: Cabin
  status: 'queued' | 'running' | 'done' | 'skipped' | 'paused_cooldown' | 'failed' | 'cancelled'
  skippedReason?: string | null
  errorMessage?: string | null
  requestId?: number | null
  awardsIngested?: number
  offersIngested?: number
  startedAt?: string | null
  finishedAt?: string | null
}

export interface LiveSearchJob {
  id: string
  mode: LiveJobMode
  fromCity: string
  toCity: string
  fromCities?: string[]
  toCities?: string[]
  departDate: string
  startDate?: string
  endDate?: string
  dates: string[]
  flexDays?: number
  forceRefresh?: boolean
  cabin: Cabin
  quantity: number
  requestedEngines: string[]
  status: LiveJobStatus
  createdAt: string
  updatedAt: string
  tasks: LiveJobTaskProgress[]
}

export interface LiveEnginePlanPreview {
  engine: string
  eligible: boolean
  ineligibleReason: string | null
  liveOrigins: string[]
  liveDestinations: string[]
  compressedMetros: string[]
  expandedMetros: string[]
  totalCandidateCells: number
  skippedFreshCached: number
  willRunNow: number
  willPauseForCooldown: number
  quotaRemaining: number
  quotaLimit: number
}

export interface LiveBatchPlanPreview {
  fromCities: string[]
  toCities: string[]
  departDate: string
  startDate?: string
  endDate?: string
  dates: string[]
  flexDays: number
  forceRefresh: boolean
  maxQueriesForSingleEngine: number
  requiresConfirmation: boolean
  engines: LiveEnginePlanPreview[]
}

export type ScanRangeSpanPreset = 1 | 3 | 5 | 7 | 14

export type FlexDaysOption = 0 | 1 | 2 | 3 | 7

export type MultiDayListLayout = 'day_sections' | 'flat_best'

export type ScratchpadRole = 'primary' | 'backup'

export type ScratchpadSyncState = 'snapshot' | 'confirmed' | 'changed' | 'gone'

export interface ScratchpadItemWithSync {
  id: number
  pinKey: string
  role: ScratchpadRole
  engine: string
  cabin: Cabin
  flightDate: string
  fromCity: string
  toCity: string
  departure: string
  arrival: string
  duration: number | null
  stops: number
  totalLagDays: number
  flightDesignators: string
  carrierLabel: string
  aircraftLabel: string | null
  physicalFlightKey: string
  snapshotMileage: number | null
  snapshotFees: string | null
  snapshotCashAmount: number | null
  snapshotCashCurrency: string | null
  snapshotSeatsKnown: number | null
  snapshotSeatsExact: number
  snapshotStatus: OfferStatus
  snapshotMixed: number
  snapshotLongestCabin: Cabin | null
  pinnedCapturedAt: string | null
  createdAt: string
  updatedAt: string
  syncState: ScratchpadSyncState
  latestMileage: number | null
  latestFees: string | null
  latestCashAmount: number | null
  latestCashCurrency: string | null
  latestSeatsKnown: number | null
  latestSeatsExact: number
  latestStatus: OfferStatus | null
  latestCapturedAt: string | null
}

export interface ScratchpadUpsertInput {
  pinKey: string
  role?: ScratchpadRole
  engine: string
  cabin: Cabin
  flightDate: string
  fromCity: string
  toCity: string
  departure: string
  arrival: string
  duration?: number | null
  stops?: number
  totalLagDays?: number
  flightDesignators: string
  carrierLabel: string
  aircraftLabel?: string | null
  physicalFlightKey: string
  snapshotMileage?: number | null
  snapshotFees?: string | null
  snapshotCashAmount?: number | null
  snapshotCashCurrency?: string | null
  snapshotSeatsKnown?: number | null
  snapshotSeatsExact?: boolean | number
  snapshotStatus?: OfferStatus
  snapshotMixed?: boolean | number
  snapshotLongestCabin?: Cabin | null
  pinnedCapturedAt?: string | null
}

export type LiveStreamEvent =
  | { type: 'snapshot'; accounts: AccountStatusSummary[]; activeJobs: LiveSearchJob[] }
  | { type: 'account.updated'; account: AccountStatusSummary }
  | {
      type: 'account.attention'
      account: AccountStatusSummary
      title: string
      message: string
    }
  | { type: 'job.updated'; job: LiveSearchJob }
  | {
      type: 'job.task_done'
      job: LiveSearchJob
      task: LiveJobTaskProgress
    }

export type OtaViewMode = 'list' | 'calendar'

export type FlightListGroupingMode = 'grouped' | 'separate'

export interface GroupedFlightGroup {
  groupKey: string
  representative: AwardWithSegments
  cabinsPresent: Cabin[]
  programAwards: AwardWithSegments[]
}

export type OtaSortOption =
  | 'recommended'
  | 'lowest_miles'
  | 'shortest_duration'
  | 'earliest_departure'
  | 'latest_departure'
