import type { Cabin, FareDefinition } from '../types.js'
import type { Award } from './Award.js'
import type { EngineConfig } from './Config.js'
import type { Flight } from './Flight.js'
import type { Query } from './Query.js'
import type { Results } from './Results.js'
import type { Segment } from './Segment.js'

export class ParserError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ParserError'
  }
}

export abstract class Parser {
  private _results?: Results

  constructor(
    readonly id: string,
    readonly config: EngineConfig
  ) {}

  _initialize(results: Results): void {
    this._results = results
  }

  get results(): Results {
    if (!this._results) {
      throw new Error('Parser has not been initialized with Results')
    }
    return this._results
  }

  get query(): Query {
    return this.results.query
  }

  findFare(cabin: Cabin, saver = true): FareDefinition | undefined {
    return this.config.fares.find((f) => f.cabin === cabin && f.saver === saver)
  }

  isPartner(segments: readonly Segment[], extraOperators: string[] = []): boolean {
    const allowed = new Set([
      this.id.toUpperCase(),
      ...extraOperators.map((o) => o.trim().toUpperCase())
    ])
    return !segments.every((s) => allowed.has(s.airline.toUpperCase()))
  }

  abstract parse(results: Results): Array<Flight | Award>
}
