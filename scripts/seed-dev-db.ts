import { FlightplanDb } from '../src/db/repository.js'
import type { AwardInput, SegmentInput } from '../src/types.js'

interface SeedEntry {
  award: AwardInput
  segments: SegmentInput[]
}

const dbPath = process.env.FLIGHTPLAN_DB ?? 'db/database.sqlite3'
const db = new FlightplanDb(dbPath)

db.clearAll()

const nhReqId = db.insertRequest({
  engine: 'NH',
  partners: true,
  fromCity: 'HKG',
  toCity: 'HND',
  departDate: '2027-01-01',
  returnDate: '2027-03-31',
  cabin: null,
  quantity: 1,
  assets: JSON.stringify({ seeded: true })
})

const cxReqId = db.insertRequest({
  engine: 'CX',
  partners: true,
  fromCity: 'HKG',
  toCity: 'HND',
  departDate: '2027-01-01',
  returnDate: '2027-03-31',
  cabin: null,
  quantity: 1,
  assets: JSON.stringify({ seeded: true })
})

const sfoReqId = db.insertRequest({
  engine: 'NH',
  partners: true,
  fromCity: 'SFO',
  toCity: 'HND',
  departDate: '2027-01-01',
  returnDate: '2027-03-31',
  cabin: 'business',
  quantity: 1,
  assets: JSON.stringify({ seeded: true })
})

const entries: SeedEntry[] = [
  // --- January 2027: HKG <-> HND / NRT ---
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
      fares: 'CS+ YS+'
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
  {
    award: {
      requestId: nhReqId,
      engine: 'NH',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-01-09',
      cabin: 'business',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 1,
      mileage: 35000,
      fees: '124.50 USD',
      fares: 'CS@'
    },
    segments: [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH860',
        aircraft: '789',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-09',
        departure: '14:25',
        arrival: '19:30',
        duration: 245,
        cabin: 'business',
        bookingCode: 'I'
      }
    ]
  },
  // Overlapping NH + CX on Jan 14 (tests multi-airline grid display)
  {
    award: {
      requestId: nhReqId,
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
      fares: 'FS+ CS+'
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
      fares: 'CS+ C1+ YS+'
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
  // Return leg HND -> HKG
  {
    award: {
      requestId: cxReqId,
      engine: 'CX',
      partner: false,
      fromCity: 'HND',
      toCity: 'HKG',
      date: '2027-01-21',
      cabin: 'business',
      mixed: false,
      duration: 300,
      stops: 0,
      quantity: 2,
      mileage: 32000,
      fees: '102.00 USD',
      fares: 'CS+ WS+'
    },
    segments: [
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
        cabin: 'business',
        bookingCode: 'U'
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
      date: '2027-01-22',
      cabin: 'first',
      mixed: false,
      duration: 250,
      stops: 0,
      quantity: 1,
      mileage: 50000,
      fees: '98.20 USD',
      fares: 'FS+ F1+'
    },
    segments: [
      {
        position: 0,
        airline: 'CX',
        flight: 'CX548',
        aircraft: '77W',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-22',
        departure: '08:40',
        arrival: '13:50',
        duration: 250,
        cabin: 'first',
        bookingCode: 'Z'
      }
    ]
  },

  // --- February 2027: Partner & Mixed-Cabin & 1-Stop Examples ---
  {
    award: {
      requestId: nhReqId,
      engine: 'NH',
      partner: true,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-02-04',
      cabin: 'business',
      mixed: true,
      duration: 410,
      stops: 1,
      quantity: 2,
      mileage: 40000,
      fees: '135.00 USD',
      fares: 'CS+'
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
        cabin: 'economy',
        bookingCode: 'X'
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
        cabin: 'business',
        bookingCode: 'I'
      }
    ]
  },
  {
    award: {
      requestId: cxReqId,
      engine: 'CX',
      partner: true,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-02-12',
      cabin: 'business',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 2,
      mileage: 32000,
      fees: '95.00 USD',
      fares: 'CS+'
    },
    segments: [
      {
        position: 0,
        airline: 'JL',
        flight: 'JL026',
        aircraft: '789',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-02-12',
        departure: '15:15',
        arrival: '20:20',
        duration: 245,
        cabin: 'business',
        bookingCode: 'U'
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
      fares: 'YS+'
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

  // --- March 2027: HKG <-> HND + SFO <-> HND ---
  {
    award: {
      requestId: nhReqId,
      engine: 'NH',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-03-03',
      cabin: 'first',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 1,
      mileage: 55000,
      fees: '124.50 USD',
      fares: 'FS+'
    },
    segments: [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH860',
        aircraft: '77W',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-03-03',
        departure: '14:25',
        arrival: '19:30',
        duration: 245,
        cabin: 'first',
        bookingCode: 'O'
      }
    ]
  },
  {
    award: {
      requestId: nhReqId,
      engine: 'NH',
      partner: false,
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-03-11',
      cabin: 'business',
      mixed: false,
      duration: 245,
      stops: 0,
      quantity: 1,
      mileage: 35000,
      fees: '124.50 USD',
      fares: 'CS@'
    },
    segments: [
      {
        position: 0,
        airline: 'NH',
        flight: 'NH860',
        aircraft: '789',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-03-11',
        departure: '14:25',
        arrival: '19:30',
        duration: 245,
        cabin: 'business',
        bookingCode: 'I'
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
      date: '2027-03-18',
      cabin: 'premium',
      mixed: false,
      duration: 250,
      stops: 0,
      quantity: 3,
      mileage: 24000,
      fees: '98.20 USD',
      fares: 'WS+ W1+'
    },
    segments: [
      {
        position: 0,
        airline: 'CX',
        flight: 'CX542',
        aircraft: '351',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-03-18',
        departure: '16:25',
        arrival: '21:35',
        duration: 250,
        cabin: 'premium',
        bookingCode: 'P'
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
      fares: 'CS+'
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
  },
  {
    award: {
      requestId: sfoReqId,
      engine: 'NH',
      partner: true,
      fromCity: 'SFO',
      toCity: 'HND',
      date: '2027-03-22',
      cabin: 'business',
      mixed: false,
      duration: 685,
      stops: 0,
      quantity: 1,
      mileage: 55000,
      fees: '5.60 USD',
      fares: 'CS+'
    },
    segments: [
      {
        position: 0,
        airline: 'UA',
        flight: 'UA875',
        aircraft: '77W',
        fromCity: 'SFO',
        toCity: 'HND',
        date: '2027-03-22',
        departure: '11:15',
        arrival: '15:40',
        duration: 685,
        lagDays: 1,
        cabin: 'business',
        bookingCode: 'I'
      }
    ]
  }
]

for (const entry of entries) {
  db.insertAwardWithSegments(entry.award, entry.segments)
}

const stats = db.getStats()
console.log(`Seeded ${dbPath}: ${stats.totalRequests} requests, ${stats.totalAwards} awards`)
for (const route of stats.routes) {
  console.log(
    `  ${route.engine} ${route.fromCity}->${route.toCity}: ${route.awardCount} awards (${route.minDate}..${route.maxDate})`
  )
}
db.close()
