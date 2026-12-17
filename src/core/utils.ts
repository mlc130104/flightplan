import path from 'node:path'
import { DateTime } from 'luxon'

import { getAirportTimezone } from '../data/store.js'

const RE_AIRLINE = /^[A-Z0-9]{2}$/
const RE_FLIGHT_NO = /^[A-Z0-9]{2}\d{1,4}$/
const RE_AIRPORT = /^[A-Z0-9]{3}$/
const RE_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const RE_CURRENCY = /^((?=.*?\d)(([1-9]\d{0,2}(,\d{3})*)|\d+)?(\.\d{1,2})?)\s+([A-Z]{3})$/

export function airportTimezone(iataCode: string): string {
  return getAirportTimezone(iataCode)
}

export function validAirlineCode(str: unknown): str is string {
  return typeof str === 'string' && RE_AIRLINE.test(str)
}

export function validAirportCode(str: unknown): str is string {
  return typeof str === 'string' && RE_AIRPORT.test(str)
}

export function validFlightDesignator(str: unknown): str is string {
  return typeof str === 'string' && RE_FLIGHT_NO.test(str)
}

export function validDate(str: unknown): str is string {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return false
  }
  return DateTime.fromISO(str, { zone: 'utc' }).isValid
}

export function validTime(str: unknown): str is string {
  return typeof str === 'string' && RE_TIME.test(str)
}

export function validCurrency(str: unknown): str is string {
  return typeof str === 'string' && RE_CURRENCY.test(str.trim())
}

export function positiveInteger(val: unknown): val is number {
  return typeof val === 'number' && Number.isInteger(val) && val > 0
}

export function dateTimeTz(date: string, time: string, zone: string): DateTime {
  return DateTime.fromFormat(`${date} ${time}`, 'yyyy-MM-dd HH:mm', { zone })
}

export function addDays(isoDate: string, days: number): string {
  const dt = DateTime.fromISO(isoDate, { zone: 'utc' })
  if (!dt.isValid) {
    throw new Error(`Invalid ISO date: ${isoDate}`)
  }
  const shifted = dt.plus({ days })
  return shifted.toISODate()!
}

export function daysBetween(startIso: string, endIso: string): number {
  const start = DateTime.fromISO(startIso, { zone: 'utc' }).startOf('day')
  const end = DateTime.fromISO(endIso, { zone: 'utc' }).startOf('day')
  if (!start.isValid || !end.isValid) {
    throw new Error(`Invalid dates for daysBetween: ${startIso}, ${endIso}`)
  }
  return Math.round(end.diff(start, 'days').days)
}

export function durationMinutes(start: DateTime, end: DateTime): number {
  return Math.round(end.diff(start, 'minutes').minutes)
}

/**
 * Given an ISO date (or MM-DD) whose year may be ambiguous relative to `referenceIso`,
 * returns the DateTime in UTC whose year places it closest to `referenceIso`.
 */
export function closestYear(unknownIso: string, referenceIso: string): DateTime {
  const unknown = DateTime.fromISO(unknownIso, { zone: 'utc' })
  const ref = DateTime.fromISO(referenceIso, { zone: 'utc' })
  if (!unknown.isValid || !ref.isValid) {
    throw new Error(`Invalid dates for closestYear: ${unknownIso}, ${referenceIso}`)
  }
  const candidates = [ref.year - 1, ref.year, ref.year + 1].map((y) => unknown.set({ year: y }))
  let best = candidates[0]
  let bestDiff = Math.abs(ref.diff(best, 'days').days)
  for (let i = 1; i < candidates.length; i++) {
    const diff = Math.abs(ref.diff(candidates[i], 'days').days)
    if (diff < bestDiff) {
      best = candidates[i]
      bestDiff = diff
    }
  }
  return best
}

/**
 * Parses `SS`, `MM:SS`, `HH:MM:SS`, or `D:HH:MM:SS` strings (with optional `.ms`) into milliseconds.
 */
export function parseDurationMs(text: string): number {
  const parts = text.trim().split(':')
  if (parts.length === 0 || parts.length > 4) {
    return NaN
  }
  const multipliers = [24, 60, 60, 1000]
  const secPart = parts.pop()!
  if (secPart.includes('.')) {
    multipliers.push(1)
    const sub = secPart.split('.')
    if (sub.length !== 2) return NaN
    parts.push(...sub)
  } else {
    parts.push(secPart)
  }

  let total = 0
  let base = 1
  while (parts.length > 0) {
    const mult = multipliers.pop()
    if (!mult) return NaN
    base *= mult
    const num = Number(parts.pop())
    if (!Number.isInteger(num) || num < 0) return NaN
    if (multipliers.length > 0 && num >= multipliers[multipliers.length - 1]) {
      return NaN
    }
    total += num * base
  }
  return total
}

export function durationRangeMs(range: string | [string, string]): number {
  const arr = Array.isArray(range) ? range : [range]
  const parsed = arr.map((s) => parseDurationMs(s))
  if (parsed.some((n) => Number.isNaN(n))) {
    throw new Error(`Unparsable duration range: ${JSON.stringify(range)}`)
  }
  return parsed.length > 1 ? randomInt(parsed[0], parsed[1]) : parsed[0]
}

export function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

export function appendPath(strPath: string, suffix: string): string {
  if (!strPath) return strPath
  const { dir, base } = path.parse(strPath)
  const dot = base.indexOf('.')
  const pos = dot < 0 ? base.length : dot
  return path.join(dir, base.slice(0, pos) + suffix + base.slice(pos))
}
