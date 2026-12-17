import { DateTime } from 'luxon'

import type { Cabin } from '../types.js'
import {
  addDays,
  airportTimezone,
  dateTimeTz,
  daysBetween,
  durationMinutes,
  validAirlineCode,
  validAirportCode,
  validDate,
  validFlightDesignator,
  validTime
} from './utils.js'

export interface SegmentJson {
  flight: string
  airline: string
  aircraft: string | null
  fromCity: string
  toCity: string
  date: string
  departure: string
  arrival: string
  stops: number
  lagDays: number
  bookingCode: string | null
  cabin?: Cabin
}

export interface SegmentAttributes {
  flight: string
  airline?: string
  aircraft?: string | null
  fromCity: string
  toCity: string
  date: string
  departure: string
  arrival: string
  cabin?: Cabin | null
  stops?: number
  lagDays?: number
  bookingCode?: string | null
}

export class Segment {
  readonly flight: string
  readonly airline: string
  readonly aircraft: string | null
  readonly fromCity: string
  readonly toCity: string
  readonly date: string
  readonly departure: string
  readonly arrival: string
  readonly stops: number
  readonly lagDays: number
  readonly bookingCode: string | null
  private _cabin: Cabin | null
  private _nextSegment: Segment | null = null
  private _departureDt?: DateTime
  private _arrivalDt?: DateTime
  private _duration?: number
  private _nextConnection?: number | null
  private _overnight?: boolean

  constructor(attributes: SegmentAttributes) {
    const flight = attributes.flight.trim().toUpperCase()
    const airline = (attributes.airline ?? flight.slice(0, 2)).trim().toUpperCase()
    const fromCity = attributes.fromCity.trim().toUpperCase()
    const toCity = attributes.toCity.trim().toUpperCase()
    const date = attributes.date.trim()
    const departure = attributes.departure.trim()
    const arrival = attributes.arrival.trim()

    if (!validFlightDesignator(flight)) {
      throw new Error(`Invalid segment flight designator: ${attributes.flight}`)
    }
    if (!validAirlineCode(airline)) {
      throw new Error(`Invalid segment airline: ${airline}`)
    }
    if (!validAirportCode(fromCity)) {
      throw new Error(`Invalid segment fromCity: ${attributes.fromCity}`)
    }
    if (!validAirportCode(toCity)) {
      throw new Error(`Invalid segment toCity: ${attributes.toCity}`)
    }
    if (!validDate(date)) {
      throw new Error(`Invalid segment date: ${attributes.date}`)
    }
    if (!validTime(departure)) {
      throw new Error(`Invalid segment departure: ${attributes.departure}`)
    }
    if (!validTime(arrival)) {
      throw new Error(`Invalid segment arrival: ${attributes.arrival}`)
    }

    this.flight = flight
    this.airline = airline
    this.aircraft = attributes.aircraft ?? null
    this.fromCity = fromCity
    this.toCity = toCity
    this.date = date
    this.departure = departure
    this.arrival = arrival
    this.stops = attributes.stops ?? 0
    this.lagDays = attributes.lagDays ?? 0
    this.bookingCode = attributes.bookingCode ?? null
    this._cabin = attributes.cabin ?? null
  }

  get cabin(): Cabin | null {
    return this._cabin
  }

  _setCabin(cabin: Cabin | null): void {
    this._cabin = cabin
  }

  _setNextSegment(next: Segment | null): void {
    this._nextSegment = next
    this._nextConnection = undefined
  }

  cloneWithCabin(cabin: Cabin | null = this._cabin): Segment {
    return new Segment({
      flight: this.flight,
      airline: this.airline,
      aircraft: this.aircraft,
      fromCity: this.fromCity,
      toCity: this.toCity,
      date: this.date,
      departure: this.departure,
      arrival: this.arrival,
      cabin,
      stops: this.stops,
      lagDays: this.lagDays,
      bookingCode: this.bookingCode
    })
  }

  key(): string {
    return `${this.date}:${this.fromCity}${this.toCity}:${this.flight}`
  }

  departureDateTime(): DateTime {
    if (!this._departureDt) {
      const tz = airportTimezone(this.fromCity)
      const dt = dateTimeTz(this.date, this.departure, tz)
      if (!dt.isValid) {
        throw new Error(`Invalid departure date/time: ${this.date} ${this.departure} (${this.fromCity})`)
      }
      this._departureDt = dt
    }
    return this._departureDt
  }

  arrivalDateTime(): DateTime {
    if (!this._arrivalDt) {
      const tz = airportTimezone(this.toCity)
      const arrivalDate = addDays(this.date, this.lagDays)
      const dt = dateTimeTz(arrivalDate, this.arrival, tz)
      if (!dt.isValid) {
        throw new Error(`Invalid arrival date/time: ${arrivalDate} ${this.arrival} (${this.toCity})`)
      }
      this._arrivalDt = dt
    }
    return this._arrivalDt
  }

  get duration(): number {
    if (this._duration === undefined) {
      const dep = this.departureDateTime()
      const arr = this.arrivalDateTime()
      const mins = durationMinutes(dep, arr)
      if (mins < 0) {
        throw new Error(`Invalid segment duration (${mins}m): ${dep.toISO()} -> ${arr.toISO()}`)
      }
      this._duration = mins
    }
    return this._duration
  }

  get nextConnection(): number | null {
    if (this._nextConnection === undefined) {
      if (!this._nextSegment) {
        this._nextConnection = null
      } else {
        const arr = this.arrivalDateTime()
        const nextDep = this._nextSegment.departureDateTime()
        const conn = durationMinutes(arr, nextDep)
        if (conn < 0) {
          throw new Error(`Invalid segment nextConnection (${conn}m): ${arr.toISO()} -> ${nextDep.toISO()}`)
        }
        this._nextConnection = conn
      }
    }
    return this._nextConnection
  }

  get overnight(): boolean {
    if (this._overnight === undefined) {
      const localArrival = this.departureDateTime().plus({ minutes: this.duration })
      const arrivalIso = localArrival.toISODate()!
      this._overnight = localArrival.hour >= 1 && daysBetween(this.date, arrivalIso) > 0
    }
    return this._overnight
  }

  toJSON(): SegmentJson {
    return {
      flight: this.flight,
      airline: this.airline,
      aircraft: this.aircraft,
      fromCity: this.fromCity,
      toCity: this.toCity,
      date: this.date,
      departure: this.departure,
      arrival: this.arrival,
      stops: this.stops,
      lagDays: this.lagDays,
      bookingCode: this.bookingCode,
      ...(this._cabin ? { cabin: this._cabin } : {})
    }
  }

  toString(): string {
    return JSON.stringify(this.toJSON())
  }
}
