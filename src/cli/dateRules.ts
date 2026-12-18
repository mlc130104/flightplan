import { DateTime } from 'luxon'

import type { EngineConfig } from '../core/Config.js'
import { CABINS } from '../core/consts.js'
import { addDays, airportTimezone, validAirportCode, validDate } from '../core/utils.js'
import type { Cabin } from '../types.js'

export interface SearchDatePlanInput {
  fromCity: string
  toCity: string
  startDate: string
  endDate?: string
  cabin?: Cabin
  quantity?: number
  oneway: boolean
  returnDate?: string
  tripDays?: number
  /**
   * Legacy `bin/cli-search.js` ran reverse-direction searches at the end of a range.
   * Default is `false` so roundtrips stay strictly bounded to explicit user rules;
   * callers can opt in explicitly via `includeReverseBoundary: true`.
   */
  includeReverseBoundary?: boolean
  config: EngineConfig
  /** Override current local date (YYYY-MM-DD) for deterministic tests. */
  todayIso?: string
}

export interface PlannedSearchPair {
  departDate: string
  returnDate: string | null
  reverse?: boolean
}

export function planSearchDates(input: SearchDatePlanInput): PlannedSearchPair[] {
  const fromCity = input.fromCity.trim().toUpperCase()
  const toCity = input.toCity.trim().toUpperCase()
  const startDate = input.startDate.trim()
  const endDate = (input.endDate ?? input.startDate).trim()
  const cabin = input.cabin ?? CABINS.business
  const quantity = input.quantity ?? 1

  if (!validAirportCode(fromCity) || !validAirportCode(toCity)) {
    throw new Error(`Invalid airport code(s): ${fromCity} -> ${toCity}`)
  }
  if (!validDate(startDate) || !validDate(endDate) || endDate < startDate) {
    throw new Error(`Invalid date range: ${startDate}..${endDate}`)
  }
  if (!(cabin in CABINS)) {
    throw new Error(`Invalid cabin: ${cabin}`)
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9) {
    throw new Error(`Invalid seat quantity: ${quantity}`)
  }

  if (input.oneway) {
    if (!input.config.oneWaySupported) {
      throw new Error(`Engine ${input.config.id} does not support one-way searches`)
    }
    if (input.returnDate !== undefined || input.tripDays !== undefined) {
      throw new Error('Conflicting options: --oneway cannot be combined with --return-date or --trip-days')
    }
  } else {
    const hasReturnDate = input.returnDate !== undefined
    const hasTripDays = input.tripDays !== undefined
    if (hasReturnDate === hasTripDays) {
      throw new Error(
        'Roundtrip search requires exactly one return rule: specify either --return-date or --trip-days (or pass --oneway).'
      )
    }
    if (hasReturnDate) {
      const ret = input.returnDate!.trim()
      if (!validDate(ret)) {
        throw new Error(`Invalid returnDate: ${input.returnDate}`)
      }
      if (ret < endDate) {
        throw new Error(
          `Return date (${ret}) must be on or after all departure dates (${startDate}..${endDate})`
        )
      }
      const minTrip = input.config.tripMinDays ?? 0
      if (minTrip > 0 && addDays(endDate, minTrip) > ret) {
        throw new Error(
          `Return date (${ret}) violates minimum trip length (${minTrip} days) for ${input.config.id}`
        )
      }
    }
    if (hasTripDays) {
      const days = input.tripDays!
      if (!Number.isInteger(days) || days < 0) {
        throw new Error(`Invalid --trip-days: ${days}`)
      }
      if (days < input.config.tripMinDays) {
        throw new Error(
          `--trip-days (${days}) is below minimum (${input.config.tripMinDays}) for ${input.config.id}`
        )
      }
    }
  }

  const zone = airportTimezone(fromCity)
  const todayLocal =
    input.todayIso ?? DateTime.now().setZone(zone).toISODate()!
  const minAllowedDate = addDays(todayLocal, input.config.validation.minDays)
  const maxAllowedDate = addDays(todayLocal, input.config.validation.maxDays)

  const pairs: PlannedSearchPair[] = []
  let curr = startDate
  while (curr <= endDate) {
    if (curr < minAllowedDate || curr > maxAllowedDate) {
      throw new Error(
        `Departure date ${curr} is outside ${input.config.id} booking window (${minAllowedDate}..${maxAllowedDate})`
      )
    }

    if (input.oneway) {
      pairs.push({ departDate: curr, returnDate: null })
    } else {
      const returnDate =
        input.returnDate !== undefined
          ? input.returnDate.trim()
          : addDays(curr, input.tripDays!)

      if (returnDate < curr) {
        throw new Error(`Computed return date (${returnDate}) precedes departure date (${curr})`)
      }
      if (returnDate < minAllowedDate || returnDate > maxAllowedDate) {
        throw new Error(
          `Return date ${returnDate} (for departure ${curr}) exceeds ${input.config.id} booking window (${minAllowedDate}..${maxAllowedDate})`
        )
      }
      pairs.push({ departDate: curr, returnDate })
    }

    curr = addDays(curr, 1)
  }

  if (input.includeReverseBoundary && !input.oneway && pairs.length > 0) {
    const firstReturn = pairs[0].returnDate!
    const lastReturn = pairs[pairs.length - 1].returnDate!
    if (firstReturn !== lastReturn) {
      pairs.push({ departDate: firstReturn, returnDate: lastReturn, reverse: true })
    }
  }

  return pairs
}
