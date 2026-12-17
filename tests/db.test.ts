import { afterEach, describe, expect, it } from 'vitest'

import { FlightplanDb } from '../src/db/repository.js'

describe('FlightplanDb', () => {
  let db: FlightplanDb

  afterEach(() => {
    db?.close()
  })

  it('creates expected tables and secondary indexes', () => {
    db = new FlightplanDb(':memory:')
    const rows = db.raw
      .prepare(`SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')`)
      .all() as Array<{ type: string; name: string }>

    const names = new Set(rows.map((r) => `${r.type}:${r.name}`))
    expect(names.has('table:requests')).toBe(true)
    expect(names.has('table:awards')).toBe(true)
    expect(names.has('table:segments')).toBe(true)
    expect(names.has('index:idx_awards_route_date')).toBe(true)
    expect(names.has('index:idx_awards_engine_date')).toBe(true)
    expect(names.has('index:idx_awards_request')).toBe(true)
    expect(names.has('index:idx_segments_award')).toBe(true)
    expect(names.has('index:idx_requests_lookup')).toBe(true)
  })

  it('inserts awards with segments and cascades deletes', () => {
    db = new FlightplanDb(':memory:')
    const reqId = db.insertRequest({
      engine: 'nh',
      partners: true,
      fromCity: 'hkg',
      toCity: 'hnd',
      departDate: '2027-01-01',
      returnDate: '2027-01-31',
      cabin: 'business',
      quantity: 1,
      assets: '{}'
    })

    const awardId = db.insertAwardWithSegments(
      {
        requestId: reqId,
        engine: 'nh',
        partner: true,
        fromCity: 'hkg',
        toCity: 'hnd',
        date: '2027-01-10',
        cabin: 'business',
        mixed: true,
        duration: 400,
        quantity: 2,
        mileage: 40000,
        fees: '120.00 USD',
        fares: 'CS+'
      },
      [
        {
          position: 1,
          airline: 'nh',
          flight: 'nh854',
          fromCity: 'tpe',
          toCity: 'hnd',
          date: '2027-01-10',
          departure: '17:00',
          arrival: '21:30',
          cabin: 'business'
        },
        {
          position: 0,
          airline: 'br',
          flight: 'br868',
          fromCity: 'hkg',
          toCity: 'tpe',
          date: '2027-01-10',
          departure: '13:40',
          arrival: '15:25',
          cabin: 'economy',
          nextConnection: 95
        }
      ]
    )

    expect(awardId).toBeGreaterThan(0)

    const results = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 1
    })

    expect(results).toHaveLength(1)
    expect(results[0].engine).toBe('NH')
    expect(results[0].stops).toBe(1)
    expect(results[0].segments.map((s) => s.position)).toEqual([0, 1])
    expect(results[0].segments[0].flight).toBe('BR868')
    expect(results[0].segments[1].flight).toBe('NH854')

    db.raw.prepare('DELETE FROM requests WHERE id = ?').run(reqId)
    const segCount = db.raw.prepare('SELECT COUNT(*) AS count FROM segments').get() as { count: number }
    const awardCount = db.raw.prepare('SELECT COUNT(*) AS count FROM awards').get() as { count: number }
    expect(awardCount.count).toBe(0)
    expect(segCount.count).toBe(0)
  })

  it('supports oneway, roundtrip, cabin, engine, quantity, limit filters and stats', () => {
    db = new FlightplanDb(':memory:')

    db.insertAwardWithSegments(
      {
        engine: 'NH',
        partner: false,
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-14',
        cabin: 'first',
        mixed: false,
        quantity: 1,
        fares: 'FS+'
      },
      [
        {
          position: 0,
          airline: 'NH',
          flight: 'NH860',
          fromCity: 'HKG',
          toCity: 'HND',
          date: '2027-01-14',
          departure: '14:25',
          arrival: '19:30'
        }
      ]
    )

    db.insertAwardWithSegments(
      {
        engine: 'CX',
        partner: false,
        fromCity: 'HND',
        toCity: 'HKG',
        date: '2027-01-21',
        cabin: 'business',
        mixed: false,
        quantity: 2,
        fares: 'CS+'
      },
      [
        {
          position: 0,
          airline: 'CX',
          flight: 'CX549',
          fromCity: 'HND',
          toCity: 'HKG',
          date: '2027-01-21',
          departure: '16:15',
          arrival: '20:15'
        }
      ]
    )

    const oneway = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 1
    })
    expect(oneway).toHaveLength(1)
    expect(oneway[0].engine).toBe('NH')

    const roundtrip = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'roundtrip',
      quantity: 1
    })
    expect(roundtrip).toHaveLength(2)

    const qtyTwo = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'roundtrip',
      quantity: 2
    })
    expect(qtyTwo).toHaveLength(1)
    expect(qtyTwo[0].engine).toBe('CX')

    const byCabinAndEngine = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'roundtrip',
      quantity: 1,
      cabins: ['first'],
      engines: ['nh']
    })
    expect(byCabinAndEngine).toHaveLength(1)
    expect(byCabinAndEngine[0].cabin).toBe('first')

    const limited = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'roundtrip',
      quantity: 1,
      limit: 1
    })
    expect(limited).toHaveLength(1)

    const stats = db.getStats()
    expect(stats.totalAwards).toBe(2)
    expect(stats.routes).toHaveLength(2)
  })
})
