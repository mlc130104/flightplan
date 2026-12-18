import type { Page } from 'playwright'

import { Award } from '../../core/Award.js'
import { EngineConfig } from '../../core/Config.js'
import { CABINS, THROTTLING_PROFILES } from '../../core/consts.js'
import type { Engine } from '../../core/Engine.js'
import { Flight } from '../../core/Flight.js'
import { Parser, ParserError } from '../../core/Parser.js'
import { Query } from '../../core/Query.js'
import { Results } from '../../core/Results.js'
import { Searcher } from '../../core/Searcher.js'
import { Segment } from '../../core/Segment.js'
import type { Cabin } from '../../types.js'
import type { EngineModule } from '../registry.js'

export interface MockFixturePayload {
  error?: string
  flights: Array<{
    partner?: boolean
    cabin: Cabin
    fare: string
    quantity: number
    waitlisted?: boolean
    mileageCost?: number | null
    fees?: string | null
    segments: Array<{
      flight: string
      airline?: string
      aircraft?: string | null
      fromCity: string
      toCity: string
      date: string
      departure: string
      arrival: string
      cabin?: Cabin | null
      lagDays?: number
      bookingCode?: string | null
    }>
  }>
}

export const mockConfig = new EngineConfig({
  id: 'MOCK',
  name: 'Mock Airline',
  homeURL: 'about:blank',
  searchURL: 'about:blank',
  accent: 'slate',
  parserVersion: 'mock@1.0',
  publicInUi: false,
  validation: { minDays: -3650, maxDays: 3650 },
  throttling: THROTTLING_PROFILES.fast,
  fares: [
    { code: 'FS', cabin: CABINS.first, saver: true, name: 'First Saver' },
    { code: 'CS', cabin: CABINS.business, saver: true, name: 'Business Saver' },
    { code: 'C1', cabin: CABINS.business, saver: false, name: 'Business Flex' },
    { code: 'WS', cabin: CABINS.premium, saver: true, name: 'Premium Saver' },
    { code: 'YS', cabin: CABINS.economy, saver: true, name: 'Economy Saver' }
  ]
})

export function buildDefaultMockPayload(query: Query): MockFixturePayload {
  const cabin = query.cabin ?? CABINS.business
  const fareMap: Record<Cabin, string> = {
    first: 'FS',
    business: 'CS',
    premium: 'WS',
    economy: 'YS'
  }
  const fare = fareMap[cabin]

  const flights: MockFixturePayload['flights'] = [
    {
      partner: false,
      cabin,
      fare,
      quantity: query.quantity,
      waitlisted: false,
      mileageCost: cabin === 'first' ? 55000 : cabin === 'business' ? 35000 : 18000,
      fees: '120.00 USD',
      segments: [
        {
          flight: 'NH860',
          airline: 'NH',
          aircraft: '789',
          fromCity: query.fromCity,
          toCity: query.toCity,
          date: query.departDate,
          departure: '14:25',
          arrival: '19:30',
          cabin,
          bookingCode: 'I'
        }
      ]
    }
  ]

  if (query.returnDate) {
    flights.push({
      partner: false,
      cabin,
      fare,
      quantity: query.quantity,
      waitlisted: false,
      mileageCost: cabin === 'first' ? 55000 : cabin === 'business' ? 35000 : 18000,
      fees: '120.00 USD',
      segments: [
        {
          flight: 'NH859',
          airline: 'NH',
          aircraft: '789',
          fromCity: query.toCity,
          toCity: query.fromCity,
          date: query.returnDate,
          departure: '09:15',
          arrival: '13:10',
          cabin,
          bookingCode: 'I'
        }
      ]
    })
  }

  return { flights }
}

export async function runOfflineMockSearch(
  query: Query,
  payload: MockFixturePayload = buildDefaultMockPayload(query)
): Promise<Results> {
  const results = new Results(mockConfig.id, query, null)
  await results.saveJSON('results', payload)
  return results
}

export class MockSearcher extends Searcher {
  constructor(engine: Engine) {
    super(engine)
  }

  async search(_page: Page, query: Query, results: Results): Promise<void> {
    await results.saveJSON('results', buildDefaultMockPayload(query))
  }
}

export class MockParser extends Parser {
  parse(results: Results): Array<Flight | Award> {
    const data = results.contents('json', 'results') as MockFixturePayload | null
    if (!data) {
      throw new ParserError('Missing mock JSON results asset')
    }
    if (data.error) {
      throw new ParserError(data.error)
    }

    const awards: Award[] = []
    for (const item of data.flights ?? []) {
      const segments = item.segments.map((s) => new Segment(s))
      const flight = new Flight(segments)
      const award = new Award(
        {
          engine: this.id,
          partner: item.partner,
          fare: item.fare,
          quantity: item.quantity,
          waitlisted: item.waitlisted,
          mileageCost: item.mileageCost,
          fees: item.fees
        },
        flight,
        this.config
      )
      awards.push(award)
    }
    return awards
  }
}

export const mockEngineModule: EngineModule = {
  config: mockConfig,
  createSearcher: (engine) => new MockSearcher(engine),
  createParser: (config) => new MockParser(config.id, config)
}
