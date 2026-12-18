import type { Cabin, FareDefinition, PricingBasis } from '../types.js'
import type { EngineConfig } from './Config.js'
import { CABINS } from './consts.js'
import type { Flight, FlightJson } from './Flight.js'
import { positiveInteger, validCurrency } from './utils.js'

export interface AwardJson {
  engine: string
  partner: boolean
  cabins: Cabin[]
  fare: string
  quantity: number
  requestedPassengers: number
  exact: boolean
  waitlisted: boolean
  mileageCost: number | null
  fees: string | null
  cashAmount: number | null
  cashCurrency: string | null
  pricingBasis: PricingBasis | null
  confirmedPair: boolean
  flight?: FlightJson | null
}

export interface AwardAttributes {
  engine: string
  partner?: boolean
  cabins?: Cabin[]
  fare: string | FareDefinition
  quantity: number
  requestedPassengers?: number
  exact?: boolean
  waitlisted?: boolean
  mileageCost?: number | null
  fees?: string | null
  cashAmount?: number | null
  cashCurrency?: string | null
  pricingBasis?: PricingBasis | null
  confirmedPair?: boolean
}

export function parseCashFees(fees: string | null): {
  amount: number | null
  currency: string | null
} {
  if (!fees) return { amount: null, currency: null }
  const match = /^([\d,]+(?:\.\d{1,2})?)\s+([A-Z]{3})$/.exec(fees.trim())
  if (!match) return { amount: null, currency: null }
  const amount = Number(match[1].replace(/,/g, ''))
  return {
    amount: Number.isFinite(amount) ? amount : null,
    currency: match[2]
  }
}

export class Award {
  readonly engine: string
  readonly partner: boolean
  readonly cabins: readonly Cabin[]
  readonly mixedCabin: boolean
  readonly fare: Readonly<FareDefinition>
  readonly quantity: number
  readonly requestedPassengers: number
  readonly exact: boolean
  readonly waitlisted: boolean
  readonly mileageCost: number | null
  readonly fees: string | null
  readonly cashAmount: number | null
  readonly cashCurrency: string | null
  readonly pricingBasis: PricingBasis | null
  readonly confirmedPair: boolean
  private _flight: Flight | null = null

  constructor(
    attributes: AwardAttributes,
    flight: Flight | null = null,
    config?: EngineConfig
  ) {
    const engine = attributes.engine.trim().toUpperCase()
    if (!/^[A-Z0-9]{2,8}$/.test(engine)) {
      throw new Error(`Invalid award engine: ${attributes.engine}`)
    }

    const fare = Award.resolveFare(attributes.fare, engine, config)
    if (!fare) {
      throw new Error(`Invalid award fare: ${JSON.stringify(attributes.fare)} for engine ${engine}`)
    }

    let arrCabins: Cabin[]
    if (attributes.cabins && attributes.cabins.length > 0) {
      arrCabins = [...attributes.cabins]
    } else if (!flight) {
      throw new Error('Award cabins must be specified when no flight is provided')
    } else {
      arrCabins = flight.segments.map((seg) => seg.cabin ?? fare.cabin)
    }

    for (const cabin of arrCabins) {
      if (!(cabin in CABINS)) {
        throw new Error(`Invalid award cabin "${cabin}"`)
      }
    }
    if (flight && arrCabins.length !== flight.segments.length) {
      throw new Error(
        `Award cabins length (${arrCabins.length}) does not match flight segments (${flight.segments.length})`
      )
    }
    if (!positiveInteger(attributes.quantity)) {
      throw new Error(`Invalid award quantity: ${attributes.quantity}`)
    }
    const requestedPassengers = attributes.requestedPassengers ?? attributes.quantity
    if (!positiveInteger(requestedPassengers)) {
      throw new Error(`Invalid award requestedPassengers: ${requestedPassengers}`)
    }
    if (
      attributes.mileageCost !== undefined &&
      attributes.mileageCost !== null &&
      !positiveInteger(attributes.mileageCost)
    ) {
      throw new Error(`Invalid award mileageCost: ${attributes.mileageCost}`)
    }
    if (attributes.fees !== undefined && attributes.fees !== null && !validCurrency(attributes.fees)) {
      throw new Error(`Invalid award fees: ${attributes.fees}`)
    }

    const normalizedFees = attributes.fees ? attributes.fees.trim() : null
    const parsedFees = parseCashFees(normalizedFees)

    this.engine = engine
    this.partner = attributes.partner ?? (flight ? !flight.airlineMatches(engine) : false)
    this.cabins = Object.freeze(arrCabins)
    this.mixedCabin = !arrCabins.every((c) => c === arrCabins[0])
    this.fare = Object.freeze({ ...fare })
    this.quantity = attributes.quantity
    this.requestedPassengers = requestedPassengers
    this.exact = attributes.exact ?? false
    this.waitlisted = attributes.waitlisted ?? false
    this.mileageCost = attributes.mileageCost ?? null
    this.fees = normalizedFees
    this.cashAmount = attributes.cashAmount !== undefined ? attributes.cashAmount : parsedFees.amount
    this.cashCurrency =
      attributes.cashCurrency !== undefined ? attributes.cashCurrency : parsedFees.currency
    this.pricingBasis = attributes.pricingBasis ?? null
    this.confirmedPair = attributes.confirmedPair ?? false

    if (flight) {
      flight._assignAward(this)
    }
  }

  static resolveFare(
    fareInput: string | FareDefinition,
    engine: string,
    config?: EngineConfig
  ): FareDefinition | null {
    if (!config) {
      if (typeof fareInput === 'object' && fareInput !== null) {
        return fareInput
      }
      return null
    }
    if (config.id !== engine.toUpperCase()) {
      throw new Error(`Config (${config.id}) does not match award engine (${engine})`)
    }
    if (typeof fareInput === 'string') {
      return config.fares.find((f) => f.code === fareInput) ?? null
    }
    return config.fares.find((f) => f.code === fareInput.code) ?? null
  }

  get flight(): Flight | null {
    return this._flight
  }

  _setFlight(flight: Flight | null): void {
    this._flight = flight
  }

  fareToken(): string {
    return `${this.fare.code}${this.waitlisted ? '@' : '+'}`
  }

  toJSON(includeFlight = true): AwardJson {
    return {
      engine: this.engine,
      partner: this.partner,
      cabins: [...this.cabins],
      fare: this.fare.code,
      quantity: this.quantity,
      requestedPassengers: this.requestedPassengers,
      exact: this.exact,
      waitlisted: this.waitlisted,
      mileageCost: this.mileageCost,
      fees: this.fees,
      cashAmount: this.cashAmount,
      cashCurrency: this.cashCurrency,
      pricingBasis: this.pricingBasis,
      confirmedPair: this.confirmedPair,
      ...(includeFlight ? { flight: this._flight ? this._flight.toJSON(false) : null } : {})
    }
  }

  toString(): string {
    return JSON.stringify(this.toJSON())
  }
}
