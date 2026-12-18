import { FlightplanDb } from '../src/db/repository.js'
import type { AwardInput, OfferInput, SegmentInput } from '../src/types.js'

interface SeedEntry {
  award: AwardInput
  segments: SegmentInput[]
  offers?: OfferInput[]
}

const dbPath = process.env.FLIGHTPLAN_DB ?? 'db/database.sqlite3'
const db = new FlightplanDb(dbPath)

db.clearAll()

const now = Date.now()
const recentIso = new Date(now - 2 * 3600 * 1000).toISOString()
const staleIso = new Date(now - 14 * 24 * 3600 * 1000).toISOString()
const failedIso = new Date(now - 30 * 60 * 1000).toISOString()

const nhReqId = db.insertRequest({
  engine: 'NH',
  accountScope: 'default',
  partners: true,
  fromCity: 'HKG',
  toCity: 'HND',
  departDate: '2027-01-01',
  returnDate: '2027-03-31',
  cabin: null,
  quantity: 1,
  assets: JSON.stringify({ seeded: true }),
  source: 'seed',
  status: 'success',
  capturedAt: recentIso,
  parsedAt: recentIso,
  parserVersion: 'nh@0.1',
  offerCount: 9,
  isLatestSuccess: true
})

const cxReqId = db.insertRequest({
  engine: 'CX',
  accountScope: 'default',
  partners: true,
  fromCity: 'HKG',
  toCity: 'HND',
  departDate: '2027-01-01',
  returnDate: '2027-03-31',
  cabin: null,
  quantity: 1,
  assets: JSON.stringify({ seeded: true }),
  source: 'seed',
  status: 'success',
  capturedAt: recentIso,
  parsedAt: recentIso,
  parserVersion: 'cx@0.1',
  offerCount: 7,
  isLatestSuccess: true
})

// Checked-empty observation on Jan 10 (explicitly searched, 0 awards)
db.insertRequest({
  engine: 'NH',
  accountScope: 'default',
  partners: true,
  fromCity: 'HKG',
  toCity: 'HND',
  departDate: '2027-01-10',
  returnDate: null,
  cabin: 'business',
  quantity: 1,
  assets: JSON.stringify({ seeded: true }),
  source: 'seed',
  status: 'success',
  capturedAt: recentIso,
  parsedAt: recentIso,
  parserVersion: 'nh@0.1',
  offerCount: 0,
  isLatestSuccess: true
})

// Stale observation on Jan 12
const nhStaleReqId = db.insertRequest({
  engine: 'NH',
  accountScope: 'default',
  partners: true,
  fromCity: 'HKG',
  toCity: 'HND',
  departDate: '2027-01-12',
  returnDate: null,
  cabin: 'business',
  quantity: 1,
  assets: JSON.stringify({ seeded: true }),
  source: 'seed',
  status: 'success',
  capturedAt: staleIso,
  parsedAt: staleIso,
  parserVersion: 'nh@0.1',
  offerCount: 1,
  isLatestSuccess: true
})

// Failed refresh on Jan 14 retaining prior good observation
const nhJan14GoodId = db.insertRequest({
  engine: 'NH',
  accountScope: 'default',
  partners: true,
  fromCity: 'HKG',
  toCity: 'HND',
  departDate: '2027-01-14',
  returnDate: null,
  cabin: 'first',
  quantity: 1,
  assets: JSON.stringify({ seeded: true }),
  source: 'seed',
  status: 'success',
  capturedAt: recentIso,
  parsedAt: recentIso,
  parserVersion: 'nh@0.1',
  offerCount: 2,
  isLatestSuccess: true
})

db.insertRequest({
  engine: 'NH',
  accountScope: 'default',
  partners: true,
  fromCity: 'HKG',
  toCity: 'HND',
  departDate: '2027-01-14',
  returnDate: null,
  cabin: 'first',
  quantity: 1,
  assets: JSON.stringify({ seeded: true }),
  source: 'seed',
  status: 'failed',
  errorMessage: 'Session expired during refresh; retaining prior observation',
  capturedAt: failedIso,
  parsedAt: failedIso,
  parserVersion: 'nh@0.1',
  offerCount: 0,
  isLatestSuccess: false
})

const sfoReqId = db.insertRequest({
  engine: 'NH',
  accountScope: 'default',
  partners: true,
  fromCity: 'SFO',
  toCity: 'HND',
  departDate: '2027-01-01',
  returnDate: '2027-03-31',
  cabin: 'business',
  quantity: 1,
  assets: JSON.stringify({ seeded: true }),
  source: 'seed',
  status: 'success',
  capturedAt: recentIso,
  parsedAt: recentIso,
  parserVersion: 'nh@0.1',
  offerCount: 2,
  isLatestSuccess: true
})

const entries: SeedEntry[] = [
  // Jan 8: 2 open saver seats
  {
    award: {
      requestId: nhReqId,
      engine: 'NH',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-01-08',
      cabin: 'business',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 2,
      mileage: 35000,
      fees: '124.50 USD',
      fares: 'CS+ YS+',
      capturedAt: recentIso
    },
    segments: [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH860',
        aircraft: '789',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-08',
        departure: '14:25',
        arrival: '19:30',
        duration: 245,
        cabin: 'business',
        bookingCode: 'I'
      }
    ]
  },
  // Jan 12: Stale observation
  {
    award: {
      requestId: nhStaleReqId,
      engine: 'NH',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-01-12',
      cabin: 'business',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 1,
      mileage: 35000,
      fees: '124.50 USD',
      fares: 'CS+',
      capturedAt: staleIso
    },
    segments: [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH860',
        aircraft: '789',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-12',
        departure: '14:25',
        arrival: '19:30',
        duration: 245,
        cabin: 'business',
        bookingCode: 'I'
      }
    ]
  },
  // Jan 14: Overlapping NH (with refresh warning) + CX
  {
    award: {
      requestId: nhJan14GoodId,
      engine: 'NH',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-01-14',
      cabin: 'first',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 1,
      mileage: 55000,
      fees: '124.50 USD',
      fares: 'FS+ CS+',
      capturedAt: recentIso
    },
    segments: [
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
        cabin: 'first',
        bookingCode: 'O'
      }
    ],
    offers: [
      {
        requestId: nhJan14GoodId,
        engine: 'NH',
        legDirection: 'outbound',
        fareCode: 'FS',
        fareName: 'First',
        saver: true,
        cabin: 'first',
        segmentCabins: ['first'],
        longestCabin: 'first',
        mixed: false,
        status: 'open',
        requestedPassengers: 1,
        seatsKnown: 1,
        seatsExact: true,
        mileage: 55000,
        fees: '124.50 USD',
        pricingBasis: 'per_passenger'
      },
      {
        requestId: nhJan14GoodId,
        engine: 'NH',
        legDirection: 'outbound',
        fareCode: 'CS',
        fareName: 'Business',
        saver: true,
        cabin: 'business',
        segmentCabins: ['business'],
        longestCabin: 'business',
        mixed: false,
        status: 'waitlisted',
        requestedPassengers: 2,
        seatsKnown: 2,
        seatsExact: false,
        mileage: 35000,
        fees: '124.50 USD',
        pricingBasis: 'per_passenger'
      }
    ]
  },
  {
    award: {
      requestId: cxReqId,
      engine: 'CX',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-01-14',
      cabin: 'business',
      mixed: false,
      duration: 250,
      stops: 0,
      quantity: 2,
      mileage: 32000,
      fees: '98.20 USD',
      fares: 'CS+ C1+ YS+',
      capturedAt: recentIso
    },
    segments: [
      {
        position: 0,
        airline: 'CX',
        flight: 'CX548',
        aircraft: '359',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-14',
        departure: '08:40',
        arrival: '13:50',
        duration: 250,
        cabin: 'business',
        bookingCode: 'U'
      }
    ]
  },
  // Jan 31 overnight outbound arriving Feb 1 (for cross-month pairing tests)
  {
    award: {
      requestId: nhReqId,
      engine: 'NH',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-01-31',
      cabin: 'business',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 2,
      mileage: 35000,
      fees: '124.50 USD',
      fares: 'CS+',
      capturedAt: recentIso
    },
    segments: [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH822',
        aircraft: '789',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-31',
        departure: '23:15',
        arrival: '04:20',
        duration: 245,
        lagDays: 1,
        cabin: 'business',
        bookingCode: 'I'
      }
    ]
  },
  // Feb 1 early return (departs before 04:20 arrival!) & Feb 4 return
  {
    award: {
      requestId: cxReqId,
      engine: 'CX',
      partner: false,
      fromCity: 'HND',
      toCity: 'HKG',
      date: '2027-02-01',
      cabin: 'business',
      mixed: false,
      duration: 300,
      stops: 0,
      quantity: 2,
      mileage: 32000,
      fees: '102.00 USD',
      fares: 'CS+',
      legDirection: 'inbound',
      capturedAt: recentIso
    },
    segments: [
      {
        position: 0,
        airline: 'CX',
        flight: 'CX549',
        aircraft: '359',
        fromCity: 'HND',
        toCity: 'HKG',
        date: '2027-02-01',
        departure: '03:10',
        arrival: '07:10',
        duration: 300,
        cabin: 'business',
        bookingCode: 'U'
      }
    ]
  },
  // Feb 4: Mixed-cabin with short Business feeder + long-haul Economy leg
  {
    award: {
      requestId: nhReqId,
      engine: 'NH',
      partner: true,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-02-04',
      cabin: 'business',
      longestCabin: 'economy',
      mixed: true,
      duration: 410,
      stops: 1,
      quantity: 2,
      mileage: 40000,
      fees: '135.00 USD',
      fares: 'CS+',
      capturedAt: recentIso
    },
    segments: [
      {
        position: 0,
        airline: 'BR',
        flight: 'BR868',
        aircraft: '333',
        fromCity: 'HKG',
        toCity: 'TPE',
        date: '2027-02-04',
        departure: '13:40',
        arrival: '15:25',
        duration: 105,
        nextConnection: 95,
        cabin: 'business',
        bookingCode: 'I'
      },
      {
        position: 1,
        airline: 'NH',
        flight: 'NH854',
        aircraft: '788',
        fromCity: 'TPE',
        toCity: 'HND',
        date: '2027-02-04',
        departure: '17:00',
        arrival: '21:30',
        duration: 210,
        cabin: 'economy',
        bookingCode: 'X'
      }
    ]
  },
  {
    award: {
      requestId: nhReqId,
      engine: 'NH',
      partner: false,
      fromCity: 'HND',
      toCity: 'HKG',
      date: '2027-02-19',
      cabin: 'economy',
      mixed: false,
      duration: 295,
      stops: 0,
      quantity: 4,
      mileage: 17500,
      fees: '110.00 USD',
      fares: 'YS+',
      legDirection: 'inbound',
      capturedAt: recentIso
    },
    segments: [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH859',
        aircraft: '789',
        fromCity: 'HND',
        toCity: 'HKG',
        date: '2027-02-19',
        departure: '08:50',
        arrival: '12:45',
        duration: 295,
        cabin: 'economy',
        bookingCode: 'X'
      }
    ]
  },
  {
    award: {
      requestId: sfoReqId,
      engine: 'NH',
      partner: false,
      fromCity: 'SFO',
      toCity: 'HND',
      date: '2027-03-20',
      cabin: 'business',
      mixed: false,
      duration: 675,
      stops: 0,
      quantity: 2,
      mileage: 55000,
      fees: '215.40 USD',
      fares: 'CS+',
      capturedAt: recentIso
    },
    segments: [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH107',
        aircraft: '77W',
        fromCity: 'SFO',
        toCity: 'HND',
        date: '2027-03-20',
        departure: '00:20',
        arrival: '04:35',
        duration: 675,
        lagDays: 1,
        cabin: 'business',
        bookingCode: 'I'
      }
    ]
  }
]

for (const entry of entries) {
  db.insertAwardWithSegments(entry.award, entry.segments, entry.offers)
}

const stats = db.getStats()
console.log(
  `Seeded ${dbPath}: ${stats.totalRequests} requests, ${stats.totalAwards} awards, ${stats.totalOffers} offers`
)
for (const route of stats.routes) {
  console.log(
    `  ${route.engine} ${route.fromCity}->${route.toCity}: ${route.awardCount} awards / ${route.offerCount} offers (${route.minDate}..${route.maxDate})`
  )
}
db.close()
