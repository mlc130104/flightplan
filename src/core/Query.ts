import { DateTime } from 'luxon'

import type { Cabin } from '../types.js'
import { CABINS } from './consts.js'
import { closestYear, positiveInteger, validAirportCode, validDate } from './utils.js'

export interface AssetSaveOptions {
  path?: string
  gzip?: boolean
  enabled?: boolean
}

export interface QueryParams {
  partners?: boolean
  cabin?: Cabin | null
  quantity?: number
  fromCity: string
  toCity: string
  departDate: string
  returnDate?: string | null
  json?: AssetSaveOptions
  html?: AssetSaveOptions
  screenshot?: AssetSaveOptions
}

const MODIFIABLE_FIELDS = [
  'partners',
  'cabin',
  'quantity',
  'fromCity',
  'toCity',
  'departDate',
  'returnDate',
  'oneWay'
] as const

export class Query {
  readonly partners: boolean
  readonly cabin: Cabin | null
  readonly quantity: number
  readonly fromCity: string
  readonly toCity: string
  readonly departDate: string
  readonly returnDate: string | null
  readonly oneWay: boolean
  readonly json: Readonly<AssetSaveOptions>
  readonly html: Readonly<AssetSaveOptions>
  readonly screenshot: Readonly<AssetSaveOptions & { enabled: boolean }>

  constructor(params: QueryParams) {
    const fromCity = params.fromCity.trim().toUpperCase()
    const toCity = params.toCity.trim().toUpperCase()
    const departDate = params.departDate.trim()
    const returnDate = params.returnDate ? params.returnDate.trim() : null
    const quantity = params.quantity ?? 1
    const cabin = params.cabin ?? null

    if (cabin !== null && !(cabin in CABINS)) {
      throw new Error(`Invalid query cabin: ${cabin}`)
    }
    if (!positiveInteger(quantity)) {
      throw new Error(`Invalid query quantity: ${quantity}`)
    }
    if (!validAirportCode(fromCity)) {
      throw new Error(`Invalid query fromCity: ${params.fromCity}`)
    }
    if (!validAirportCode(toCity)) {
      throw new Error(`Invalid query toCity: ${params.toCity}`)
    }
    if (!validDate(departDate)) {
      throw new Error(`Invalid query departDate: ${params.departDate}`)
    }
    if (returnDate !== null && !validDate(returnDate)) {
      throw new Error(`Invalid query returnDate: ${params.returnDate}`)
    }
    if (returnDate !== null && returnDate < departDate) {
      throw new Error(`Invalid query date range: ${departDate} => ${returnDate}`)
    }

    this.partners = Boolean(params.partners)
    this.cabin = cabin
    this.quantity = quantity
    this.fromCity = fromCity
    this.toCity = toCity
    this.departDate = departDate
    this.returnDate = returnDate
    this.oneWay = returnDate === null
    this.json = Object.freeze({ ...(params.json ?? {}) })
    this.html = Object.freeze({ ...(params.html ?? {}) })
    this.screenshot = Object.freeze({
      enabled: Boolean(params.screenshot?.path),
      ...(params.screenshot ?? {})
    })
  }

  departDateTime(): DateTime {
    return DateTime.fromISO(this.departDate, { zone: 'utc' })
  }

  returnDateTime(): DateTime | null {
    return this.returnDate ? DateTime.fromISO(this.returnDate, { zone: 'utc' }) : null
  }

  closestDeparture(dateIso: string): DateTime {
    return closestYear(dateIso, this.departDate)
  }

  closestReturn(dateIso: string): DateTime {
    if (!this.returnDate) {
      throw new Error('Cannot compute closestReturn on a one-way query')
    }
    return closestYear(dateIso, this.returnDate)
  }

  diff(other: Query | null | undefined): Partial<Record<(typeof MODIFIABLE_FIELDS)[number], unknown>> | null {
    if (!other) return null
    const changes: Partial<Record<(typeof MODIFIABLE_FIELDS)[number], unknown>> = {}
    for (const key of MODIFIABLE_FIELDS) {
      if (this[key] !== other[key]) {
        changes[key] = this[key]
      }
    }
    return Object.keys(changes).length > 0 ? changes : null
  }

  toJSON() {
    return {
      partners: this.partners,
      cabin: this.cabin,
      quantity: this.quantity,
      fromCity: this.fromCity,
      toCity: this.toCity,
      departDate: this.departDate,
      returnDate: this.returnDate
    }
  }

  toString(): string {
    return JSON.stringify(this.toJSON())
  }
}
