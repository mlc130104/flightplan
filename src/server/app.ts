import express, { type NextFunction, type Request, type Response } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { DateTime } from 'luxon'
import { z } from 'zod'

import { AIRCRAFT, AIRLINES, CABINS } from '../config/catalog.js'
import type { FlightplanDb } from '../db/repository.js'
import { listEngineModules } from '../engines/index.js'
import type { Cabin, SearchFilterParams } from '../types.js'

export interface CreateAppOptions {
  staticDir?: string
}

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

const booleanQuerySchema = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .optional()
  .transform((v) => {
    if (v === undefined) return undefined
    if (typeof v === 'boolean') return v
    return v === 'true' || v === '1'
  })

const baseFilterQuerySchema = z
  .object({
    fromCity: iataSchema,
    toCity: iataSchema,
    startDate: dateSchema,
    endDate: dateSchema,
    date: dateSchema.optional(),
    direction: z.enum(['oneway', 'roundtrip']).default('oneway'),
    quantity: z.coerce.number().int().min(1).max(9).default(1),
    cabin: z.string().trim().optional(),
    engine: z.string().trim().optional(),
    airline: z.string().trim().optional(),
    maxStops: z.coerce.number().int().min(-1).max(5).optional(),
    showPartner: booleanQuerySchema,
    showWaitlisted: booleanQuerySchema,
    showNonSaver: booleanQuerySchema,
    showMixedCabin: booleanQuerySchema,
    staleAfterHours: z.coerce.number().int().min(1).max(8760).optional(),
    offset: z.coerce.number().int().min(0).optional(),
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

function parseCsvCodes(raw: string | undefined, label: string, pattern: RegExp): string[] | undefined {
  if (!raw) return undefined
  const items = raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
  if (items.length === 0) return undefined
  for (const item of items) {
    if (!pattern.test(item)) {
      throw new HttpError(400, `Invalid ${label}: ${item}`)
    }
  }
  return items
}

function parseSearchFilters(query: unknown): SearchFilterParams {
  const parsed = baseFilterQuerySchema.safeParse(query)
  if (!parsed.success) {
    throw new HttpError(400, 'Invalid search query parameters', parsed.error.flatten())
  }
  const data = parsed.data
  return {
    fromCity: data.fromCity,
    toCity: data.toCity,
    startDate: data.startDate,
    endDate: data.endDate,
    date: data.date,
    direction: data.direction,
    quantity: data.quantity,
    cabins: parseCsvCabins(data.cabin),
    engines: parseCsvCodes(data.engine, 'engine code', /^[A-Z0-9]{2,8}$/),
    airlines: parseCsvCodes(data.airline, 'airline code', /^[A-Z0-9]{2}$/),
    maxStops: data.maxStops,
    showPartner: data.showPartner,
    showWaitlisted: data.showWaitlisted,
    showNonSaver: data.showNonSaver,
    showMixedCabin: data.showMixedCabin,
    staleAfterHours: data.staleAfterHours,
    offset: data.offset,
    limit: data.limit
  }
}

export function validateStaticDir(staticDir: string): string {
  const resolved = path.resolve(staticDir)
  const cwd = process.cwd()
  if (resolved === cwd) {
    throw new Error('Refusing to serve workspace root as static web root')
  }
  for (const sensitive of ['.profiles', 'data', 'db']) {
    if (fs.existsSync(path.join(resolved, sensitive))) {
      throw new Error(`Refusing to serve static directory containing sensitive folder: ${sensitive}`)
    }
  }
  return resolved
}

export function createApp(db: FlightplanDb, options: CreateAppOptions = {}): express.Express {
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

  app.get('/api/calendar', (req, res, next) => {
    try {
      const filters = parseSearchFilters(req.query)
      res.json(db.getCalendarSummary(filters))
    } catch (err) {
      next(err)
    }
  })

  app.get('/api/search', (req, res, next) => {
    try {
      const filters = parseSearchFilters(req.query)
      res.json(db.searchAwardsPage(filters))
    } catch (err) {
      next(err)
    }
  })

  app.get('/api/stats', (_req, res) => {
    res.json(db.getStats())
  })

  if (options.staticDir) {
    const safeDir = validateStaticDir(options.staticDir)
    app.use(express.static(safeDir))
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res, next) => {
      const indexHtml = path.join(safeDir, 'index.html')
      if (!fs.existsSync(indexHtml)) {
        next()
        return
      }
      res.sendFile(indexHtml)
    })
  }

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
