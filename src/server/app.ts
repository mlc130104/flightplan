import express, { type NextFunction, type Request, type Response } from 'express'
import { DateTime } from 'luxon'
import { z } from 'zod'

import { AIRCRAFT, AIRLINES, CABINS } from '../config/catalog.js'
import type { FlightplanDb } from '../db/repository.js'
import { listEngineModules } from '../engines/index.js'
import type { Cabin } from '../types.js'

const iataSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9]{3}$/, 'Expected 3-character IATA airport code')
  .transform((v) => v.toUpperCase())

const dateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD date')
  .refine((v) => DateTime.fromISO(v, { zone: 'utc' }).isValid, 'Invalid calendar date')

const validCabins = new Set<Cabin>(['first', 'business', 'premium', 'economy'])

const searchQuerySchema = z
  .object({
    fromCity: iataSchema,
    toCity: iataSchema,
    startDate: dateSchema,
    endDate: dateSchema,
    direction: z.enum(['oneway', 'roundtrip']).default('oneway'),
    quantity: z.coerce.number().int().min(1).max(9).default(1),
    cabin: z.string().trim().optional(),
    engine: z.string().trim().optional(),
    limit: z.coerce.number().int().min(1).max(5000).optional()
  })
  .superRefine((val, ctx) => {
    if (val.endDate < val.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: `endDate (${val.endDate}) must be on or after startDate (${val.startDate})`
      })
    }
  })

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown
  ) {
    super(message)
  }
}

function parseCsvCabins(raw?: string): Cabin[] | undefined {
  if (!raw) return undefined
  const items = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  if (items.length === 0) return undefined
  for (const item of items) {
    if (!validCabins.has(item as Cabin)) {
      throw new HttpError(400, `Invalid cabin value: ${item}`)
    }
  }
  return items as Cabin[]
}

function parseCsvEngines(raw?: string): string[] | undefined {
  if (!raw) return undefined
  const items = raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
  if (items.length === 0) return undefined
  for (const item of items) {
    if (!/^[A-Z0-9]{2,8}$/.test(item)) {
      throw new HttpError(400, `Invalid engine code: ${item}`)
    }
  }
  return items
}

export function createApp(db: FlightplanDb): express.Express {
  const app = express()
  app.use(express.json())

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true })
  })

  app.get('/api/config', (_req, res) => {
    res.json({
      engines: listEngineModules({ publicOnly: true }).map((m) => m.config.toSummary()),
      aircraft: AIRCRAFT,
      airlines: AIRLINES,
      cabins: CABINS
    })
  })

  app.get('/api/search', (req, res, next) => {
    try {
      const parsed = searchQuerySchema.safeParse(req.query)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid search query parameters', parsed.error.flatten())
      }

      const data = parsed.data
      const cabins = parseCsvCabins(data.cabin)
      const engines = parseCsvEngines(data.engine)

      const awards = db.searchAwards({
        fromCity: data.fromCity,
        toCity: data.toCity,
        startDate: data.startDate,
        endDate: data.endDate,
        direction: data.direction,
        quantity: data.quantity,
        cabins,
        engines,
        limit: data.limit
      })

      res.json(awards)
    } catch (err) {
      next(err)
    }
  })

  app.get('/api/stats', (_req, res) => {
    res.json(db.getStats())
  })

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: err.message,
        ...(err.details ? { details: err.details } : {})
      })
      return
    }
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: message })
  })

  return app
}
