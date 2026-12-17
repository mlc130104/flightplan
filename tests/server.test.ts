import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FlightplanDb } from '../src/db/repository.js'
import { createApp } from '../src/server/app.js'

describe('API Server', () => {
  let db: FlightplanDb

  beforeEach(() => {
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
        duration: 245,
        quantity: 1,
        mileage: 55000,
        fees: '124.50 USD',
        fares: 'FS+'
      },
      [
        {
          position: 0,
          airline: 'NH',
          flight: 'NH860',
          aircraft: '77W',
          fromCity: 'HKG',
          toCity: 'HND',
          date: '2027-01-14',
          departure: '14:25',
          arrival: '19:30',
          duration: 245,
          cabin: 'first'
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
        duration: 300,
        quantity: 2,
        mileage: 32000,
        fees: '102.00 USD',
        fares: 'CS+'
      },
      [
        {
          position: 0,
          airline: 'CX',
          flight: 'CX549',
          aircraft: '359',
          fromCity: 'HND',
          toCity: 'HKG',
          date: '2027-01-21',
          departure: '16:15',
          arrival: '20:15',
          duration: 300,
          cabin: 'business'
        }
      ]
    )
  })

  afterEach(() => {
    db.close()
  })

  it('GET /api/health returns ok', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })
  })

  it('GET /api/config returns engines, airlines, aircraft, and cabins', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/config')
    expect(res.status).toBe(200)
    expect(res.body.engines.map((e: { id: string }) => e.id)).toEqual(['NH', 'CX'])
    expect(res.body.cabins).toHaveLength(4)
    expect(res.body.airlines.length).toBeGreaterThan(0)
    expect(res.body.aircraft.length).toBeGreaterThan(0)
  })

  it('GET /api/search returns matching awards with segments', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/search').query({
      fromCity: 'hkg',
      toCity: 'hnd',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'roundtrip',
      quantity: '1'
    })

    expect(res.status).toBe(200)
    expect(res.body).toHaveLength(2)
    expect(res.body[0].segments).toHaveLength(1)
    expect(res.body[0].segments[0].flight).toBe('NH860')
    expect(res.body[1].segments[0].flight).toBe('CX549')
  })

  it('GET /api/search filters by cabin and engine', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'roundtrip',
      cabin: 'business',
      engine: 'cx'
    })

    expect(res.status).toBe(200)
    expect(res.body).toHaveLength(1)
    expect(res.body[0].engine).toBe('CX')
  })

  it('GET /api/search returns 400 for invalid inputs', async () => {
    const app = createApp(db)

    const badDateOrder = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-02-01',
      endDate: '2027-01-01'
    })
    expect(badDateOrder.status).toBe(400)

    const badAirport = await request(app).get('/api/search').query({
      fromCity: 'HK',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31'
    })
    expect(badAirport.status).toBe(400)

    const badCabin = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      cabin: 'space'
    })
    expect(badCabin.status).toBe(400)
  })

  it('GET /api/stats returns aggregated DB counts and routes', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/stats')
    expect(res.status).toBe(200)
    expect(res.body.totalAwards).toBe(2)
    expect(res.body.routes).toHaveLength(2)
  })
})
