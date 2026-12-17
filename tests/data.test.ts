import { IANAZone } from 'luxon'
import { describe, expect, it } from 'vitest'

import { Segment } from '../src/core/Segment.js'
import { airportTimezone } from '../src/core/utils.js'
import {
  getAircraft,
  getAircraftName,
  getAirline,
  getAllAircraft,
  getAllAirlines,
  getAllAirports,
  getAirport,
  getDataMeta
} from '../src/data/store.js'

describe('Reference DataStore (2026 Generated Datasets)', () => {
  it('contains populated airports, airlines, and aircraft with valid IANA timezones', () => {
    const airports = getAllAirports()
    const airlines = getAllAirlines()
    const aircraft = getAllAircraft()
    const meta = getDataMeta()

    expect(Object.keys(airports).length).toBeGreaterThanOrEqual(3000)
    expect(airlines.length).toBeGreaterThanOrEqual(400)
    expect(aircraft.length).toBeGreaterThanOrEqual(150)
    expect(meta.counts.airports).toBe(Object.keys(airports).length)

    for (const airport of Object.values(airports)) {
      expect(IANAZone.isValidZone(airport.timezone)).toBe(true)
    }
  })

  it('resolves NH/CX hubs and post-2019 airports accurately', () => {
    const hubs: Record<string, string> = {
      HND: 'Asia/Tokyo',
      NRT: 'Asia/Tokyo',
      KIX: 'Asia/Tokyo',
      ITM: 'Asia/Tokyo',
      CTS: 'Asia/Tokyo',
      FUK: 'Asia/Tokyo',
      HKG: 'Asia/Hong_Kong',
      TPE: 'Asia/Taipei',
      SIN: 'Asia/Singapore',
      ICN: 'Asia/Seoul',
      SFO: 'America/Los_Angeles',
      LAX: 'America/Los_Angeles',
      JFK: 'America/New_York',
      LHR: 'Europe/London',
      CDG: 'Europe/Paris',
      FRA: 'Europe/Berlin',
      SYD: 'Australia/Sydney',
      PKX: 'Asia/Shanghai',
      BER: 'Europe/Berlin',
      IST: 'Europe/Istanbul',
      TFU: 'Asia/Shanghai'
    }

    for (const [iata, tz] of Object.entries(hubs)) {
      expect(getAirport(iata)?.iata).toBe(iata)
      expect(airportTimezone(iata)).toBe(tz)
    }
  })

  it('handles DST transitions correctly across winter and summer in Segment durations', () => {
    // SFO (PST UTC-8) -> HND (JST UTC+9): diff = 17h
    const winterSfoHnd = new Segment({
      flight: 'NH107',
      fromCity: 'SFO',
      toCity: 'HND',
      date: '2027-01-20',
      departure: '00:20',
      arrival: '04:35',
      lagDays: 1
    })
    expect(winterSfoHnd.duration).toBe(675)

    // SFO (PDT UTC-7) -> HND (JST UTC+9): diff = 16h -> same departure/duration lands 1h earlier local JST
    const summerSfoHnd = new Segment({
      flight: 'NH107',
      fromCity: 'SFO',
      toCity: 'HND',
      date: '2027-07-20',
      departure: '00:20',
      arrival: '03:35',
      lagDays: 1
    })
    expect(summerSfoHnd.duration).toBe(675)

    // LHR (GMT UTC+0 in Jan vs BST UTC+1 in Jul) -> HKG (HKT UTC+8)
    const winterLhrHkg = new Segment({
      flight: 'CX250',
      fromCity: 'LHR',
      toCity: 'HKG',
      date: '2027-01-15',
      departure: '18:00',
      arrival: '14:00',
      lagDays: 1
    })
    expect(winterLhrHkg.duration).toBe(720)

    const summerLhrHkg = new Segment({
      flight: 'CX250',
      fromCity: 'LHR',
      toCity: 'HKG',
      date: '2027-07-15',
      departure: '18:00',
      arrival: '13:00',
      lagDays: 1
    })
    expect(summerLhrHkg.duration).toBe(720)
  })

  it('includes updated 2026 airline names and alliances', () => {
    expect(getAirline('NH')?.alliances).toEqual(['*A'])
    expect(getAirline('CX')?.alliances).toEqual(['OW'])
    expect(getAirline('AS')?.alliances).toEqual(['OW'])
    expect(getAirline('FJ')?.alliances).toEqual(['OW'])
    expect(getAirline('WY')?.alliances).toEqual(['OW'])
    expect(getAirline('SK')?.alliances).toEqual(['ST'])
    expect(getAirline('VS')?.alliances).toEqual(['ST'])
    expect(getAirline('KE')?.alliances).toEqual(['ST'])
    expect(getAirline('AZ')?.name).toBe('ITA Airways')
    expect(getAirline('JX')?.name).toBe('STARLUX Airlines')
  })

  it('resolves modern aircraft by both IATA and ICAO codes', () => {
    expect(getAircraftName('351')).toBe('Airbus A350-1000')
    expect(getAircraftName('A35K')).toBe('Airbus A350-1000')
    expect(getAircraftName('78J')).toBe('Boeing 787-10')
    expect(getAircraftName('B78X')).toBe('Boeing 787-10')
    expect(getAircraftName('32Q')).toBe('Airbus A321neo')
    expect(getAircraft('32X')?.name).toBe('Airbus A321XLR')
    expect(getAircraftName('7M8')).toBe('Boeing 737 MAX 8')
    expect(getAircraftName('B38M')).toBe('Boeing 737 MAX 8')
    expect(getAircraftName('919')).toBe('COMAC C919')
    expect(getAircraftName('C919')).toBe('COMAC C919')
  })
})
