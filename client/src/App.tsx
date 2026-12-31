import { CalendarDays, Inbox, Loader2, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import {
  cancelLiveJob,
  clearScratchpadAll,
  continueLiveJob,
  enqueueLiveJob,
  fetchCalendar,
  fetchConfig,
  fetchRibbon,
  fetchScratchpad,
  fetchStats,
  previewLiveJob,
  removeScratchpadByPinKey,
  removeScratchpadItem,
  searchAwardsPage,
  updateScratchpadRole,
  upsertScratchpadPin
} from './api'
import { AttentionBanner } from './components/AttentionBanner'
import { FilterSortBar } from './components/FilterSortBar'
import { GroupedFlightCard } from './components/GroupedFlightCard'
import { ImportExportModal } from './components/ImportExportModal'
import { LegendBar } from './components/LegendBar'
import { MultiMonthGrid } from './components/MultiMonthGrid'
import { OtaSearchBar } from './components/OtaSearchBar'
import { ProgramFlightCard } from './components/ProgramFlightCard'
import { ScratchpadDrawer } from './components/ScratchpadDrawer'
import { SevenDayRibbon } from './components/SevenDayRibbon'
import { TopAccountBar } from './components/TopAccountBar'
import { useLiveSearchStream } from './hooks/useLiveSearchStream'
import { useSearchSettings } from './hooks/useSearchSettings'
import { buildCalendarWindow } from './lib/calendar'
import {
  addDaysIso,
  applyScanRangePreset,
  buildAdjacentStepDates,
  CABIN_LABELS,
  clampScanRange,
  groupAwardsByPhysicalFlight,
  moveProgramInOrder,
  orderByProgramPreference,
  shiftScanRange,
  sortAwardsForOta,
  updateScanRangeEnd,
  updateScanRangeStart
} from './lib/ota'
import type {
  AppConfig,
  AwardWithSegments,
  Cabin,
  CalendarResponse,
  DbStats,
  FlightListGroupingMode,
  GroupedFlightGroup,
  LiveBatchPlanPreview,
  MultiDayListLayout,
  OtaSortOption,
  OtaViewMode,
  RibbonResponse,
  RouteStatRow,
  ScanRangeSpanPreset,
  ScratchpadItemWithSync,
  ScratchpadRole,
  ScratchpadUpsertInput
} from './types'

const FLIGHT_PAGE_SIZE = 250
const SCAN_START_KEY = 'flightplan_v2_scan_start'
const SCAN_END_KEY = 'flightplan_v2_scan_end'
const LEGACY_DEPART_DATE_KEY = 'flightplan_v2_depart_date'
const LEGACY_FLEX_DAYS_KEY = 'flightplan_v2_flex_days'
const PRIMARY_CABIN_KEY = 'flightplan_v2_primary_cabin'
const GROUPING_MODE_KEY = 'flightplan_v2_grouping_mode'
const MULTIDAY_LAYOUT_KEY = 'flightplan_v2_multiday_layout'
const SCRATCHPAD_DOCKED_KEY = 'flightplan_v2_scratchpad_docked'
const PROGRAM_ORDER_KEY = 'flightplan_v2_program_order'

function isValidIata(code: string): boolean {
  return /^[A-Z0-9]{3}$/.test(code.trim().toUpperCase())
}

function isValidDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function formatDaySectionHeader(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  })
}

function defaultScanRange(): { startDate: string; endDate: string; hasPersisted: boolean } {
  try {
    const savedStart = localStorage.getItem(SCAN_START_KEY)
    const savedEnd = localStorage.getItem(SCAN_END_KEY)
    if (savedStart && isValidDate(savedStart)) {
      const endCandidate = savedEnd && isValidDate(savedEnd) ? savedEnd : savedStart
      const clamped = clampScanRange(savedStart, endCandidate)
      return { startDate: clamped.startDate, endDate: clamped.endDate, hasPersisted: true }
    }
    // Seamless one-time migration from legacy Anchor Date + +-Flex Days
    const legacyDepart = localStorage.getItem(LEGACY_DEPART_DATE_KEY)
    if (legacyDepart && isValidDate(legacyDepart)) {
      const legacyFlexRaw = Number(localStorage.getItem(LEGACY_FLEX_DAYS_KEY))
      const legacyFlex = [0, 1, 2, 3, 7].includes(legacyFlexRaw) ? legacyFlexRaw : 0
      const start = addDaysIso(legacyDepart, -legacyFlex)
      const end = addDaysIso(legacyDepart, legacyFlex)
      const clamped = clampScanRange(start, end)
      return { startDate: clamped.startDate, endDate: clamped.endDate, hasPersisted: true }
    }
  } catch {
    // ignore storage errors
  }
  const future = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString().slice(0, 10)
  return { startDate: future, endDate: future, hasPersisted: false }
}

function defaultPrimaryCabin(): Cabin {
  try {
    const saved = localStorage.getItem(PRIMARY_CABIN_KEY) as Cabin | null
    if (saved && ['economy', 'premium', 'business', 'first'].includes(saved)) {
      return saved
    }
  } catch {
    // ignore
  }
  return 'economy'
}

function defaultGroupingMode(): FlightListGroupingMode {
  try {
    const saved = localStorage.getItem(GROUPING_MODE_KEY)
    if (saved === 'grouped' || saved === 'separate') {
      return saved
    }
  } catch {
    // ignore
  }
  return 'grouped'
}

function defaultMultiDayLayout(): MultiDayListLayout {
  try {
    const saved = localStorage.getItem(MULTIDAY_LAYOUT_KEY)
    if (saved === 'day_sections' || saved === 'flat_best') {
      return saved
    }
  } catch {
    // ignore
  }
  return 'day_sections'
}

function defaultScratchpadDocked(): boolean {
  try {
    return localStorage.getItem(SCRATCHPAD_DOCKED_KEY) === 'true'
  } catch {
    return false
  }
}

function defaultProgramOrder(): string[] {
  try {
    const raw = localStorage.getItem(PROGRAM_ORDER_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return [
      ...new Set(
        parsed
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim().toUpperCase())
          .filter((v) => /^[A-Z0-9]{2,8}$/.test(v))
      )
    ]
  } catch {
    return []
  }
}

function computeTwelveMonthWindow(anchorDate: string): { startDate: string; endDate: string } {
  const [y, m] = anchorDate.split('-').map(Number)
  const start = new Date(Date.UTC(y, m - 1, 1))
  const end = new Date(Date.UTC(y, m + 11, 0))
  const fmt = (d: Date) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
  return { startDate: fmt(start), endDate: fmt(end) }
}

export function App() {
  const [initialScanRange] = useState(defaultScanRange)
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [stats, setStats] = useState<DbStats | null>(null)
  const [viewMode, setViewMode] = useState<OtaViewMode>('list')
  const [scanStartDate, setScanStartDate] = useState<string>(initialScanRange.startDate)
  const [scanEndDate, setScanEndDate] = useState<string>(initialScanRange.endDate)
  const [rangeClampedNotice, setRangeClampedNotice] = useState<boolean>(false)
  const [selectedWindowDay, setSelectedWindowDay] = useState<string | null>(null)
  const [forceRefresh, setForceRefresh] = useState<boolean>(false)
  const [primaryCabin, setPrimaryCabin] = useState<Cabin>(defaultPrimaryCabin)
  const [groupingMode, setGroupingMode] = useState<FlightListGroupingMode>(defaultGroupingMode)
  const [multiDayLayout, setMultiDayLayout] = useState<MultiDayListLayout>(defaultMultiDayLayout)
  const [sortBy, setSortBy] = useState<OtaSortOption>('recommended')
  const [refreshTick, setRefreshTick] = useState(0)

  const [livePlan, setLivePlan] = useState<LiveBatchPlanPreview | null>(null)
  const [ribbon, setRibbon] = useState<RibbonResponse | null>(null)
  const [ribbonLoading, setRibbonLoading] = useState(false)

  const [flights, setFlights] = useState<AwardWithSegments[]>([])
  const [flightsTotal, setFlightsTotal] = useState(0)
  const [flightsHasMore, setFlightsHasMore] = useState(false)
  const [flightsLoading, setFlightsLoading] = useState(false)

  const [calendarData, setCalendarData] = useState<CalendarResponse | null>(null)
  const [calendarLoading, setCalendarLoading] = useState(false)

  const [scratchpadItems, setScratchpadItems] = useState<ScratchpadItemWithSync[]>([])
  const [scratchpadOpen, setScratchpadOpen] = useState<boolean>(false)
  const [scratchpadDocked, setScratchpadDocked] = useState<boolean>(defaultScratchpadDocked)
  const [recheckingPinId, setRecheckingPinId] = useState<number | null>(null)
  const [programOrder, setProgramOrder] = useState<string[]>(defaultProgramOrder)
  const [transferModalOpen, setTransferModalOpen] = useState<boolean>(false)

  const [error, setError] = useState<string | null>(null)

  const { filters, updateFilters, applyCachedRoute } = useSearchSettings(stats, config)

  const fromCities = useMemo(
    () =>
      filters.fromCities && filters.fromCities.length > 0
        ? filters.fromCities
        : [filters.fromCity],
    [filters.fromCities, filters.fromCity]
  )
  const toCities = useMemo(
    () =>
      filters.toCities && filters.toCities.length > 0 ? filters.toCities : [filters.toCity],
    [filters.toCities, filters.toCity]
  )

  useEffect(() => {
    if (filters.direction !== 'oneway') {
      updateFilters({ direction: 'oneway' })
    }
  }, [filters.direction, updateFilters])

  useEffect(() => {
    try {
      localStorage.setItem(SCAN_START_KEY, scanStartDate)
      localStorage.setItem(SCAN_END_KEY, scanEndDate)
    } catch {
      // ignore
    }
  }, [scanStartDate, scanEndDate])

  useEffect(() => {
    try {
      localStorage.setItem(PRIMARY_CABIN_KEY, primaryCabin)
    } catch {
      // ignore
    }
  }, [primaryCabin])

  useEffect(() => {
    try {
      localStorage.setItem(GROUPING_MODE_KEY, groupingMode)
    } catch {
      // ignore
    }
  }, [groupingMode])

  useEffect(() => {
    try {
      localStorage.setItem(MULTIDAY_LAYOUT_KEY, multiDayLayout)
    } catch {
      // ignore
    }
  }, [multiDayLayout])

  useEffect(() => {
    try {
      localStorage.setItem(SCRATCHPAD_DOCKED_KEY, String(scratchpadDocked))
    } catch {
      // ignore
    }
  }, [scratchpadDocked])

  useEffect(() => {
    try {
      if (programOrder.length === 0) {
        localStorage.removeItem(PROGRAM_ORDER_KEY)
      } else {
        localStorage.setItem(PROGRAM_ORDER_KEY, JSON.stringify(programOrder))
      }
    } catch {
      // ignore
    }
  }, [programOrder])

  const {
    accounts,
    activeJobs,
    streamConnected,
    liveMutedByEngine,
    toggleLiveMute,
    upsertAccount,
    upsertJob,
    notificationPermission,
    requestBrowserNotifications
  } = useLiveSearchStream({
    onTaskCompleted: () => {
      setRecheckingPinId(null)
      setRefreshTick((n) => n + 1)
    }
  })

  // Load initial config, stats, and SQLite scratchpad
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      fetchConfig(controller.signal),
      fetchStats(controller.signal),
      fetchScratchpad(controller.signal).catch(() => ({ items: [] }))
    ])
      .then(([cfg, st, pad]) => {
        setConfig(cfg)
        setStats(st)
        setScratchpadItems(pad.items)
        if (!initialScanRange.hasPersisted && st.routes.length > 0) {
          const best = [...st.routes].sort((a, b) => b.awardCount - a.awardCount)[0]
          if (best?.minDate && isValidDate(best.minDate)) {
            const endCandidate =
              best.maxDate && isValidDate(best.maxDate) ? best.maxDate : best.minDate
            const clamped = clampScanRange(best.minDate, endCandidate)
            setScanStartDate(clamped.startDate)
            setScanEndDate(clamped.endDate)
          }
        }
      })
      .catch((err) => {
        if ((err as Error).name !== 'AbortError') {
          setError((err as Error).message || 'Failed to load server configuration')
        }
      })
    return () => controller.abort()
  }, [initialScanRange.hasPersisted])

  // Refresh stats & Scratchpad live-sync badges whenever a live task ingests new awards
  useEffect(() => {
    if (refreshTick === 0) return
    const controller = new AbortController()
    fetchStats(controller.signal)
      .then(setStats)
      .catch(() => {})
    fetchScratchpad(controller.signal)
      .then((res) => setScratchpadItems(res.items))
      .catch(() => {})
    return () => controller.abort()
  }, [refreshTick])

  const allOriginsValid = useMemo(() => fromCities.every(isValidIata), [fromCities])
  const allDestsValid = useMemo(() => toCities.every(isValidIata), [toCities])
  const isMultiDayRange = scanEndDate > scanStartDate

  const activeWindowRange = useMemo(() => {
    if (isMultiDayRange && selectedWindowDay === null) {
      return {
        startDate: scanStartDate,
        endDate: scanEndDate,
        exactDate: undefined as string | undefined
      }
    }
    const target = selectedWindowDay && isMultiDayRange ? selectedWindowDay : scanStartDate
    return {
      startDate: target,
      endDate: target,
      exactDate: target
    }
  }, [scanStartDate, scanEndDate, isMultiDayRange, selectedWindowDay])

  const oneWayQueryFilters = useMemo(() => {
    const { startDate, endDate } =
      viewMode === 'calendar'
        ? { startDate: filters.startDate, endDate: filters.endDate }
        : { startDate: activeWindowRange.startDate, endDate: activeWindowRange.endDate }
    return {
      ...filters,
      fromCities,
      toCities,
      direction: 'oneway' as const,
      startDate,
      endDate
    }
  }, [filters, fromCities, toCities, viewMode, activeWindowRange])

  // Fetch Target Scan Strip (exact [scanStartDate..scanEndDate] when multi-day, or 7-day context ribbon when 1 day)
  useEffect(() => {
    if (!allOriginsValid || !allDestsValid || !isValidDate(scanStartDate) || !isValidDate(scanEndDate)) {
      setRibbon(null)
      return
    }

    const controller = new AbortController()
    setRibbonLoading(true)
    fetchRibbon(
      {
        fromCity: fromCities[0],
        toCity: toCities[0],
        fromCities,
        toCities,
        ...(isMultiDayRange
          ? {
              startDate: scanStartDate,
              endDate: scanEndDate,
              date: selectedWindowDay ?? scanStartDate
            }
          : {
              date: scanStartDate,
              radiusDays: 3
            }),
        quantity: filters.quantity,
        cabin: filters.cabins.length === 1 ? filters.cabins[0] : null,
        engines: filters.selectedEngines,
        maxStops: filters.maxStops,
        showPartner: filters.showPartner,
        showWaitlisted: filters.showWaitlisted
      },
      controller.signal
    )
      .then((res) => {
        setRibbon(res)
        setRibbonLoading(false)
      })
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return
        setRibbonLoading(false)
      })

    return () => controller.abort()
  }, [
    allOriginsValid,
    allDestsValid,
    fromCities,
    toCities,
    filters.quantity,
    filters.cabins,
    filters.selectedEngines,
    filters.maxStops,
    filters.showPartner,
    filters.showWaitlisted,
    scanStartDate,
    scanEndDate,
    isMultiDayRange,
    selectedWindowDay,
    refreshTick
  ])

  // Fetch Flight List across Multi-O/D + active Target Scan Range
  useEffect(() => {
    if (!allOriginsValid || !allDestsValid || !isValidDate(scanStartDate) || !isValidDate(scanEndDate)) {
      setFlights([])
      setFlightsTotal(0)
      setFlightsHasMore(false)
      return
    }

    const controller = new AbortController()
    setFlightsLoading(true)
    setError(null)

    searchAwardsPage(
      {
        ...oneWayQueryFilters,
        startDate: activeWindowRange.startDate,
        endDate: activeWindowRange.endDate
      },
      { date: activeWindowRange.exactDate, offset: 0, limit: FLIGHT_PAGE_SIZE },
      controller.signal
    )
      .then((page) => {
        setFlights(page.items)
        setFlightsTotal(page.total)
        setFlightsHasMore(page.hasMore)
        setFlightsLoading(false)
      })
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return
        setError((err as Error).message || 'Failed to load flights')
        setFlightsLoading(false)
      })

    return () => controller.abort()
  }, [
    allOriginsValid,
    allDestsValid,
    oneWayQueryFilters,
    activeWindowRange,
    scanStartDate,
    scanEndDate,
    refreshTick
  ])

  // Fetch 12-Month Calendar Summary
  useEffect(() => {
    if (
      !allOriginsValid ||
      !allDestsValid ||
      !isValidDate(filters.startDate) ||
      !isValidDate(filters.endDate) ||
      filters.endDate < filters.startDate
    ) {
      setCalendarData(null)
      return
    }

    const controller = new AbortController()
    setCalendarLoading(true)

    fetchCalendar(
      { ...filters, fromCities, toCities, direction: 'oneway' },
      controller.signal
    )
      .then((res) => {
        setCalendarData(res)
        setCalendarLoading(false)
      })
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return
        setCalendarLoading(false)
      })

    return () => controller.abort()
  }, [allOriginsValid, allDestsValid, filters, fromCities, toCities, refreshTick])

  const orderedEngines = useMemo(
    () => orderByProgramPreference(config?.engines ?? [], (e) => e.id, programOrder),
    [config, programOrder]
  )

  const orderedAccounts = useMemo(
    () => orderByProgramPreference(accounts, (a) => a.engine, programOrder),
    [accounts, programOrder]
  )

  const allEngineIds = useMemo(
    () => orderedEngines.map((e) => e.id.toUpperCase()),
    [orderedEngines]
  )

  const handleMoveProgram = useCallback(
    (engine: string, direction: 'up' | 'down') => {
      const baseIds = (config?.engines ?? []).map((e) => e.id.toUpperCase())
      setProgramOrder((prev) => moveProgramInOrder(baseIds, prev, engine, direction))
    },
    [config]
  )

  const handleResetProgramOrder = useCallback(() => {
    setProgramOrder([])
  }, [])

  const activeEngineIds = useMemo(() => {
    const raw =
      filters.selectedEngines.length > 0
        ? filters.selectedEngines.map((e) => e.toUpperCase())
        : allEngineIds
    return orderByProgramPreference(raw, (id) => id, allEngineIds)
  }, [filters.selectedEngines, allEngineIds])

  const runnableLiveEngines = useMemo(
    () =>
      activeEngineIds.filter((eng) => {
        if (liveMutedByEngine[eng]) return false
        const acc = accounts.find((a) => a.engine === eng)
        return acc?.state === 'ready' || acc?.state === 'busy'
      }),
    [activeEngineIds, liveMutedByEngine, accounts]
  )

  // Live Batch Plan Preview (calculates delta skip + per-engine metro compression + >15 confirm flag)
  useEffect(() => {
    if (
      !allOriginsValid ||
      !allDestsValid ||
      !isValidDate(scanStartDate) ||
      !isValidDate(scanEndDate) ||
      runnableLiveEngines.length === 0
    ) {
      setLivePlan(null)
      return
    }

    const controller = new AbortController()
    previewLiveJob(
      {
        mode: isMultiDayRange ? 'step_dates' : 'exact',
        fromCities,
        toCities,
        startDate: scanStartDate,
        endDate: scanEndDate,
        departDate: scanStartDate,
        forceRefresh,
        cabin: primaryCabin,
        quantity: filters.quantity,
        engines: runnableLiveEngines
      },
      controller.signal
    )
      .then((res) => setLivePlan(res.plan))
      .catch(() => {})

    return () => controller.abort()
  }, [
    allOriginsValid,
    allDestsValid,
    fromCities,
    toCities,
    scanStartDate,
    scanEndDate,
    isMultiDayRange,
    forceRefresh,
    primaryCabin,
    filters.quantity,
    runnableLiveEngines,
    accounts,
    refreshTick
  ])

  const syncCalendarRangeIfNeeded = useCallback(
    (nextStart: string, nextEnd: string) => {
      if (nextStart < filters.startDate || nextEnd > filters.endDate) {
        updateFilters(computeTwelveMonthWindow(nextStart))
      }
    },
    [filters.startDate, filters.endDate, updateFilters]
  )

  const handleSelectScanStartDate = useCallback(
    (nextStart: string) => {
      const next = updateScanRangeStart(scanStartDate, scanEndDate, nextStart)
      setScanStartDate(next.startDate)
      setScanEndDate(next.endDate)
      setRangeClampedNotice(next.clamped)
      setSelectedWindowDay(null)
      syncCalendarRangeIfNeeded(next.startDate, next.endDate)
    },
    [scanStartDate, scanEndDate, syncCalendarRangeIfNeeded]
  )

  const handleSelectScanEndDate = useCallback(
    (nextEnd: string) => {
      const next = updateScanRangeEnd(scanStartDate, nextEnd)
      setScanStartDate(next.startDate)
      setScanEndDate(next.endDate)
      setRangeClampedNotice(next.clamped)
      setSelectedWindowDay(null)
      syncCalendarRangeIfNeeded(next.startDate, next.endDate)
    },
    [scanStartDate, syncCalendarRangeIfNeeded]
  )

  const handleShiftScanRange = useCallback(
    (deltaDays: number) => {
      const next = shiftScanRange(scanStartDate, scanEndDate, deltaDays)
      setScanStartDate(next.startDate)
      setScanEndDate(next.endDate)
      setRangeClampedNotice(false)
      setSelectedWindowDay(null)
      syncCalendarRangeIfNeeded(next.startDate, next.endDate)
    },
    [scanStartDate, scanEndDate, syncCalendarRangeIfNeeded]
  )

  const handleSelectScanSpanPreset = useCallback(
    (days: ScanRangeSpanPreset) => {
      const next = applyScanRangePreset(scanStartDate, days)
      setScanStartDate(next.startDate)
      setScanEndDate(next.endDate)
      setRangeClampedNotice(false)
      setSelectedWindowDay(null)
      syncCalendarRangeIfNeeded(next.startDate, next.endDate)
    },
    [scanStartDate, syncCalendarRangeIfNeeded]
  )

  const handleSelectRibbonDay = useCallback(
    (dayOrNull: string | null) => {
      if (isMultiDayRange) {
        setSelectedWindowDay(dayOrNull)
      } else if (dayOrNull) {
        setScanStartDate(dayOrNull)
        setScanEndDate(dayOrNull)
        setRangeClampedNotice(false)
        setSelectedWindowDay(null)
        syncCalendarRangeIfNeeded(dayOrNull, dayOrNull)
      }
    },
    [isMultiDayRange, syncCalendarRangeIfNeeded]
  )

  const handleSelectPrimaryCabin = useCallback(
    (cabin: Cabin) => {
      setPrimaryCabin(cabin)
      updateFilters({ cabins: [cabin] })
    },
    [updateFilters]
  )

  const handleSwapRoute = useCallback(() => {
    updateFilters({
      fromCities: [...toCities],
      toCities: [...fromCities],
      selectedAirlines: []
    })
  }, [fromCities, toCities, updateFilters])

  const handleToggleViewMode = useCallback(
    (mode: OtaViewMode) => {
      if (mode === 'calendar') {
        const win = computeTwelveMonthWindow(scanStartDate)
        updateFilters(win)
      }
      setViewMode(mode)
    },
    [scanStartDate, updateFilters]
  )

  const handleSelectCachedRoute = useCallback(
    (route: RouteStatRow) => {
      applyCachedRoute(route)
      if (route.minDate && isValidDate(route.minDate)) {
        const endCandidate =
          route.maxDate && isValidDate(route.maxDate) ? route.maxDate : route.minDate
        const clamped = clampScanRange(route.minDate, endCandidate)
        setScanStartDate(clamped.startDate)
        setScanEndDate(clamped.endDate)
        setRangeClampedNotice(clamped.clamped)
        setSelectedWindowDay(null)
      }
      setViewMode('list')
    },
    [applyCachedRoute]
  )

  const handleFetchLiveWindow = useCallback(async () => {
    if (runnableLiveEngines.length === 0) return
    setError(null)
    try {
      const res = await enqueueLiveJob({
        mode: isMultiDayRange ? 'step_dates' : 'exact',
        fromCities,
        toCities,
        startDate: scanStartDate,
        endDate: scanEndDate,
        departDate: scanStartDate,
        forceRefresh,
        cabin: primaryCabin,
        quantity: filters.quantity,
        engines: runnableLiveEngines
      })
      upsertJob(res.job)
    } catch (err) {
      setError((err as Error).message || 'Failed to enqueue live search')
    }
  }, [
    runnableLiveEngines,
    isMultiDayRange,
    fromCities,
    toCities,
    scanStartDate,
    scanEndDate,
    forceRefresh,
    primaryCabin,
    filters.quantity,
    upsertJob
  ])

  const handleStepFetchDates = useCallback(
    async (radius: 1 | 3) => {
      if (runnableLiveEngines.length === 0) return
      setError(null)
      const checkedSet = new Set(
        (ribbon?.days ?? [])
          .filter((d) => d.state === 'available' || d.state === 'checked-empty')
          .map((d) => d.date)
      )
      const dates = buildAdjacentStepDates(scanStartDate, radius, checkedSet)
      try {
        const res = await enqueueLiveJob({
          mode: 'step_dates',
          fromCities,
          toCities,
          departDate: scanStartDate,
          dates,
          forceRefresh,
          cabin: primaryCabin,
          quantity: filters.quantity,
          engines: runnableLiveEngines
        })
        upsertJob(res.job)
      } catch (err) {
        setError((err as Error).message || 'Failed to enqueue date-step live search')
      }
    },
    [
      runnableLiveEngines,
      ribbon,
      scanStartDate,
      fromCities,
      toCities,
      forceRefresh,
      filters.quantity,
      primaryCabin,
      upsertJob
    ]
  )

  const handleFetchExtraNhCabin = useCallback(
    async (cabin: Cabin) => {
      if (!runnableLiveEngines.includes('NH')) return
      setError(null)
      const targetStart = selectedWindowDay ?? scanStartDate
      const targetEnd = selectedWindowDay ?? scanEndDate
      try {
        const res = await enqueueLiveJob({
          mode: 'extra_cabin',
          fromCities,
          toCities,
          startDate: targetStart,
          endDate: targetEnd,
          departDate: targetStart,
          forceRefresh: true,
          cabin,
          quantity: filters.quantity,
          engines: ['NH']
        })
        upsertJob(res.job)
      } catch (err) {
        setError((err as Error).message || 'Failed to enqueue NH cabin search')
      }
    },
    [
      runnableLiveEngines,
      fromCities,
      toCities,
      filters.quantity,
      selectedWindowDay,
      scanStartDate,
      scanEndDate,
      upsertJob
    ]
  )

  const handleContinueJob = useCallback(
    async (jobId: string) => {
      try {
        const res = await continueLiveJob(jobId)
        upsertJob(res.job)
      } catch (err) {
        setError((err as Error).message || 'Failed to continue paused job')
      }
    },
    [upsertJob]
  )

  const handleCancelJob = useCallback(
    async (jobId: string) => {
      try {
        const res = await cancelLiveJob(jobId)
        upsertJob(res.job)
      } catch {
        // ignore
      }
    },
    [upsertJob]
  )

  const handleLoadMoreFlights = useCallback(() => {
    if (flightsLoading || !flightsHasMore) return
    setFlightsLoading(true)
    searchAwardsPage(
      {
        ...oneWayQueryFilters,
        startDate: activeWindowRange.startDate,
        endDate: activeWindowRange.endDate
      },
      { date: activeWindowRange.exactDate, offset: flights.length, limit: FLIGHT_PAGE_SIZE }
    )
      .then((page) => {
        setFlights((prev) => [...prev, ...page.items])
        setFlightsTotal(page.total)
        setFlightsHasMore(page.hasMore)
        setFlightsLoading(false)
      })
      .catch(() => setFlightsLoading(false))
  }, [
    flightsLoading,
    flightsHasMore,
    oneWayQueryFilters,
    activeWindowRange,
    flights.length
  ])

  // Scratchpad actions
  const pinnedKeySet = useMemo(
    () => new Set(scratchpadItems.map((i) => i.pinKey)),
    [scratchpadItems]
  )

  const handleTogglePinOffer = useCallback(
    async (payload: ScratchpadUpsertInput, isCurrentlyPinned: boolean) => {
      try {
        if (isCurrentlyPinned) {
          await removeScratchpadByPinKey(payload.pinKey)
          setScratchpadItems((prev) => prev.filter((i) => i.pinKey !== payload.pinKey))
        } else {
          const res = await upsertScratchpadPin(payload)
          setScratchpadItems((prev) => {
            const without = prev.filter((i) => i.pinKey !== res.item.pinKey)
            return [...without, res.item]
          })
        }
      } catch (err) {
        setError((err as Error).message || 'Failed to update Scratchpad')
      }
    },
    []
  )

  const handleTogglePinRole = useCallback(
    async (item: ScratchpadItemWithSync, nextRole: ScratchpadRole) => {
      try {
        const res = await updateScratchpadRole(item.id, nextRole)
        setScratchpadItems((prev) =>
          prev.map((p) => (p.id === item.id ? res.item : p))
        )
      } catch {
        // ignore
      }
    },
    []
  )

  const handleRemovePinItem = useCallback(async (id: number) => {
    try {
      await removeScratchpadItem(id)
      setScratchpadItems((prev) => prev.filter((p) => p.id !== id))
    } catch {
      // ignore
    }
  }, [])

  const handleClearScratchpad = useCallback(async () => {
    try {
      await clearScratchpadAll()
      setScratchpadItems([])
    } catch {
      // ignore
    }
  }, [])

  const handleRecheckScratchpadItemLive = useCallback(
    async (item: ScratchpadItemWithSync) => {
      const eng = item.engine.toUpperCase()
      if (!runnableLiveEngines.includes(eng)) return
      setRecheckingPinId(item.id)
      try {
        const res = await enqueueLiveJob({
          mode: 'exact',
          fromCities: [item.fromCity],
          toCities: [item.toCity],
          startDate: item.flightDate,
          endDate: item.flightDate,
          departDate: item.flightDate,
          forceRefresh: true,
          cabin: item.cabin,
          quantity: filters.quantity,
          engines: [eng]
        })
        upsertJob(res.job)
      } catch (err) {
        setRecheckingPinId(null)
        setError((err as Error).message || 'Failed to enqueue live re-check')
      }
    },
    [runnableLiveEngines, filters.quantity, upsertJob]
  )

  const sortedFlights = useMemo(
    () => sortAwardsForOta(flights, sortBy, primaryCabin),
    [flights, sortBy, primaryCabin]
  )

  const groupedFlights = useMemo(
    () => groupAwardsByPhysicalFlight(flights, sortBy, primaryCabin, programOrder),
    [flights, sortBy, primaryCabin, programOrder]
  )

  const isMultiDayShowing = isMultiDayRange && selectedWindowDay === null

  const groupedByDaySections = useMemo(() => {
    if (!isMultiDayShowing || multiDayLayout !== 'day_sections') return null
    const map = new Map<string, GroupedFlightGroup[]>()
    for (const g of groupedFlights) {
      const d = g.representative.date
      const list = map.get(d) ?? []
      list.push(g)
      map.set(d, list)
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [isMultiDayShowing, multiDayLayout, groupedFlights])

  const separateByDaySections = useMemo(() => {
    if (!isMultiDayShowing || multiDayLayout !== 'day_sections') return null
    const map = new Map<string, AwardWithSegments[]>()
    for (const aw of sortedFlights) {
      const list = map.get(aw.date) ?? []
      list.push(aw)
      map.set(aw.date, list)
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [isMultiDayShowing, multiDayLayout, sortedFlights])

  const canFetchExtraNhCabin = useMemo<Cabin | null>(() => {
    if (!runnableLiveEngines.includes('NH')) return null
    if (activeJobs.some((j) => j.status === 'running' || j.status === 'queued')) return null
    const targetCabin = filters.cabins.length === 1 ? filters.cabins[0] : null
    if (!targetCabin || targetCabin === primaryCabin) return null
    const hasNhInCabin = flights.some(
      (f) =>
        f.engine.toUpperCase() === 'NH' && f.offers.some((o) => o.cabin === targetCabin)
    )
    return hasNhInCabin ? null : targetCabin
  }, [runnableLiveEngines, activeJobs, filters.cabins, primaryCabin, flights])

  const calendarWindow = useMemo(
    () => buildCalendarWindow(filters.startDate, filters.endDate, calendarData),
    [filters.startDate, filters.endDate, calendarData]
  )

  const matchingDays = useMemo(
    () => Object.keys(calendarData?.days ?? {}).length,
    [calendarData]
  )

  const scratchpadPrimaryCount = useMemo(
    () => scratchpadItems.filter((i) => i.role === 'primary').length,
    [scratchpadItems]
  )

  const isSideDocked = scratchpadOpen && scratchpadDocked

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <TopAccountBar
        accounts={orderedAccounts}
        config={config}
        stats={stats}
        streamConnected={streamConnected}
        liveMutedByEngine={liveMutedByEngine}
        onToggleLiveMute={toggleLiveMute}
        onAccountChange={upsertAccount}
        notificationPermission={notificationPermission}
        onRequestNotifications={requestBrowserNotifications}
        scratchpadPrimaryCount={scratchpadPrimaryCount}
        scratchpadTotalCount={scratchpadItems.length}
        scratchpadOpen={scratchpadOpen}
        onToggleScratchpad={() => setScratchpadOpen((v) => !v)}
        onMoveProgram={handleMoveProgram}
        hasCustomProgramOrder={programOrder.length > 0}
        onResetProgramOrder={handleResetProgramOrder}
        onOpenTransferModal={() => setTransferModalOpen(true)}
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5">
        <div
          className={
            isSideDocked
              ? 'grid grid-cols-1 xl:grid-cols-12 gap-4 items-start'
              : 'space-y-4'
          }
        >
          <main className={isSideDocked ? 'xl:col-span-8 space-y-4 min-w-0' : 'space-y-4'}>
            <AttentionBanner accounts={accounts} onAccountChange={upsertAccount} />

            <OtaSearchBar
              filters={filters}
              scanStartDate={scanStartDate}
              scanEndDate={scanEndDate}
              rangeClampedNotice={rangeClampedNotice}
              forceRefresh={forceRefresh}
              livePlan={livePlan}
              primaryCabin={primaryCabin}
              viewMode={viewMode}
              config={config}
              orderedEngines={orderedEngines}
              stats={stats}
              accounts={orderedAccounts}
              liveMutedByEngine={liveMutedByEngine}
              activeJobs={activeJobs}
              onUpdateFilters={updateFilters}
              onSelectScanStartDate={handleSelectScanStartDate}
              onSelectScanEndDate={handleSelectScanEndDate}
              onShiftScanRange={handleShiftScanRange}
              onSelectScanSpanPreset={handleSelectScanSpanPreset}
              onToggleForceRefresh={setForceRefresh}
              onSelectPrimaryCabin={handleSelectPrimaryCabin}
              onSwapRoute={handleSwapRoute}
              onSelectViewMode={handleToggleViewMode}
              onFetchLiveWindow={handleFetchLiveWindow}
              onContinueJob={handleContinueJob}
              onCancelJob={handleCancelJob}
              onSelectCachedRoute={handleSelectCachedRoute}
            />

            {error && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}

            {viewMode === 'list' ? (
              <>
                <SevenDayRibbon
                  ribbon={ribbon}
                  loading={ribbonLoading}
                  scanStartDate={scanStartDate}
                  scanEndDate={scanEndDate}
                  selectedWindowDay={selectedWindowDay}
                  config={config}
                  canFetchLive={runnableLiveEngines.length > 0}
                  isJobRunning={activeJobs.some(
                    (j) => j.status === 'running' || j.status === 'queued'
                  )}
                  onSelectDay={handleSelectRibbonDay}
                  onStepFetchDates={handleStepFetchDates}
                />

                <FilterSortBar
                  filters={filters}
                  totalCount={flightsTotal}
                  groupedFlightCount={groupedFlights.length}
                  groupingMode={groupingMode}
                  showMultiDayLayoutToggle={isMultiDayShowing}
                  multiDayLayout={multiDayLayout}
                  sortBy={sortBy}
                  operatingAirlines={calendarData?.operatingAirlines ?? []}
                  canFetchExtraNhCabin={canFetchExtraNhCabin}
                  onUpdateFilters={updateFilters}
                  onChangeGroupingMode={setGroupingMode}
                  onChangeMultiDayLayout={setMultiDayLayout}
                  onChangeSort={setSortBy}
                  onFetchExtraNhCabin={handleFetchExtraNhCabin}
                />

                {/* Main OTA Flight List */}
                {flightsLoading && sortedFlights.length === 0 ? (
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-12 flex flex-col items-center justify-center gap-2 text-slate-400">
                    <Loader2 className="w-6 h-6 text-sky-400 animate-spin" />
                    <span className="text-sm">
                      Loading cached flights for {fromCities.join(', ')} → {toCities.join(', ')}...
                    </span>
                  </div>
                ) : sortedFlights.length > 0 ? (
                  <div className="space-y-4">
                    {groupingMode === 'grouped' ? (
                      groupedByDaySections ? (
                        groupedByDaySections.map(([day, dayGroups]) => (
                          <section key={day} className="space-y-2.5">
                            <div className="flex items-center justify-between px-1 text-xs">
                              <h3 className="text-sm font-bold text-slate-100">
                                {formatDaySectionHeader(day)}
                              </h3>
                              <span className="text-slate-400">
                                {dayGroups.length} {dayGroups.length === 1 ? 'flight' : 'flights'}
                              </span>
                            </div>
                            <div className="space-y-3">
                              {dayGroups.map((group) => (
                                <GroupedFlightCard
                                  key={group.groupKey}
                                  group={group}
                                  primaryCabin={primaryCabin}
                                  quantity={filters.quantity}
                                  config={config}
                                  showDateBadge={false}
                                  pinnedKeys={pinnedKeySet}
                                  onTogglePinOffer={handleTogglePinOffer}
                                />
                              ))}
                            </div>
                          </section>
                        ))
                      ) : (
                        <div className="space-y-3">
                          {groupedFlights.map((group) => (
                            <GroupedFlightCard
                              key={group.groupKey}
                              group={group}
                              primaryCabin={primaryCabin}
                              quantity={filters.quantity}
                              config={config}
                              showDateBadge={isMultiDayShowing}
                              pinnedKeys={pinnedKeySet}
                              onTogglePinOffer={handleTogglePinOffer}
                            />
                          ))}
                        </div>
                      )
                    ) : separateByDaySections ? (
                      separateByDaySections.map(([day, dayAwards]) => (
                        <section key={day} className="space-y-2.5">
                          <div className="flex items-center justify-between px-1 text-xs">
                            <h3 className="text-sm font-bold text-slate-100">
                              {formatDaySectionHeader(day)}
                            </h3>
                            <span className="text-slate-400">
                              {dayAwards.length}{' '}
                              {dayAwards.length === 1 ? 'program itinerary' : 'program itineraries'}
                            </span>
                          </div>
                          <div className="space-y-3">
                            {dayAwards.map((award) => (
                              <ProgramFlightCard
                                key={`${award.engine}-${award.id}`}
                                award={award}
                                primaryCabin={primaryCabin}
                                quantity={filters.quantity}
                                config={config}
                                showDateBadge={false}
                                pinnedKeys={pinnedKeySet}
                                onTogglePinOffer={handleTogglePinOffer}
                              />
                            ))}
                          </div>
                        </section>
                      ))
                    ) : (
                      <div className="space-y-3">
                        {sortedFlights.map((award) => (
                          <ProgramFlightCard
                            key={`${award.engine}-${award.id}`}
                            award={award}
                            primaryCabin={primaryCabin}
                            quantity={filters.quantity}
                            config={config}
                            showDateBadge={isMultiDayShowing}
                            pinnedKeys={pinnedKeySet}
                            onTogglePinOffer={handleTogglePinOffer}
                          />
                        ))}
                      </div>
                    )}

                    {flightsHasMore && (
                      <div className="pt-2 text-center">
                        <button
                          type="button"
                          disabled={flightsLoading}
                          onClick={handleLoadMoreFlights}
                          className="rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 transition cursor-pointer"
                        >
                          {flightsLoading ? 'Loading more...' : 'Load More Flights'}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-10 text-center space-y-3">
                    <Inbox className="w-8 h-8 text-slate-600 mx-auto" />
                    <div className="space-y-1">
                      <h2 className="text-sm font-semibold text-slate-200">
                        No cached {fromCities.join(', ')} → {toCities.join(', ')} award flights on{' '}
                        {isMultiDayRange && selectedWindowDay === null
                          ? `${scanStartDate} → ${scanEndDate}`
                          : (selectedWindowDay ?? scanStartDate)}
                      </h2>
                      <p className="text-xs text-slate-400 max-w-lg mx-auto">
                        {runnableLiveEngines.length > 0
                          ? `Click Fetch Live to query ${runnableLiveEngines.join(' & ')} for ${CABIN_LABELS[primaryCabin]}, widen your Target Scan Range, or explore cached dates in the 12-Month Calendar.`
                          : 'Enable an available live program (AS Atmos works anonymously; CX & NH use Sign in Chrome) or switch to the 12-Month Calendar to browse cached dates.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      {runnableLiveEngines.length > 0 && (
                        <button
                          type="button"
                          onClick={handleFetchLiveWindow}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 px-4 py-2 text-xs font-semibold text-slate-950 transition cursor-pointer"
                        >
                          <Zap className="w-3.5 h-3.5" />
                          Fetch Live ({runnableLiveEngines.join('+')})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleViewMode('calendar')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 transition cursor-pointer"
                      >
                        <CalendarDays className="w-3.5 h-3.5" />
                        Browse 12-Month Calendar
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
                <LegendBar
                  config={config}
                  loading={calendarLoading}
                  error={error}
                  awardCount={calendarData?.totalMatchingAwards ?? 0}
                  offerCount={calendarData?.totalMatchingOffers ?? 0}
                  matchingDays={matchingDays}
                />

                <MultiMonthGrid
                  window={calendarWindow}
                  config={config}
                  selectedDate={selectedWindowDay ?? scanStartDate}
                  pinnedOutbound={null}
                  onSelectDate={(clickedDate) => {
                    setScanStartDate(clickedDate)
                    setScanEndDate(clickedDate)
                    setRangeClampedNotice(false)
                    setSelectedWindowDay(null)
                    setViewMode('list')
                  }}
                  onShiftWindow={(nextStartDate) => {
                    updateFilters(computeTwelveMonthWindow(nextStartDate))
                  }}
                />
              </>
            )}
          </main>

          {isSideDocked && (
            <ScratchpadDrawer
              items={scratchpadItems}
              isOpen={scratchpadOpen}
              isDocked={true}
              quantity={filters.quantity}
              config={config}
              runnableLiveEngines={runnableLiveEngines}
              recheckingId={recheckingPinId}
              onClose={() => setScratchpadOpen(false)}
              onToggleDocked={() => setScratchpadDocked(false)}
              onToggleRole={handleTogglePinRole}
              onRemoveItem={handleRemovePinItem}
              onClearAll={handleClearScratchpad}
              onRecheckItemLive={handleRecheckScratchpadItemLive}
            />
          )}
        </div>
      </div>

      {!isSideDocked && (
        <ScratchpadDrawer
          items={scratchpadItems}
          isOpen={scratchpadOpen}
          isDocked={false}
          quantity={filters.quantity}
          config={config}
          runnableLiveEngines={runnableLiveEngines}
          recheckingId={recheckingPinId}
          onClose={() => setScratchpadOpen(false)}
          onToggleDocked={() => setScratchpadDocked(true)}
          onToggleRole={handleTogglePinRole}
          onRemoveItem={handleRemovePinItem}
          onClearAll={handleClearScratchpad}
          onRecheckItemLive={handleRecheckScratchpadItemLive}
        />
      )}
      <ImportExportModal
        isOpen={transferModalOpen}
        onClose={() => setTransferModalOpen(false)}
        config={config}
        stats={stats}
        currentSearch={{
          engines: filters.selectedEngines,
          fromCities,
          toCities,
          startDate: activeWindowRange.startDate,
          endDate: activeWindowRange.endDate,
          cabins: filters.cabins,
          departDate: selectedWindowDay ?? scanStartDate,
          quantity: filters.quantity
        }}
        onImportSuccess={() => setRefreshTick((n) => n + 1)}
      />
    </div>
  )
}

export default App
