import type {
  AwardWithSegments,
  Cabin,
  GroupedFlightGroup,
  OfferRow,
  OtaSortOption,
  ScratchpadItemWithSync,
  ScratchpadUpsertInput
} from '../types'

const CX_CABIN_MAP: Record<Cabin, string> = {
  economy: 'Y',
  premium: 'W',
  business: 'C',
  first: 'F'
}

export const CABIN_DISPLAY_ORDER: readonly Cabin[] = ['economy', 'premium', 'business', 'first']

export const CABIN_LABELS: Record<Cabin, string> = {
  first: 'First',
  business: 'Business',
  premium: 'Prem. Economy',
  economy: 'Economy'
}

/**
 * Orders items according to a user-defined loyalty program priority list (`programOrder`).
 * Items whose engine is not listed in `programOrder` keep their original relative order after listed ones.
 */
export function orderByProgramPreference<T>(
  items: readonly T[],
  getEngineId: (item: T) => string,
  programOrder?: readonly string[]
): T[] {
  if (!programOrder || programOrder.length === 0) {
    return [...items]
  }
  const rank = new Map<string, number>()
  programOrder.forEach((code, idx) => {
    const upper = code.trim().toUpperCase()
    if (upper && !rank.has(upper)) {
      rank.set(upper, idx)
    }
  })
  return items
    .map((item, idx) => ({
      item,
      idx,
      rank: rank.get(getEngineId(item).trim().toUpperCase()) ?? Number.MAX_SAFE_INTEGER
    }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
    .map((entry) => entry.item)
}

/**
 * Moves a single program up or down by one slot within the normalized full list of engines.
 */
export function moveProgramInOrder(
  allEngineIds: readonly string[],
  currentOrder: readonly string[],
  engineId: string,
  direction: 'up' | 'down'
): string[] {
  const normalizedAll = [...new Set(allEngineIds.map((e) => e.trim().toUpperCase()).filter(Boolean))]
  const ordered = orderByProgramPreference(normalizedAll, (id) => id, currentOrder)
  const target = engineId.trim().toUpperCase()
  const idx = ordered.indexOf(target)
  if (idx === -1) return ordered
  const swapIdx = direction === 'up' ? idx - 1 : idx + 1
  if (swapIdx < 0 || swapIdx >= ordered.length) return ordered
  const next = [...ordered]
  ;[next[idx], next[swapIdx]] = [next[swapIdx], next[idx]]
  return next
}

export const MAX_SCAN_RANGE_DAYS = 31

export function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

export function diffDaysIso(startIso: string, endIso: string): number {
  const [sy, sm, sd] = startIso.split('-').map(Number)
  const [ey, em, ed] = endIso.split('-').map(Number)
  const sMs = Date.UTC(sy, sm - 1, sd)
  const eMs = Date.UTC(ey, em - 1, ed)
  return Math.round((eMs - sMs) / (24 * 60 * 60 * 1000))
}

export function clampScanRange(
  startIso: string,
  endIso: string,
  maxDays = MAX_SCAN_RANGE_DAYS
): { startDate: string; endDate: string; dayCount: number; clamped: boolean } {
  const startDate = startIso
  if (endIso < startDate) {
    return { startDate, endDate: startDate, dayCount: 1, clamped: false }
  }
  const span = diffDaysIso(startDate, endIso)
  const maxSpan = Math.max(0, maxDays - 1)
  if (span > maxSpan) {
    return {
      startDate,
      endDate: addDaysIso(startDate, maxSpan),
      dayCount: maxSpan + 1,
      clamped: true
    }
  }
  return { startDate, endDate: endIso, dayCount: span + 1, clamped: false }
}

export function updateScanRangeStart(
  prevStart: string,
  prevEnd: string,
  nextStart: string,
  maxDays = MAX_SCAN_RANGE_DAYS
): { startDate: string; endDate: string; clamped: boolean } {
  const prevSpan = Math.max(0, diffDaysIso(prevStart, prevEnd))
  if (nextStart > prevEnd) {
    const cappedSpan = Math.min(prevSpan, Math.max(0, maxDays - 1))
    return {
      startDate: nextStart,
      endDate: addDaysIso(nextStart, cappedSpan),
      clamped: prevSpan > cappedSpan
    }
  }
  const { startDate, endDate, clamped } = clampScanRange(nextStart, prevEnd, maxDays)
  return { startDate, endDate, clamped }
}

export function updateScanRangeEnd(
  prevStart: string,
  nextEnd: string,
  maxDays = MAX_SCAN_RANGE_DAYS
): { startDate: string; endDate: string; clamped: boolean } {
  if (nextEnd < prevStart) {
    return { startDate: nextEnd, endDate: nextEnd, clamped: false }
  }
  const { startDate, endDate, clamped } = clampScanRange(prevStart, nextEnd, maxDays)
  return { startDate, endDate, clamped }
}

export function shiftScanRange(
  startIso: string,
  endIso: string,
  deltaDays: number
): { startDate: string; endDate: string } {
  return {
    startDate: addDaysIso(startIso, deltaDays),
    endDate: addDaysIso(endIso, deltaDays)
  }
}

export function applyScanRangePreset(
  startIso: string,
  days: number,
  maxDays = MAX_SCAN_RANGE_DAYS
): { startDate: string; endDate: string } {
  const clampedDays = Math.min(maxDays, Math.max(1, Math.trunc(days)))
  return {
    startDate: startIso,
    endDate: addDaysIso(startIso, clampedDays - 1)
  }
}

/**
 * Builds chronological adjacent dates for `Fetch ±1d` / `Fetch ±3d` stepping
 * so CX date-strip `upsell` and NH `±1d` arrow `modify()` hit sequential transitions.
 */
export function buildAdjacentStepDates(
  centerDate: string,
  radius: 1 | 3,
  alreadyCheckedDates: ReadonlySet<string> = new Set()
): string[] {
  const candidates: string[] = []
  for (let offset = -radius; offset <= radius; offset++) {
    const d = addDaysIso(centerDate, offset)
    if (!alreadyCheckedDates.has(d)) {
      candidates.push(d)
    }
  }
  if (candidates.length > 0) {
    return candidates
  }
  // If all dates in radius were already cached, refresh all dates in chronological order
  const all: string[] = []
  for (let offset = -radius; offset <= radius; offset++) {
    all.push(addDaysIso(centerDate, offset))
  }
  return all
}

/**
 * Builds simple external booking handoff links (`target="_blank"`) that never disturb warm scraping Chrome windows.
 */
export function buildExternalBookingLink(
  award: AwardWithSegments,
  preferredCabin: Cabin,
  quantity: number
): { url: string; label: string } {
  const engine = award.engine.toUpperCase()
  if (engine === 'CX') {
    const searchUrl =
      'https://www.cathaypacific.com/cx/en_HK/book-a-trip/redeem-flights/redeem-flight-awards.html'
    const compactDate = award.date.replace(/-/g, '')
    const bestCabin =
      award.offers.find((o) => o.cabin === preferredCabin)?.cabin ??
      award.offers[0]?.cabin ??
      award.cabin
    const params = new URLSearchParams({
      ACTION: 'RED_AWARD_SEARCH',
      ENTRYPOINT: searchUrl,
      ENTRYLANGUAGE: 'en',
      ENTRYCOUNTRY: 'HK',
      RETURNURL: searchUrl,
      ERRORURL: searchUrl,
      LOGINURL: 'https://www.cathaypacific.com/cx/en_HK/sign-in.html',
      BRAND: 'CX',
      TRIPTYPE: 'O',
      CABINCLASS: CX_CABIN_MAP[bestCabin] ?? 'C',
      ADULT: String(Math.max(1, quantity)),
      CHILD: '0',
      FLEXIBLEDATE: 'true',
      'ORIGIN[1]': award.fromCity.toUpperCase(),
      'DESTINATION[1]': award.toCity.toUpperCase(),
      'DEPARTUREDATE[1]': compactDate,
      isChecked: 'TRUE'
    })
    return {
      url: `https://api.cathaypacific.com/redibe/IBEFacade?${params.toString()}`,
      label: 'Book on Cathay'
    }
  }

  if (engine === 'NH') {
    return {
      url: 'https://www.ana.co.jp/en/hk/amc/reference/tukau/award/int/usage.html',
      label: 'Book on ANA'
    }
  }

  if (engine === 'AS') {
    const params = new URLSearchParams({
      O: award.fromCity.toUpperCase(),
      D: award.toCity.toUpperCase(),
      OD: award.date,
      A: String(Math.max(1, quantity)),
      RT: 'false',
      ShoppingMethod: 'onlineaward',
      locale: 'en-us'
    })
    return {
      url: `https://www.alaskaair.com/search/results?${params.toString()}`,
      label: 'Book on Alaska'
    }
  }

  if (engine === 'AV') {
    return {
      url: 'https://www.lifemiles.com/fly/find',
      label: 'Book on LifeMiles'
    }
  }

  if (engine === 'BA') {
    return {
      url: 'https://www.britishairways.com/travel/redeem/execclub/_gf/en_hk?eId=106019&tab_selected=redeem&redemption_type=STD_RED',
      label: 'Book on British Airways'
    }
  }

  return {
    url: '#',
    label: `Book on ${engine}`
  }
}

export function selectRepresentativeOfferForCabin(
  offers: readonly OfferRow[],
  cabin: Cabin
): OfferRow | null {
  const matching = offers.filter((o) => o.cabin === cabin)
  if (matching.length === 0) return null

  return [...matching].sort((a, b) => {
    // Open offers ahead of waitlisted
    if (a.status !== b.status) {
      return a.status === 'open' ? -1 : 1
    }
    // Lowest mileage ahead of higher mileage (null last)
    if (a.mileage !== b.mileage) {
      if (a.mileage === null) return 1
      if (b.mileage === null) return -1
      return a.mileage - b.mileage
    }
    return a.id - b.id
  })[0]
}

function bestMileageForSort(award: AwardWithSegments, primaryCabin: Cabin): number {
  const primaryOpen = award.offers.find(
    (o) => o.cabin === primaryCabin && o.status === 'open' && o.mileage !== null
  )
  if (primaryOpen && primaryOpen.mileage !== null) return primaryOpen.mileage

  const anyOpen = award.offers
    .filter((o) => o.status === 'open' && o.mileage !== null)
    .map((o) => o.mileage as number)
  if (anyOpen.length > 0) return Math.min(...anyOpen)

  if (award.mileage !== null) return award.mileage
  return Number.MAX_SAFE_INTEGER
}

function departureSortKey(award: AwardWithSegments): string {
  return award.segments[0]?.departure ?? '99:99'
}

export function sortAwardsForOta(
  items: readonly AwardWithSegments[],
  sortBy: OtaSortOption,
  primaryCabin: Cabin
): AwardWithSegments[] {
  return [...items].sort((a, b) => {
    if (sortBy === 'recommended') {
      const aHasPrimaryOpen = a.offers.some(
        (o) => o.cabin === primaryCabin && o.status === 'open'
      )
      const bHasPrimaryOpen = b.offers.some(
        (o) => o.cabin === primaryCabin && o.status === 'open'
      )
      if (aHasPrimaryOpen !== bHasPrimaryOpen) {
        return aHasPrimaryOpen ? -1 : 1
      }
      if (a.stops !== b.stops) {
        return a.stops - b.stops
      }
      const milesDiff = bestMileageForSort(a, primaryCabin) - bestMileageForSort(b, primaryCabin)
      if (milesDiff !== 0) return milesDiff
      return (a.duration ?? 99999) - (b.duration ?? 99999)
    }

    if (sortBy === 'lowest_miles') {
      const aOpen = a.offers.some((o) => o.status === 'open')
      const bOpen = b.offers.some((o) => o.status === 'open')
      const milesDiff = bestMileageForSort(a, primaryCabin) - bestMileageForSort(b, primaryCabin)
      if (milesDiff !== 0) return milesDiff
      if (aOpen !== bOpen) return aOpen ? -1 : 1
      return (a.duration ?? 99999) - (b.duration ?? 99999)
    }

    if (sortBy === 'shortest_duration') {
      const durDiff = (a.duration ?? 99999) - (b.duration ?? 99999)
      if (durDiff !== 0) return durDiff
      return bestMileageForSort(a, primaryCabin) - bestMileageForSort(b, primaryCabin)
    }

    if (sortBy === 'earliest_departure') {
      return departureSortKey(a).localeCompare(departureSortKey(b))
    }

    if (sortBy === 'latest_departure') {
      return departureSortKey(b).localeCompare(departureSortKey(a))
    }

    return 0
  })
}

export function normalizeFlightDesignator(flight: string, airline?: string): string {
  const cleaned = flight.trim().toUpperCase().replace(/[\s-]+/g, '')
  const match = /^([A-Z0-9]{2})(\d+)$/.exec(cleaned)
  if (match) {
    return `${match[1]}${Number.parseInt(match[2], 10)}`
  }
  if (airline && /^\d+$/.test(cleaned)) {
    return `${airline.trim().toUpperCase()}${Number.parseInt(cleaned, 10)}`
  }
  return cleaned
}

export function buildPhysicalFlightNumberKey(award: AwardWithSegments): string {
  if (award.segments.length === 0) {
    return `${award.date}:${award.fromCity.toUpperCase()}-${award.toCity.toUpperCase()}:id-${award.id}`
  }
  return award.segments
    .map(
      (s) =>
        `${s.date}:${s.fromCity.toUpperCase()}-${s.toCity.toUpperCase()}:${normalizeFlightDesignator(s.flight, s.airline)}`
    )
    .join('|')
}

export function buildOfferPinKey(award: AwardWithSegments, cabin: Cabin): string {
  return `${buildPhysicalFlightNumberKey(award)}|${award.engine.toUpperCase()}|${cabin}`
}

export function pointsUnitForEngine(engineId: string): string {
  const upper = engineId.toUpperCase()
  if (upper === 'AS') return 'pts'
  if (upper === 'BA') return 'Avios'
  return 'mi'
}

export function buildScratchpadUpsertPayload(params: {
  award: AwardWithSegments
  cabin: Cabin
  offer: OfferRow
  carrierLabel: string
  aircraftLabel: string
  flightDesignators: string
}): ScratchpadUpsertInput {
  const { award, cabin, offer, carrierLabel, aircraftLabel, flightDesignators } = params
  const firstSeg = award.segments[0]
  const lastSeg = award.segments[award.segments.length - 1]
  const totalLagDays = award.segments.reduce((acc, s) => acc + (s.lagDays ?? 0), 0)
  const physicalFlightKey = buildPhysicalFlightNumberKey(award)

  return {
    pinKey: buildOfferPinKey(award, cabin),
    role: 'primary',
    engine: award.engine.toUpperCase(),
    cabin,
    flightDate: award.date,
    fromCity: award.fromCity.toUpperCase(),
    toCity: award.toCity.toUpperCase(),
    departure: firstSeg?.departure ?? '—',
    arrival: lastSeg?.arrival ?? '—',
    duration: award.duration,
    stops: award.stops,
    totalLagDays,
    flightDesignators,
    carrierLabel,
    aircraftLabel: aircraftLabel || null,
    physicalFlightKey,
    snapshotMileage: offer.mileage,
    snapshotFees: offer.fees,
    snapshotCashAmount: offer.cashAmount,
    snapshotCashCurrency: offer.cashCurrency,
    snapshotSeatsKnown: offer.seatsKnown,
    snapshotSeatsExact: offer.seatsExact === 1,
    snapshotStatus: offer.status,
    snapshotMixed: offer.mixed === 1,
    snapshotLongestCabin: offer.longestCabin,
    pinnedCapturedAt: award.capturedAt
  }
}

export function formatScratchpadMarkdown(
  items: readonly ScratchpadItemWithSync[],
  quantity: number
): string {
  if (items.length === 0) return '# Redemption Scratchpad\n\n(Empty)\n'

  const lines: string[] = [
    `# Flightplan Redemption Scratchpad (${quantity} ${quantity === 1 ? 'passenger' : 'passengers'})`,
    ''
  ]

  const primary = items.filter((i) => i.role === 'primary')
  if (primary.length > 0) {
    lines.push('## Required Points & Taxes (Primary Legs)')
    const byEngine = new Map<
      string,
      { miles: number; feesByCurr: Map<string, number>; legs: number }
    >()
    for (const item of primary) {
      const m = item.latestMileage ?? item.snapshotMileage ?? 0
      const amt = item.latestCashAmount ?? item.snapshotCashAmount
      const curr = item.latestCashCurrency ?? item.snapshotCashCurrency
      const entry = byEngine.get(item.engine) ?? { miles: 0, feesByCurr: new Map(), legs: 0 }
      entry.miles += m * quantity
      entry.legs += 1
      if (amt !== null && curr) {
        entry.feesByCurr.set(curr, (entry.feesByCurr.get(curr) ?? 0) + amt * quantity)
      }
      byEngine.set(item.engine, entry)
    }
    for (const [eng, t] of byEngine.entries()) {
      const unit = pointsUnitForEngine(eng)
      const fees = [...t.feesByCurr.entries()]
        .map(([c, a]) => `${a.toFixed(2).replace(/\.00$/, '')} ${c}`)
        .join(' + ')
      lines.push(
        `- **${eng}** (${t.legs} ${t.legs === 1 ? 'leg' : 'legs'}): **${t.miles.toLocaleString()} ${unit}**${fees ? ` + ${fees}` : ''}`
      )
    }
    lines.push('')
  }

  lines.push('## Pinned Flight Candidates')
  for (const item of items) {
    const unit = pointsUnitForEngine(item.engine)
    const miles = item.latestMileage ?? item.snapshotMileage
    const fees = item.latestFees ?? item.snapshotFees
    const statusTag =
      item.syncState === 'gone' ? ' ⚠️ GONE ON LAST CHECK' : item.role === 'backup' ? ' [Backup]' : ''
    lines.push(
      `- **${item.flightDate}** · \`${item.fromCity} → ${item.toCity}\` (${item.departure}–${item.arrival}) · **${item.flightDesignators}** (${item.carrierLabel}) · **${item.engine} ${CABIN_LABELS[item.cabin]}**: ${miles !== null ? `${miles.toLocaleString()} ${unit}/pax` : 'N/A'}${fees ? ` + ${fees}` : ''}${statusTag}`
    )
  }

  return lines.join('\n')
}

function buildPhysicalScheduleKey(award: AwardWithSegments): string | null {
  if (award.segments.length === 0) return null
  for (const s of award.segments) {
    if (!s.departure || !s.arrival) return null
  }
  return award.segments
    .map(
      (s) =>
        `${s.date}:${s.fromCity.toUpperCase()}-${s.toCity.toUpperCase()}:${s.departure}-${s.arrival}`
    )
    .join('|')
}

/**
 * Groups sorted `AwardWithSegments` rows by physical flight while maintaining 100% strict
 * per-program inventory isolation (never merging, copying, or inferring `seatsKnown`, `seatsExact`,
 * `status`, `mileage`, or `fees` across different loyalty programs).
 *
 * When a user-defined `programOrder` is provided (and sort is not `lowest_miles`), program rows
 * inside each multi-program physical flight card are ordered by that preference.
 */
export function groupAwardsByPhysicalFlight(
  items: readonly AwardWithSegments[],
  sortBy: OtaSortOption,
  primaryCabin: Cabin,
  programOrder?: readonly string[]
): GroupedFlightGroup[] {
  const sorted = sortAwardsForOta(items, sortBy, primaryCabin)

  interface MutableGroup {
    groupKey: string
    programAwards: AwardWithSegments[]
  }

  const groups: MutableGroup[] = []
  const byFlightKey = new Map<string, MutableGroup>()
  const byScheduleKey = new Map<string, MutableGroup>()

  for (const award of sorted) {
    const flightKey = buildPhysicalFlightNumberKey(award)
    const scheduleKey = buildPhysicalScheduleKey(award)

    let group = byFlightKey.get(flightKey)
    if (!group && scheduleKey) {
      group = byScheduleKey.get(scheduleKey)
    }

    if (!group) {
      group = {
        groupKey: flightKey,
        programAwards: []
      }
      groups.push(group)
    }

    byFlightKey.set(flightKey, group)
    if (scheduleKey && !byScheduleKey.has(scheduleKey)) {
      byScheduleKey.set(scheduleKey, group)
    }

    group.programAwards.push(award)
  }

  return groups.map((g) => {
    const byMetric = sortAwardsForOta(g.programAwards, sortBy, primaryCabin)
    const orderedPrograms =
      programOrder && programOrder.length > 0 && sortBy !== 'lowest_miles'
        ? orderByProgramPreference(byMetric, (a) => a.engine, programOrder)
        : byMetric
    const cabinsPresent = CABIN_DISPLAY_ORDER.filter((cabin) =>
      orderedPrograms.some((pa) => selectRepresentativeOfferForCabin(pa.offers, cabin) !== null)
    )

    return {
      groupKey: g.groupKey,
      representative: orderedPrograms[0],
      cabinsPresent,
      programAwards: orderedPrograms
    }
  })
}

export function formatDurationMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) return '—'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m}m`
  if (m === 0) return `${h}h`
  return `${h}h ${m}m`
}

export function formatRelativeFreshness(isoTimestamp: string | null, nowMs = Date.now()): string {
  if (!isoTimestamp) return 'Cached'
  const ts = new Date(isoTimestamp).getTime()
  if (!Number.isFinite(ts)) return 'Cached'
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 60) return 'Just now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDays = Math.floor(diffHr / 24)
  return `${diffDays}d ago`
}
