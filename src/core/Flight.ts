import type { Cabin } from '../types.js'
import type { Award, AwardJson } from './Award.js'
import { CABIN_ORDER } from './consts.js'
import { Segment, type SegmentJson } from './Segment.js'
import { daysBetween, durationMinutes } from './utils.js'

export interface FlightJson {
  awards?: AwardJson[]
  segments: SegmentJson[]
}

const COMPARE_PROPS = [
  'airline',
  'flight',
  'aircraft',
  'fromCity',
  'toCity',
  'date',
  'departure',
  'arrival',
  'stops',
  'lagDays'
] as const

export class Flight {
  readonly segments: readonly Segment[]
  private _awards: Award[] = []
  private _key?: string

  constructor(segments: Segment[], awards: Award[] = []) {
    if (!Array.isArray(segments) || segments.length === 0) {
      throw new Error('Flight must have at least one segment')
    }

    const cloned = segments.map((seg) => seg.cloneWithCabin(seg.cabin))
    for (let i = 0; i < cloned.length; i++) {
      cloned[i]._setNextSegment(i + 1 < cloned.length ? cloned[i + 1] : null)
    }
    this.segments = Object.freeze(cloned)

    for (const award of new Set(awards)) {
      this._assignAward(award)
    }
  }

  get awards(): readonly Award[] {
    return this._awards
  }

  get fromCity(): string {
    return this.segments[0].fromCity
  }

  get toCity(): string {
    return this.segments[this.segments.length - 1].toCity
  }

  get date(): string {
    return this.segments[0].date
  }

  get departure(): string {
    return this.segments[0].departure
  }

  get arrival(): string {
    return this.segments[this.segments.length - 1].arrival
  }

  get duration(): number {
    return durationMinutes(
      this.segments[0].departureDateTime(),
      this.segments[this.segments.length - 1].arrivalDateTime()
    )
  }

  get stops(): number {
    return this.segments.reduce((sum, seg) => sum + seg.stops, this.segments.length - 1)
  }

  get lagDays(): number {
    const first = this.segments[0]
    const last = this.segments[this.segments.length - 1]
    return daysBetween(first.date, last.date) + last.lagDays
  }

  get minLayover(): number | null {
    const times = this.layoverTimes()
    return times.length > 0 ? Math.min(...times) : null
  }

  get maxLayover(): number | null {
    const times = this.layoverTimes()
    return times.length > 0 ? Math.max(...times) : null
  }

  get overnight(): boolean {
    return this.segments.some((s) => s.overnight)
  }

  private layoverTimes(): number[] {
    return this.segments
      .map((s) => s.nextConnection)
      .filter((v): v is number => v !== null)
  }

  airlineMatches(airline: string): boolean {
    const target = airline.trim().toUpperCase()
    return this.segments.every((s) => s.airline === target)
  }

  highestCabin(): Cabin | null {
    const cabins = this.segments.map((s) => s.cabin)
    if (cabins.some((c) => c === null)) return null
    const bestIndex = Math.min(...cabins.map((c) => CABIN_ORDER.indexOf(c!)))
    return CABIN_ORDER[bestIndex] ?? null
  }

  key(): string {
    if (!this._key) {
      const baseDate = this.segments[0].date
      const parts = [this.segments[0].key()]
      for (let i = 1; i < this.segments.length; i++) {
        const curr = this.segments[i]
        const dayOffset = daysBetween(baseDate, curr.date)
        parts.push(`${dayOffset}:${curr.fromCity}:${curr.flight}`)
      }
      this._key = parts.join(':')
    }
    return this._key
  }

  cloneWithAwardCabins(award: Award): Flight {
    const clonedSegments = this.segments.map((seg, idx) =>
      seg.cloneWithCabin(award.cabins[idx] ?? seg.cabin)
    )
    for (let i = 0; i < clonedSegments.length; i++) {
      clonedSegments[i]._setNextSegment(
        i + 1 < clonedSegments.length ? clonedSegments[i + 1] : null
      )
    }
    const clone = Object.create(Flight.prototype) as Flight
    ;(clone as { segments: readonly Segment[] }).segments = Object.freeze(clonedSegments)
    clone._awards = this._awards
    clone._key = this._key
    return clone
  }

  _assignAward(award: Award): void {
    const prevFlight = award.flight
    if (prevFlight && prevFlight._awards !== this._awards) {
      prevFlight._removeAward(award)
    }
    if (!this._awards.includes(award)) {
      this._awards.push(award)
    }
    award._setFlight(this.cloneWithAwardCabins(award))
  }

  _removeAward(award: Award): void {
    this._awards = this._awards.filter((a) => a !== award)
  }

  static dedupe(flights: Flight[]): Flight[] {
    const byKey = new Map<string, Flight[]>()
    for (const flight of flights) {
      const key = flight.key()
      let group = byKey.get(key)
      if (!group) {
        group = []
        byKey.set(key, group)
      }
      group.push(flight)
    }

    const deduped: Flight[] = []
    for (const key of [...byKey.keys()].sort()) {
      const group = byKey.get(key)!
      const base = new Flight(
        group[0].segments.map((s) => s.cloneWithCabin(null))
      )

      for (let i = 1; i < group.length; i++) {
        const candidate = group[i]
        if (candidate.segments.length !== base.segments.length) {
          throw new Error(`Flights with same key (${key}) had differing segment counts`)
        }
        for (let j = 0; j < base.segments.length; j++) {
          for (const prop of COMPARE_PROPS) {
            if (base.segments[j][prop] !== candidate.segments[j][prop]) {
              throw new Error(
                `Flights with same key (${key}) had segment mismatch on ${prop}: ${base.segments[j][prop]} vs ${candidate.segments[j][prop]}`
              )
            }
          }
        }
      }

      const awardSet = new Set<Award>()
      for (const f of group) {
        for (const award of f.awards) {
          awardSet.add(award)
        }
      }
      for (const award of awardSet) {
        base._assignAward(award)
      }
      deduped.push(base)
    }

    return deduped
  }

  toJSON(includeAwards = true): FlightJson {
    return {
      ...(includeAwards ? { awards: this._awards.map((a) => a.toJSON(false)) } : {}),
      segments: this.segments.map((s) => s.toJSON())
    }
  }

  toString(): string {
    return JSON.stringify(this.toJSON())
  }
}
