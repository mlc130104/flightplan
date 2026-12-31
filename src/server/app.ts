import express, { type NextFunction, type Request, type Response } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { DateTime } from 'luxon'
import { z } from 'zod'

import { AIRCRAFT, AIRLINES, CABINS } from '../config/catalog.js'
import {
  importBundle,
  isFlightplanBundlePayload,
  serializeExportTransfer
} from '../core/bundleTransfer.js'
import {
  DEFAULT_EXPORT_SETTINGS,
  DEFAULT_HAR_URL_MATCH_BY_ENGINE,
  DEFAULT_SEARCH_SETTINGS
} from '../core/defaults.js'
import { importOfflineBuffer } from '../core/offlineImport.js'
import { daysBetween } from '../core/utils.js'
import { getAllMetros, searchAirportsAndMetros } from '../data/metros.js'
import type { FlightplanDb } from '../db/repository.js'
import { listEngineModules } from '../engines/index.js'
import type {
  AccountStatusSummary,
  Cabin,
  LiveJobTaskProgress,
  LiveSearchJob,
  LiveStreamEvent,
  SearchFilterParams
} from '../types.js'
import { AccountSessionManager } from './accounts.js'
import { LiveSearchQueue, MAX_SCAN_RANGE_DAYS } from './liveQueue.js'
import { SystemNotifier } from './notifier.js'

export interface CreateAppOptions {
  staticDir?: string
  accounts?: AccountSessionManager
  liveQueue?: LiveSearchQueue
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
    fromCity: iataSchema.optional(),
    toCity: iataSchema.optional(),
    fromCities: z.string().trim().optional(),
    toCities: z.string().trim().optional(),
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
    if (!val.fromCity && !val.fromCities) {
      ctx.addIssue({
        code: 'custom',
        path: ['fromCity'],
        message: 'fromCity or fromCities is required'
      })
    }
    if (!val.toCity && !val.toCities) {
      ctx.addIssue({
        code: 'custom',
        path: ['toCity'],
        message: 'toCity or toCities is required'
      })
    }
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
  const fromCities =
    parseCsvCodes(data.fromCities, 'origin airport code', /^[A-Z0-9]{3}$/)?.slice(0, 4) ??
    (data.fromCity ? [data.fromCity] : [])
  const toCities =
    parseCsvCodes(data.toCities, 'destination airport code', /^[A-Z0-9]{3}$/)?.slice(0, 4) ??
    (data.toCity ? [data.toCity] : [])
  if (fromCities.length === 0 || toCities.length === 0) {
    throw new HttpError(400, 'At least one origin and one destination IATA code are required')
  }

  return {
    fromCity: fromCities[0],
    toCity: toCities[0],
    fromCities,
    toCities,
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
  app.use('/api/transfer', express.json({ limit: '25mb' }))
  app.use(express.json())

  const accounts =
    options.accounts ??
    new AccountSessionManager({
      notifier: new SystemNotifier({ enabled: false })
    })
  const liveQueue = options.liveQueue ?? new LiveSearchQueue(db, accounts, { dataDir: null })

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true })
  })

  app.get('/api/config', (_req, res) => {
    res.json({
      engines: listEngineModules({ publicOnly: true }).map((m) => m.config.toSummary()),
      aircraft: AIRCRAFT,
      airlines: AIRLINES,
      cabins: CABINS,
      metros: getAllMetros(),
      defaults: {
        search: DEFAULT_SEARCH_SETTINGS,
        export: DEFAULT_EXPORT_SETTINGS,
        harUrlMatchByEngine: DEFAULT_HAR_URL_MATCH_BY_ENGINE
      }
    })
  })

  const airportQuerySchema = z.object({
    q: z.string().optional().default(''),
    limit: z.coerce.number().int().min(1).max(50).default(15)
  })

  app.get('/api/airports', (req, res, next) => {
    try {
      const parsed = airportQuerySchema.safeParse(req.query)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid airport query parameters', parsed.error.flatten())
      }
      res.json({
        items: searchAirportsAndMetros(parsed.data.q, parsed.data.limit)
      })
    } catch (err) {
      next(err)
    }
  })

  const ribbonQuerySchema = z
    .object({
      fromCity: iataSchema.optional(),
      toCity: iataSchema.optional(),
      fromCities: z.string().trim().optional(),
      toCities: z.string().trim().optional(),
      date: dateSchema.optional(),
      startDate: dateSchema.optional(),
      endDate: dateSchema.optional(),
      quantity: z.coerce.number().int().min(1).max(9).default(1),
      cabin: z.string().trim().optional(),
      engine: z.string().trim().optional(),
      maxStops: z.coerce.number().int().min(-1).max(5).optional(),
      showPartner: booleanQuerySchema,
      showWaitlisted: booleanQuerySchema,
      radiusDays: z.coerce.number().int().min(0).max(7).default(3),
      staleAfterHours: z.coerce.number().int().min(1).max(8760).optional()
    })
    .superRefine((val, ctx) => {
      if (!val.fromCity && !val.fromCities) {
        ctx.addIssue({ code: 'custom', path: ['fromCity'], message: 'fromCity or fromCities is required' })
      }
      if (!val.toCity && !val.toCities) {
        ctx.addIssue({ code: 'custom', path: ['toCity'], message: 'toCity or toCities is required' })
      }
      if (!val.date && !val.startDate) {
        ctx.addIssue({ code: 'custom', path: ['startDate'], message: 'date or startDate is required' })
      }
      if (val.endDate && !val.startDate) {
        ctx.addIssue({ code: 'custom', path: ['startDate'], message: 'startDate is required when endDate is set' })
      }
      if (val.startDate && val.endDate) {
        if (val.endDate < val.startDate) {
          ctx.addIssue({
            code: 'custom',
            path: ['endDate'],
            message: `endDate (${val.endDate}) must be on or after startDate (${val.startDate})`
          })
        } else if (daysBetween(val.startDate, val.endDate) + 1 > MAX_SCAN_RANGE_DAYS) {
          ctx.addIssue({
            code: 'custom',
            path: ['endDate'],
            message: `Target scan range cannot exceed ${MAX_SCAN_RANGE_DAYS} days`
          })
        }
      }
    })

  app.get('/api/ribbon', (req, res, next) => {
    try {
      const parsed = ribbonQuerySchema.safeParse(req.query)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid ribbon query parameters', parsed.error.flatten())
      }
      const data = parsed.data
      const fromCities =
        parseCsvCodes(data.fromCities, 'origin airport code', /^[A-Z0-9]{3}$/)?.slice(0, 4) ??
        (data.fromCity ? [data.fromCity] : [])
      const toCities =
        parseCsvCodes(data.toCities, 'destination airport code', /^[A-Z0-9]{3}$/)?.slice(0, 4) ??
        (data.toCity ? [data.toCity] : [])
      if (fromCities.length === 0 || toCities.length === 0) {
        throw new HttpError(400, 'At least one origin and one destination IATA code are required')
      }
      const cabins = parseCsvCabins(data.cabin)
      res.json(
        db.getSevenDayRibbon({
          fromCity: fromCities[0],
          toCity: toCities[0],
          fromCities,
          toCities,
          selectedDate: data.date ?? data.startDate,
          startDate: data.startDate,
          endDate: data.endDate ?? (data.startDate ? data.startDate : undefined),
          quantity: data.quantity,
          cabin: cabins?.[0] ?? null,
          engines: parseCsvCodes(data.engine, 'engine code', /^[A-Z0-9]{2,8}$/),
          maxStops: data.maxStops,
          showPartner: data.showPartner,
          showWaitlisted: data.showWaitlisted,
          radiusDays: data.radiusDays,
          staleAfterHours: data.staleAfterHours
        })
      )
    } catch (err) {
      next(err)
    }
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

  const engineParamSchema = z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{2,8}$/, 'Invalid engine code')
    .transform((v) => v.toUpperCase())

  app.get('/api/accounts', (_req, res) => {
    res.json({ accounts: accounts.listStatuses() })
  })

  app.post('/api/accounts/:engine/connect', async (req, res, next) => {
    try {
      const engine = engineParamSchema.parse(req.params.engine)
      const account = await accounts.connect(engine)
      res.json({ account })
    } catch (err) {
      if (err instanceof z.ZodError) {
        next(new HttpError(400, 'Invalid engine parameter', err.flatten()))
        return
      }
      if (err instanceof Error && err.message.startsWith('Unknown engine:')) {
        next(new HttpError(404, err.message))
        return
      }
      next(err)
    }
  })

  app.post('/api/accounts/:engine/resume', async (req, res, next) => {
    try {
      const engine = engineParamSchema.parse(req.params.engine)
      const account = await accounts.resume(engine)
      res.json({ account })
    } catch (err) {
      if (err instanceof z.ZodError) {
        next(new HttpError(400, 'Invalid engine parameter', err.flatten()))
        return
      }
      if (err instanceof Error && err.message.startsWith('Unknown engine:')) {
        next(new HttpError(404, err.message))
        return
      }
      next(err)
    }
  })

  app.post('/api/accounts/:engine/disconnect', async (req, res, next) => {
    try {
      const engine = engineParamSchema.parse(req.params.engine)
      const account = await accounts.disconnect(engine)
      res.json({ account })
    } catch (err) {
      if (err instanceof z.ZodError) {
        next(new HttpError(400, 'Invalid engine parameter', err.flatten()))
        return
      }
      if (err instanceof Error && err.message.startsWith('Unknown engine:')) {
        next(new HttpError(404, err.message))
        return
      }
      next(err)
    }
  })

  const enqueueJobSchema = z
    .object({
      mode: z.enum(['exact', 'step_dates', 'extra_cabin']).default('exact'),
      fromCity: iataSchema.optional(),
      toCity: iataSchema.optional(),
      fromCities: z.array(iataSchema).min(1).max(4).optional(),
      toCities: z.array(iataSchema).min(1).max(4).optional(),
      departDate: dateSchema.optional(),
      startDate: dateSchema.optional(),
      endDate: dateSchema.optional(),
      dates: z.array(dateSchema).min(1).max(MAX_SCAN_RANGE_DAYS).optional(),
      flexDays: z.coerce.number().int().min(0).max(7).optional(),
      forceRefresh: z.boolean().optional(),
      skipFreshMinutes: z.coerce.number().int().min(0).max(1440).optional(),
      cabin: z.enum(['first', 'business', 'premium', 'economy']),
      quantity: z.coerce.number().int().min(1).max(9).default(1),
      engines: z
        .array(
          z
            .string()
            .trim()
            .regex(/^[A-Za-z0-9]{2,8}$/)
            .transform((v) => v.toUpperCase())
        )
        .min(1)
        .max(10)
    })
    .superRefine((val, ctx) => {
      const origs = val.fromCities ?? (val.fromCity ? [val.fromCity] : [])
      const dests = val.toCities ?? (val.toCity ? [val.toCity] : [])
      if (origs.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['fromCity'],
          message: 'At least one origin is required'
        })
      }
      if (dests.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['toCity'],
          message: 'At least one destination is required'
        })
      }
      if (origs.length > 0 && dests.length > 0 && origs.every((o) => dests.length === 1 && dests[0] === o)) {
        ctx.addIssue({
          code: 'custom',
          path: ['toCity'],
          message: 'Origin and destination cannot be identical'
        })
      }
      if (!val.departDate && !val.startDate) {
        ctx.addIssue({
          code: 'custom',
          path: ['startDate'],
          message: 'startDate or departDate is required'
        })
      }
      if (val.endDate && !val.startDate) {
        ctx.addIssue({
          code: 'custom',
          path: ['startDate'],
          message: 'startDate is required when endDate is provided'
        })
      }
      if (val.startDate && val.endDate) {
        if (val.endDate < val.startDate) {
          ctx.addIssue({
            code: 'custom',
            path: ['endDate'],
            message: `endDate (${val.endDate}) must be on or after startDate (${val.startDate})`
          })
        } else if (daysBetween(val.startDate, val.endDate) + 1 > MAX_SCAN_RANGE_DAYS) {
          ctx.addIssue({
            code: 'custom',
            path: ['endDate'],
            message: `Target scan range cannot exceed ${MAX_SCAN_RANGE_DAYS} days`
          })
        }
      }
    })

  app.get('/api/live/jobs', (_req, res) => {
    res.json({ jobs: liveQueue.listJobs(false) })
  })

  app.post('/api/live/jobs/preview', (req, res, next) => {
    try {
      const parsed = enqueueJobSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid live job preview payload', parsed.error.flatten())
      }
      res.json({ plan: liveQueue.previewPlan(parsed.data) })
    } catch (err) {
      next(err)
    }
  })

  app.post('/api/live/jobs', (req, res, next) => {
    try {
      const parsed = enqueueJobSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid live job request payload', parsed.error.flatten())
      }
      const job = liveQueue.enqueue(parsed.data)
      res.status(202).json({ job })
    } catch (err) {
      next(err)
    }
  })

  app.post('/api/live/jobs/:id/continue', (req, res, next) => {
    try {
      const job = liveQueue.continueJob(String(req.params.id))
      if (!job) {
        throw new HttpError(404, `Live job not found: ${req.params.id}`)
      }
      res.json({ job })
    } catch (err) {
      next(err)
    }
  })

  app.post('/api/live/jobs/:id/cancel', (req, res, next) => {
    try {
      const job = liveQueue.cancelJob(String(req.params.id))
      if (!job) {
        throw new HttpError(404, `Live job not found: ${req.params.id}`)
      }
      res.json({ job })
    } catch (err) {
      next(err)
    }
  })

  const scratchpadUpsertSchema = z.object({
    pinKey: z.string().trim().min(3).max(240),
    role: z.enum(['primary', 'backup']).optional(),
    engine: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9]{2,8}$/)
      .transform((v) => v.toUpperCase()),
    cabin: z.enum(['first', 'business', 'premium', 'economy']),
    flightDate: dateSchema,
    fromCity: iataSchema,
    toCity: iataSchema,
    departure: z.string().trim().min(1).max(16),
    arrival: z.string().trim().min(1).max(16),
    duration: z.number().int().nullable().optional(),
    stops: z.number().int().min(0).max(10).optional(),
    totalLagDays: z.number().int().min(-3).max(10).optional(),
    flightDesignators: z.string().trim().min(1).max(120),
    carrierLabel: z.string().trim().min(1).max(160),
    aircraftLabel: z.string().trim().max(160).nullable().optional(),
    physicalFlightKey: z.string().trim().min(3).max(240),
    snapshotMileage: z.number().int().min(0).nullable().optional(),
    snapshotFees: z.string().trim().max(64).nullable().optional(),
    snapshotCashAmount: z.number().min(0).nullable().optional(),
    snapshotCashCurrency: z.string().trim().max(8).nullable().optional(),
    snapshotSeatsKnown: z.number().int().min(0).nullable().optional(),
    snapshotSeatsExact: z.union([z.boolean(), z.number().int()]).optional(),
    snapshotStatus: z.enum(['open', 'waitlisted']).optional(),
    snapshotMixed: z.union([z.boolean(), z.number().int()]).optional(),
    snapshotLongestCabin: z.enum(['first', 'business', 'premium', 'economy']).nullable().optional(),
    pinnedCapturedAt: z.string().trim().max(64).nullable().optional()
  })

  const scratchpadPatchSchema = z.object({
    role: z.enum(['primary', 'backup'])
  })

  app.get('/api/scratchpad', (_req, res) => {
    res.json({ items: db.listScratchpadItems() })
  })

  app.post('/api/scratchpad', (req, res, next) => {
    try {
      const parsed = scratchpadUpsertSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid scratchpad payload', parsed.error.flatten())
      }
      const item = db.upsertScratchpadItem(parsed.data)
      res.status(201).json({ item })
    } catch (err) {
      next(err)
    }
  })

  app.patch('/api/scratchpad/:id', (req, res, next) => {
    try {
      const id = Number.parseInt(String(req.params.id), 10)
      if (!Number.isFinite(id) || id <= 0) {
        throw new HttpError(400, 'Invalid scratchpad item id')
      }
      const parsed = scratchpadPatchSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid scratchpad update payload', parsed.error.flatten())
      }
      const item = db.updateScratchpadItemRole(id, parsed.data.role)
      if (!item) {
        throw new HttpError(404, `Scratchpad item not found: ${id}`)
      }
      res.json({ item })
    } catch (err) {
      next(err)
    }
  })

  app.delete('/api/scratchpad/:id', (req, res, next) => {
    try {
      const id = Number.parseInt(String(req.params.id), 10)
      if (!Number.isFinite(id) || id <= 0) {
        throw new HttpError(400, 'Invalid scratchpad item id')
      }
      const deleted = db.deleteScratchpadItem(id)
      if (!deleted) {
        throw new HttpError(404, `Scratchpad item not found: ${id}`)
      }
      res.json({ deleted: true })
    } catch (err) {
      next(err)
    }
  })

  app.delete('/api/scratchpad', (req, res, next) => {
    try {
      const pinKey = typeof req.query.pinKey === 'string' ? req.query.pinKey.trim() : ''
      if (pinKey) {
        const deleted = db.deleteScratchpadItemByPinKey(pinKey)
        res.json({ deleted })
        return
      }
      const cleared = db.clearScratchpad()
      res.json({ cleared })
    } catch (err) {
      next(err)
    }
  })

  const exportQuerySchema = z.object({
    format: z.enum(['json', 'csv']).default(DEFAULT_EXPORT_SETTINGS.format),
    engine: z.string().trim().optional(),
    fromCity: iataSchema.optional(),
    toCity: iataSchema.optional(),
    fromCities: z.string().trim().optional(),
    toCities: z.string().trim().optional(),
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
    cabin: z.string().trim().optional(),
    includeWaitlisted: booleanQuerySchema,
    includeScratchpad: booleanQuerySchema,
    gzip: booleanQuerySchema,
    exportedAt: z.string().trim().optional()
  })

  app.get('/api/transfer/export', (req, res, next) => {
    try {
      const parsed = exportQuerySchema.safeParse(req.query)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid export parameters', parsed.error.flatten())
      }
      const d = parsed.data
      if (d.startDate && d.endDate && d.endDate < d.startDate) {
        throw new HttpError(400, `endDate (${d.endDate}) must be on or after startDate (${d.startDate})`)
      }

      const fromCities =
        parseCsvCodes(d.fromCities, 'origin airport code', /^[A-Z0-9]{3}$/) ??
        (d.fromCity ? [d.fromCity] : undefined)
      const toCities =
        parseCsvCodes(d.toCities, 'destination airport code', /^[A-Z0-9]{3}$/) ??
        (d.toCity ? [d.toCity] : undefined)

      const transfer = serializeExportTransfer(db, {
        format: d.format,
        engines: parseCsvCodes(d.engine, 'engine code', /^[A-Z0-9]{2,8}$/),
        fromCities,
        toCities,
        startDate: d.startDate,
        endDate: d.endDate,
        cabins: parseCsvCabins(d.cabin),
        includeWaitlisted: d.includeWaitlisted ?? DEFAULT_EXPORT_SETTINGS.includeWaitlisted,
        includeScratchpad: d.includeScratchpad ?? DEFAULT_EXPORT_SETTINGS.includeScratchpad,
        gzip: d.gzip ?? DEFAULT_EXPORT_SETTINGS.gzip,
        exportedAt: d.exportedAt
      })

      res.setHeader('Content-Type', transfer.contentType)
      res.setHeader('Content-Disposition', `attachment; filename="${transfer.filename}"`)
      res.setHeader('X-Flightplan-Export-Awards', String(transfer.stats.awards))
      res.setHeader('X-Flightplan-Export-Offers', String(transfer.stats.offers))
      res.setHeader('X-Flightplan-Export-Scratchpad', String(transfer.stats.scratchpad))
      res.send(transfer.buffer)
    } catch (err) {
      next(err)
    }
  })

  const importBundleBodySchema = z.object({
    bundle: z.unknown().optional(),
    contentBase64: z.string().min(1).optional()
  })

  app.post('/api/transfer/import-bundle', (req, res, next) => {
    try {
      let summary
      if (isFlightplanBundlePayload(req.body)) {
        summary = importBundle(db, req.body)
      } else {
        const parsed = importBundleBodySchema.safeParse(req.body)
        if (!parsed.success) {
          throw new HttpError(400, 'Invalid import-bundle payload', parsed.error.flatten())
        }
        if (parsed.data.contentBase64) {
          const buf = Buffer.from(parsed.data.contentBase64, 'base64')
          summary = importBundle(db, buf)
        } else if (parsed.data.bundle !== undefined) {
          summary = importBundle(db, parsed.data.bundle)
        } else {
          throw new HttpError(400, 'Expected a flightplan-bundle/v1 JSON object or contentBase64')
        }
      }
      res.status(201).json({ kind: 'bundle', summary })
    } catch (err) {
      if (err instanceof Error && /Invalid Flightplan bundle|Unexpected token|JSON/i.test(err.message)) {
        next(new HttpError(400, err.message))
        return
      }
      next(err)
    }
  })

  const importCaptureBodySchema = z.object({
    engine: engineParamSchema,
    fromCity: iataSchema,
    toCity: iataSchema,
    departDate: dateSchema,
    returnDate: dateSchema.nullable().optional(),
    cabin: z.enum(['first', 'business', 'premium', 'economy']).nullable().optional(),
    quantity: z.coerce.number().int().min(1).max(9).default(DEFAULT_SEARCH_SETTINGS.quantity),
    partners: z.boolean().default(DEFAULT_SEARCH_SETTINGS.partners),
    filename: z.string().trim().max(240).optional(),
    urlMatch: z.string().trim().max(240).optional(),
    contentBase64: z.string().min(1)
  })

  app.post('/api/transfer/import-capture', async (req, res, next) => {
    try {
      const parsed = importCaptureBodySchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid import-capture payload', parsed.error.flatten())
      }
      const data = parsed.data
      const buffer = Buffer.from(data.contentBase64, 'base64')
      const summary = await importOfflineBuffer(db, {
        engine: data.engine,
        fromCity: data.fromCity,
        toCity: data.toCity,
        departDate: data.departDate,
        returnDate: data.returnDate ?? null,
        cabin: data.cabin ?? null,
        quantity: data.quantity,
        partners: data.partners,
        filename: data.filename,
        urlMatch: data.urlMatch,
        buffer
      })
      res.status(201).json({ kind: 'capture', summary })
    } catch (err) {
      if (err instanceof Error) {
        next(new HttpError(400, err.message))
        return
      }
      next(err)
    }
  })

  app.get('/api/live/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()

    const sendEvent = (event: LiveStreamEvent) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    }

    sendEvent({
      type: 'snapshot',
      accounts: accounts.listStatuses(),
      activeJobs: liveQueue.listJobs(true)
    })

    const onAccountUpdated = (account: AccountStatusSummary) => {
      sendEvent({ type: 'account.updated', account })
    }
    const onAccountAttention = (payload: {
      account: AccountStatusSummary
      title: string
      message: string
    }) => {
      sendEvent({
        type: 'account.attention',
        account: payload.account,
        title: payload.title,
        message: payload.message
      })
    }
    const onJobUpdated = (job: LiveSearchJob) => {
      sendEvent({ type: 'job.updated', job })
    }
    const onJobTaskDone = (payload: {
      job: LiveSearchJob
      task: LiveJobTaskProgress
    }) => {
      sendEvent({
        type: 'job.task_done',
        job: payload.job,
        task: payload.task
      })
    }

    accounts.on('account.updated', onAccountUpdated)
    accounts.on('account.attention', onAccountAttention)
    liveQueue.on('job.updated', onJobUpdated)
    liveQueue.on('job.task_done', onJobTaskDone)

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n')
    }, 15_000)
    heartbeat.unref?.()

    req.on('close', () => {
      clearInterval(heartbeat)
      accounts.off('account.updated', onAccountUpdated)
      accounts.off('account.attention', onAccountAttention)
      liveQueue.off('job.updated', onJobUpdated)
      liveQueue.off('job.task_done', onJobTaskDone)
    })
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
