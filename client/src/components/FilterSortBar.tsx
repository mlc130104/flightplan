import { ArrowUpDown, CalendarRange, Layers, List, PlusCircle, Sparkles } from 'lucide-react'

import { CABIN_DISPLAY_ORDER, CABIN_LABELS } from '../lib/ota'
import type {
  Cabin,
  FlightListGroupingMode,
  MultiDayListLayout,
  OtaSortOption,
  SearchFilters
} from '../types'

interface FilterSortBarProps {
  filters: SearchFilters
  totalCount: number
  groupedFlightCount: number
  groupingMode: FlightListGroupingMode
  showMultiDayLayoutToggle: boolean
  multiDayLayout: MultiDayListLayout
  sortBy: OtaSortOption
  operatingAirlines: Array<{ code: string; name: string }>
  canFetchExtraNhCabin: Cabin | null
  onUpdateFilters: (patch: Partial<SearchFilters>) => void
  onChangeGroupingMode: (mode: FlightListGroupingMode) => void
  onChangeMultiDayLayout: (layout: MultiDayListLayout) => void
  onChangeSort: (sort: OtaSortOption) => void
  onFetchExtraNhCabin: (cabin: Cabin) => void
}

const ALL_CABINS: Cabin[] = ['economy', 'premium', 'business', 'first']

export function FilterSortBar({
  filters,
  totalCount,
  groupedFlightCount,
  groupingMode,
  showMultiDayLayoutToggle,
  multiDayLayout,
  sortBy,
  operatingAirlines,
  canFetchExtraNhCabin,
  onUpdateFilters,
  onChangeGroupingMode,
  onChangeMultiDayLayout,
  onChangeSort,
  onFetchExtraNhCabin
}: FilterSortBarProps) {
  const isAllCabins = filters.cabins.length === ALL_CABINS.length
  const singleFilteredCabin = filters.cabins.length === 1 ? filters.cabins[0] : null

  const selectCabinFilter = (cabin: Cabin | 'all') => {
    if (cabin === 'all') {
      onUpdateFilters({ cabins: [...ALL_CABINS] })
      return
    }
    onUpdateFilters({ cabins: [cabin] })
  }

  const toggleAirline = (code: string) => {
    const upper = code.toUpperCase()
    const set = new Set(filters.selectedAirlines.map((a) => a.toUpperCase()))
    if (set.has(upper)) set.delete(upper)
    else set.add(upper)
    onUpdateFilters({ selectedAirlines: [...set] })
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Cabin Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => selectCabinFilter('all')}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium border transition cursor-pointer ${
              isAllCabins
                ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
            }`}
          >
            All Cabins
          </button>
          {CABIN_DISPLAY_ORDER.map((c) => {
            const active = singleFilteredCabin === c
            return (
              <button
                key={c}
                type="button"
                onClick={() => selectCabinFilter(c)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium border transition cursor-pointer ${
                  active
                    ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                    : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                }`}
              >
                {CABIN_LABELS[c]}
              </button>
            )
          })}

          {canFetchExtraNhCabin && (
            <button
              type="button"
              onClick={() => onFetchExtraNhCabin(canFetchExtraNhCabin)}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 py-1 text-xs font-medium text-emerald-200 transition cursor-pointer"
              title="ANA queries one cabin per search. Click to run 1 live NH query for this cabin."
            >
              <PlusCircle className="w-3.5 h-3.5" />
              Fetch NH {CABIN_LABELS[canFetchExtraNhCabin]} Live
            </button>
          )}
        </div>

        {/* Result Count, Grouping Toggle & Sort Select */}
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-slate-400">
            {groupingMode === 'grouped' ? (
              <>
                Showing <strong className="text-slate-200">{groupedFlightCount}</strong>{' '}
                {groupedFlightCount === 1 ? 'flight' : 'flights'}
                {totalCount > groupedFlightCount && (
                  <span className="text-slate-500"> ({totalCount} program rows)</span>
                )}
              </>
            ) : (
              <>
                Showing <strong className="text-slate-200">{totalCount}</strong>{' '}
                {totalCount === 1 ? 'program itinerary' : 'program itineraries'}
              </>
            )}
          </span>

          {showMultiDayLayoutToggle && (
            <div
              className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs"
              role="group"
              aria-label="Multi-day list organization"
            >
              <button
                type="button"
                onClick={() => onChangeMultiDayLayout('day_sections')}
                aria-pressed={multiDayLayout === 'day_sections'}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition cursor-pointer ${
                  multiDayLayout === 'day_sections'
                    ? 'bg-sky-500/20 text-sky-200 border border-sky-500/50'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
                title="Group multi-day flights under chronological Day headers"
              >
                <CalendarRange className="w-3 h-3" />
                By Day
              </button>
              <button
                type="button"
                onClick={() => onChangeMultiDayLayout('flat_best')}
                aria-pressed={multiDayLayout === 'flat_best'}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition cursor-pointer ${
                  multiDayLayout === 'flat_best'
                    ? 'bg-sky-500/20 text-sky-200 border border-sky-500/50'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
                title="Rank best flights across the entire date window together"
              >
                <Sparkles className="w-3 h-3" />
                Best Across Window
              </button>
            </div>
          )}

          <div
            className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs"
            role="group"
            aria-label="Flight card grouping"
          >
            <button
              type="button"
              onClick={() => onChangeGroupingMode('grouped')}
              aria-pressed={groupingMode === 'grouped'}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition cursor-pointer ${
                groupingMode === 'grouped'
                  ? 'bg-sky-500/20 text-sky-200 border border-sky-500/50'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
              title="Merge identical physical flights across programs onto a single comparison card"
            >
              <Layers className="w-3 h-3" />
              Group by Flight
            </button>
            <button
              type="button"
              onClick={() => onChangeGroupingMode('separate')}
              aria-pressed={groupingMode === 'separate'}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition cursor-pointer ${
                groupingMode === 'separate'
                  ? 'bg-sky-500/20 text-sky-200 border border-sky-500/50'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
              title="Show one separate card per loyalty program"
            >
              <List className="w-3 h-3" />
              By Program
            </button>
          </div>

          <div className="inline-flex items-center gap-1.5">
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
            <label htmlFor="ota-sort" className="sr-only">
              Sort flights
            </label>
            <select
              id="ota-sort"
              value={sortBy}
              onChange={(e) => onChangeSort(e.target.value as OtaSortOption)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-medium text-slate-200 focus:border-sky-500 focus:outline-none"
            >
              <option value="recommended">Recommended (Nonstop + Lowest Miles)</option>
              <option value="lowest_miles">Lowest Miles</option>
              <option value="shortest_duration">Shortest Duration</option>
              <option value="earliest_departure">Earliest Departure</option>
              <option value="latest_departure">Latest Departure</option>
            </select>
          </div>
        </div>
      </div>

      {/* Quick Filter Toggles & Operating Carrier Chips */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/70 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onUpdateFilters({ maxStops: filters.maxStops === 0 ? -1 : 0 })}
            className={`rounded-md border px-2 py-0.5 transition cursor-pointer ${
              filters.maxStops === 0
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
            }`}
          >
            Nonstop Only
          </button>

          <button
            type="button"
            onClick={() => onUpdateFilters({ showWaitlisted: !filters.showWaitlisted })}
            className={`rounded-md border px-2 py-0.5 transition cursor-pointer ${
              !filters.showWaitlisted
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
            }`}
          >
            Confirmed Seats Only
          </button>

          <button
            type="button"
            onClick={() => onUpdateFilters({ showPartner: !filters.showPartner })}
            className={`rounded-md border px-2 py-0.5 transition cursor-pointer ${
              !filters.showPartner
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
            }`}
          >
            Own Metal Only
          </button>

          <button
            type="button"
            onClick={() => onUpdateFilters({ showMixedCabin: !filters.showMixedCabin })}
            className={`rounded-md border px-2 py-0.5 transition cursor-pointer ${
              !filters.showMixedCabin
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
            }`}
          >
            Exclude Mixed Cabin
          </button>
        </div>

        {operatingAirlines.length > 1 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[11px] text-slate-500 mr-1">Carrier:</span>
            {operatingAirlines.map((air) => {
              const selected = filters.selectedAirlines
                .map((a) => a.toUpperCase())
                .includes(air.code.toUpperCase())
              return (
                <button
                  key={air.code}
                  type="button"
                  onClick={() => toggleAirline(air.code)}
                  title={air.name}
                  className={`rounded px-2 py-0.5 text-[11px] border transition cursor-pointer ${
                    selected
                      ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {air.code}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
