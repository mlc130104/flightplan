import { ArrowLeftRight, Plane, Users } from 'lucide-react'

import type {
  AppConfig,
  Cabin,
  DbStats,
  Direction,
  RouteStatRow,
  SearchFilters
} from '../types'

interface SearchBarProps {
  filters: SearchFilters
  config: AppConfig | null
  stats: DbStats | null
  operatingAirlines: Array<{ code: string; name: string }>
  onUpdate: (patch: Partial<SearchFilters>) => void
  onSelectCachedRoute: (route: RouteStatRow) => void
}

const CABIN_LABELS: Record<Cabin, string> = {
  first: 'First',
  business: 'Business',
  premium: 'Prem. Econ',
  economy: 'Economy'
}

export function SearchBar({
  filters,
  config,
  stats,
  operatingAirlines,
  onUpdate,
  onSelectCachedRoute
}: SearchBarProps) {
  const toggleCabin = (cabin: Cabin) => {
    const exists = filters.cabins.includes(cabin)
    const next = exists
      ? filters.cabins.filter((c) => c !== cabin)
      : [...filters.cabins, cabin]
    if (next.length > 0) {
      onUpdate({ cabins: next })
    }
  }

  const toggleEngine = (engineId: string) => {
    const allIds = config?.engines.map((e) => e.id) ?? []
    const current = filters.selectedEngines.length === 0 ? allIds : filters.selectedEngines
    const exists = current.includes(engineId)
    const next = exists
      ? current.filter((id) => id !== engineId)
      : [...current, engineId]
    if (next.length === 0) return
    onUpdate({
      selectedEngines: next.length === allIds.length ? [] : next
    })
  }

  const toggleAirline = (code: string) => {
    const allCodes = operatingAirlines.map((a) => a.code)
    const current = filters.selectedAirlines.length === 0 ? allCodes : filters.selectedAirlines
    const exists = current.includes(code)
    const next = exists
      ? current.filter((c) => c !== code)
      : [...current, code]
    if (next.length === 0) return
    onUpdate({
      selectedAirlines: next.length === allCodes.length ? [] : next
    })
  }

  const swapCities = () => {
    onUpdate({
      fromCity: filters.toCity,
      toCity: filters.fromCity
    })
  }

  const engineIds = config?.engines.map((e) => e.id) ?? []
  const activeEngines =
    filters.selectedEngines.length === 0 ? engineIds : filters.selectedEngines

  const activeAirlines =
    filters.selectedAirlines.length === 0
      ? operatingAirlines.map((a) => a.code)
      : filters.selectedAirlines

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-4">
      {/* Row 1: Route, Dates, Trip Type, Quantity */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-4 flex items-end gap-1.5">
          <div className="flex-1">
            <label className="block text-xs font-medium text-slate-400 mb-1">From</label>
            <input
              type="text"
              maxLength={3}
              value={filters.fromCity}
              onChange={(e) => onUpdate({ fromCity: e.target.value.toUpperCase() })}
              placeholder="HKG"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-mono uppercase tracking-wider text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={swapCities}
            title="Swap origin and destination"
            className="mb-0.5 rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeftRight className="w-4 h-4" />
          </button>
          <div className="flex-1">
            <label className="block text-xs font-medium text-slate-400 mb-1">To</label>
            <input
              type="text"
              maxLength={3}
              value={filters.toCity}
              onChange={(e) => onUpdate({ toCity: e.target.value.toUpperCase() })}
              placeholder="HND"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-mono uppercase tracking-wider text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="md:col-span-4 grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Start Date</label>
            <input
              type="date"
              value={filters.startDate}
              onChange={(e) => onUpdate({ startDate: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">End Date</label>
            <input
              type="date"
              value={filters.endDate}
              onChange={(e) => onUpdate({ endDate: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-medium text-slate-400 mb-1">Direction</label>
          <div className="grid grid-cols-2 rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
            {(['oneway', 'roundtrip'] as Direction[]).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => onUpdate({ direction: dir })}
                className={`py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                  filters.direction === dir
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {dir === 'oneway' ? 'One-Way' : 'Roundtrip'}
              </button>
            ))}
          </div>
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-medium text-slate-400 mb-1">Seats</label>
          <div className="relative">
            <Users className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
            <select
              value={filters.quantity}
              onChange={(e) => onUpdate({ quantity: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 pl-8 pr-2.5 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? 'Passenger' : 'Passengers'}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Row 2: Cabins, Engines, Stops, Toggles */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 pt-2 border-t border-slate-800/80 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-slate-400 font-medium mr-1">Cabins:</span>
          {(['first', 'business', 'premium', 'economy'] as Cabin[]).map((cabin) => {
            const active = filters.cabins.includes(cabin)
            return (
              <button
                key={cabin}
                type="button"
                onClick={() => toggleCabin(cabin)}
                className={`px-2.5 py-1 rounded-md border font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-sky-500/70 bg-sky-500/15 text-sky-200'
                    : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                }`}
              >
                {CABIN_LABELS[cabin]}
              </button>
            )
          })}
        </div>

        {config && config.engines.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-400 font-medium mr-1">Programs:</span>
            {config.engines.map((engine) => {
              const active = activeEngines.includes(engine.id)
              return (
                <button
                  key={engine.id}
                  type="button"
                  onClick={() => toggleEngine(engine.id)}
                  className={`px-2.5 py-1 rounded-md border font-medium transition-colors cursor-pointer ${
                    active
                      ? engine.id === 'NH'
                        ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-200'
                        : 'border-blue-500/70 bg-blue-500/15 text-blue-200'
                      : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {engine.id} · {engine.name}
                </button>
              )
            })}
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <span className="text-slate-400 font-medium">Stops:</span>
          <select
            value={filters.maxStops}
            onChange={(e) => onUpdate({ maxStops: Number(e.target.value) })}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
          >
            <option value={-1}>Any stops</option>
            <option value={0}>Nonstop only</option>
            <option value={1}>Max 1 stop</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-slate-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={filters.showPartner}
              onChange={(e) => onUpdate({ showPartner: e.target.checked })}
              className="accent-sky-500 rounded"
            />
            Partners
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={filters.showWaitlisted}
              onChange={(e) => onUpdate({ showWaitlisted: e.target.checked })}
              className="accent-amber-500 rounded"
            />
            Waitlisted
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={filters.showNonSaver}
              onChange={(e) => onUpdate({ showNonSaver: e.target.checked })}
              className="accent-sky-500 rounded"
            />
            Non-Saver
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={filters.showMixedCabin}
              onChange={(e) => onUpdate({ showMixedCabin: e.target.checked })}
              className="accent-sky-500 rounded"
            />
            Mixed Cabin
          </label>
        </div>
      </div>

      {/* Row 3: Operating Airlines + Cached Quick Routes */}
      {(operatingAirlines.length > 1 || (stats && stats.routes.length > 0)) && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80 text-xs">
          {operatingAirlines.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-400 font-medium mr-1">Carriers:</span>
              {operatingAirlines.map((airline) => {
                const active = activeAirlines.includes(airline.code)
                return (
                  <button
                    key={airline.code}
                    type="button"
                    onClick={() => toggleAirline(airline.code)}
                    className={`px-2 py-0.5 rounded border transition-colors cursor-pointer ${
                      active
                        ? 'border-slate-500 bg-slate-800 text-slate-100'
                        : 'border-slate-800 bg-slate-950 text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    {airline.code} · {airline.name}
                  </button>
                )
              })}
            </div>
          )}

          {stats && stats.routes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-400 font-medium inline-flex items-center gap-1 mr-1">
                <Plane className="w-3 h-3" /> Cached:
              </span>
              {stats.routes.map((route) => (
                <button
                  key={`${route.engine}-${route.fromCity}-${route.toCity}`}
                  type="button"
                  onClick={() => onSelectCachedRoute(route)}
                  className="px-2 py-0.5 rounded border border-slate-700/80 bg-slate-950 text-slate-300 hover:border-sky-500/70 hover:text-white transition-colors cursor-pointer font-mono"
                >
                  {route.engine} {route.fromCity}→{route.toCity} ({route.awardCount})
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
