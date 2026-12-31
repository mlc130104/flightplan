import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import path from 'node:path'

import { DEFAULT_SEARCH_SETTINGS } from '../core/defaults.js'
import { Query } from '../core/Query.js'
import { addDays, daysBetween } from '../core/utils.js'
import { resolveLiveTargetsForEngine } from '../data/metros.js'
import { ingestParsedAwards, saveResultsRequest } from '../db/ingest.js'
import type { FlightplanDb } from '../db/repository.js'
import { getEngineModule } from '../engines/registry.js'
import type {
  Cabin,
  LiveBatchPlanPreview,
  LiveEnginePlanPreview,
  LiveJobMode,
  LiveJobStatus,
  LiveJobTaskProgress,
  LiveSearchJob
} from '../types.js'
import type { AccountSessionManager } from './accounts.js'

export const LIVE_BATCH_CONFIRM_THRESHOLD = 15
export const MAX_SCAN_RANGE_DAYS = 31
export const DEFAULT_SKIP_FRESH_MINUTES = DEFAULT_SEARCH_SETTINGS.freshnessTtlMinutes

export interface EnqueueLiveJobInput {
  mode?: LiveJobMode
  fromCity?: string
  toCity?: string
  fromCities?: string[]
  toCities?: string[]
  departDate?: string
  startDate?: string
  endDate?: string
  dates?: string[]
  flexDays?: number
  forceRefresh?: boolean
  skipFreshMinutes?: number
  cabin: Cabin
  quantity: number
  engines: string[]
}

export interface LiveSearchQueueOptions {
  dataDir?: string | null
  maxRetainedJobs?: number
}

interface InternalQueueItem {
  jobId: string
  taskIndex: number
}

interface CandidateCell {
  fromTarget: string
  toTarget: string
  pairIndex: number
  departDate: string
  anchorDistance: number
}

function cloneJob(job: LiveSearchJob): LiveSearchJob {
  return {
    ...job,
    fromCities: job.fromCities ? [...job.fromCities] : undefined,
    toCities: job.toCities ? [...job.toCities] : undefined,
    dates: [...job.dates],
    requestedEngines: [...job.requestedEngines],
    tasks: job.tasks.map((t) => ({ ...t }))
  }
}

function normalizeCityArray(primary?: string, list?: readonly string[]): string[] {
  const raw = list && list.length > 0 ? list : primary ? [primary] : []
  const out: string[] = []
  for (const item of raw) {
    const upper = item.trim().toUpperCase()
    if (upper && !out.includes(upper)) {
      out.push(upper)
    }
  }
  return out.slice(0, 4)
}

interface ResolvedScanWindow {
  dates: string[]
  startDate: string
  endDate: string
  anchorDate: string
  flexDays: number
  chronologicalPriority: boolean
}

function buildScanWindow(input: {
  departDate?: string
  startDate?: string
  endDate?: string
  dates?: readonly string[]
  flexDays?: number
}): ResolvedScanWindow {
  if (input.dates && input.dates.length > 0) {
    const unique = [...new Set(input.dates.map((d) => d.trim()).filter(Boolean))].slice(
      0,
      MAX_SCAN_RANGE_DAYS
    )
    const sorted = [...unique].sort((a, b) => a.localeCompare(b))
    const startDate = input.startDate?.trim() || sorted[0]
    const endDate = input.endDate?.trim() || sorted[sorted.length - 1]
    const anchorDate = input.departDate?.trim() || startDate
    const flex = Math.min(7, Math.max(0, Math.trunc(input.flexDays ?? 0)))
    return {
      dates: unique,
      startDate,
      endDate,
      anchorDate,
      flexDays: flex,
      chronologicalPriority: flex === 0
    }
  }

  if (input.startDate) {
    const startDate = input.startDate.trim()
    const rawEnd = (input.endDate ?? input.startDate).trim()
    const clampedSpan = Math.min(MAX_SCAN_RANGE_DAYS - 1, Math.max(0, daysBetween(startDate, rawEnd)))
    const dates: string[] = []
    for (let i = 0; i <= clampedSpan; i++) {
      dates.push(addDays(startDate, i))
    }
    const endDate = dates[dates.length - 1]
    return {
      dates,
      startDate,
      endDate,
      anchorDate: input.departDate?.trim() || startDate,
      flexDays: 0,
      chronologicalPriority: true
    }
  }

  const anchorDate = (input.departDate ?? '').trim()
  const flex = Math.min(7, Math.max(0, Math.trunc(input.flexDays ?? 0)))
  const dates: string[] = []
  for (let offset = -flex; offset <= flex; offset++) {
    dates.push(addDays(anchorDate, offset))
  }
  return {
    dates,
    startDate: dates[0],
    endDate: dates[dates.length - 1],
    anchorDate,
    flexDays: flex,
    chronologicalPriority: flex === 0
  }
}

export class LiveSearchQueue extends EventEmitter {
  private readonly jobs = new Map<string, LiveSearchJob>()
  private readonly jobOrder: string[] = []
  private readonly perEngineQueues = new Map<string, InternalQueueItem[]>()
  private readonly runningWorkers = new Set<string>()
  private readonly dataDir: string | null
  private readonly maxRetainedJobs: number

  constructor(
    private readonly db: FlightplanDb,
    private readonly accounts: AccountSessionManager,
    options: LiveSearchQueueOptions = {}
  ) {
    super()
    this.dataDir = options.dataDir === undefined ? path.resolve('data', 'live') : options.dataDir
    this.maxRetainedJobs = options.maxRetainedJobs ?? 40
  }

  listJobs(activeOnly = false): LiveSearchJob[] {
    const items = this.jobOrder
      .map((id) => this.jobs.get(id))
      .filter((j): j is LiveSearchJob => Boolean(j))
      .reverse()

    if (!activeOnly) {
      return items.map(cloneJob)
    }
    return items
      .filter(
        (j) =>
          j.status === 'queued' ||
          j.status === 'running' ||
          j.status === 'paused_cooldown'
      )
      .map(cloneJob)
  }

  getJob(jobId: string): LiveSearchJob | undefined {
    const job = this.jobs.get(jobId)
    return job ? cloneJob(job) : undefined
  }

  private planEngineTasks(params: {
    engine: string
    fromCities: string[]
    toCities: string[]
    anchorDate: string
    dates: string[]
    chronologicalPriority: boolean
    cabin: Cabin
    forceRefresh: boolean
    skipFreshMinutes: number
    nowIso: string
  }): {
    preview: LiveEnginePlanPreview
    tasks: LiveJobTaskProgress[]
  } {
    const engine = params.engine.trim().toUpperCase()
    let supportedMetros: Readonly<Record<string, readonly string[]>> = {}
    try {
      supportedMetros = getEngineModule(engine).config.supportedMetros
    } catch {
      supportedMetros = {}
    }

    const origRes = resolveLiveTargetsForEngine(params.fromCities, supportedMetros)
    const destRes = resolveLiveTargetsForEngine(params.toCities, supportedMetros)

    const pairs: Array<{ fromTarget: string; toTarget: string; pairIndex: number }> = []
    let pIdx = 0
    for (const o of origRes.liveTargets) {
      for (const d of destRes.liveTargets) {
        if (o === d) continue
        pairs.push({ fromTarget: o, toTarget: d, pairIndex: pIdx++ })
      }
    }

    const eligibility = this.accounts.isEligibleForLiveSearch(engine)
    let quotaRemaining = 0
    let quotaLimit = 0
    try {
      const status = this.accounts.getStatus(engine)
      quotaRemaining = Math.max(0, status.quota.remaining)
      quotaLimit = status.quota.limit
    } catch {
      quotaRemaining = 0
      quotaLimit = 0
    }

    const tasks: LiveJobTaskProgress[] = []
    const uncachedCandidates: CandidateCell[] = []
    let skippedFreshCached = 0
    const totalCandidateCells = pairs.length * params.dates.length

    for (const pair of pairs) {
      for (const date of params.dates) {
        if (!eligibility.ok) {
          tasks.push({
            engine,
            fromCity: pair.fromTarget,
            toCity: pair.toTarget,
            departDate: date,
            cabin: params.cabin,
            status: 'skipped',
            skippedReason: eligibility.reason ?? `${engine} not ready`,
            startedAt: params.nowIso,
            finishedAt: params.nowIso
          })
          continue
        }

        const isFresh =
          !params.forceRefresh &&
          params.skipFreshMinutes > 0 &&
          this.db.hasRecentSuccessfulCheck({
            engine,
            fromCity: pair.fromTarget,
            toCity: pair.toTarget,
            departDate: date,
            withinMinutes: params.skipFreshMinutes
          })

        if (isFresh) {
          skippedFreshCached += 1
          tasks.push({
            engine,
            fromCity: pair.fromTarget,
            toCity: pair.toTarget,
            departDate: date,
            cabin: params.cabin,
            status: 'skipped',
            skippedReason: `Cached < ${params.skipFreshMinutes}m ago`,
            startedAt: params.nowIso,
            finishedAt: params.nowIso
          })
          continue
        }

        uncachedCandidates.push({
          fromTarget: pair.fromTarget,
          toTarget: pair.toTarget,
          pairIndex: pair.pairIndex,
          departDate: date,
          anchorDistance: Math.abs(daysBetween(params.anchorDate, date))
        })
      }
    }

    let willRunNow = 0
    let willPauseForCooldown = 0

    if (eligibility.ok && uncachedCandidates.length > 0) {
      // 1. Prioritize primary O/D pairs; in Target Scan Range mode allocate strictly chronologically
      // (`startDate -> endDate`), while preserving anchor-distance priority for legacy `flexDays > 0`.
      const byPriority = [...uncachedCandidates].sort((a, b) => {
        if (a.pairIndex !== b.pairIndex) return a.pairIndex - b.pairIndex
        if (!params.chronologicalPriority && a.anchorDistance !== b.anchorDistance) {
          return a.anchorDistance - b.anchorDistance
        }
        return a.departDate.localeCompare(b.departDate)
      })

      const runSet = byPriority.slice(0, quotaRemaining)
      const pausedSet = byPriority.slice(quotaRemaining)
      willRunNow = runSet.length
      willPauseForCooldown = pausedSet.length

      // 2. Within the active burst, sort chronologically per O/D pair so CX upsell, AS ribbon, BA TabSelection, and NH +-1d arrow step sequentially!
      runSet.sort((a, b) => {
        if (a.pairIndex !== b.pairIndex) return a.pairIndex - b.pairIndex
        return a.departDate.localeCompare(b.departDate)
      })

      pausedSet.sort((a, b) => {
        if (a.pairIndex !== b.pairIndex) return a.pairIndex - b.pairIndex
        if (!params.chronologicalPriority && a.anchorDistance !== b.anchorDistance) {
          return a.anchorDistance - b.anchorDistance
        }
        return a.departDate.localeCompare(b.departDate)
      })

      for (const cell of runSet) {
        tasks.push({
          engine,
          fromCity: cell.fromTarget,
          toCity: cell.toTarget,
          departDate: cell.departDate,
          cabin: params.cabin,
          status: 'queued'
        })
      }

      for (const cell of pausedSet) {
        tasks.push({
          engine,
          fromCity: cell.fromTarget,
          toCity: cell.toTarget,
          departDate: cell.departDate,
          cabin: params.cabin,
          status: 'paused_cooldown',
          skippedReason: `Paused at ${engine} burst limit — click Continue Remaining after cooldown`
        })
      }
    }

    const preview: LiveEnginePlanPreview = {
      engine,
      eligible: eligibility.ok,
      ineligibleReason: eligibility.ok ? null : (eligibility.reason ?? `${engine} not ready`),
      liveOrigins: origRes.liveTargets,
      liveDestinations: destRes.liveTargets,
      compressedMetros: [...new Set([...origRes.compressedMetros, ...destRes.compressedMetros])],
      expandedMetros: [...new Set([...origRes.expandedMetros, ...destRes.expandedMetros])],
      totalCandidateCells,
      skippedFreshCached,
      willRunNow,
      willPauseForCooldown,
      quotaRemaining,
      quotaLimit
    }

    return { preview, tasks }
  }

  previewPlan(input: EnqueueLiveJobInput): LiveBatchPlanPreview {
    const fromCities = normalizeCityArray(input.fromCity, input.fromCities)
    const toCities = normalizeCityArray(input.toCity, input.toCities)
    const scanWindow = buildScanWindow(input)
    const forceRefresh = Boolean(input.forceRefresh)
    const skipFreshMinutes = forceRefresh
      ? 0
      : (input.skipFreshMinutes ?? DEFAULT_SKIP_FRESH_MINUTES)
    const uniqueEngines = [...new Set(input.engines.map((e) => e.trim().toUpperCase()))]
    const nowIso = new Date().toISOString()

    const engines = uniqueEngines.map(
      (engine) =>
        this.planEngineTasks({
          engine,
          fromCities,
          toCities,
          anchorDate: scanWindow.anchorDate,
          dates: scanWindow.dates,
          chronologicalPriority: scanWindow.chronologicalPriority,
          cabin: input.cabin,
          forceRefresh,
          skipFreshMinutes,
          nowIso
        }).preview
    )

    const maxQueriesForSingleEngine = engines.reduce((max, e) => {
      if (!e.eligible) return max
      return Math.max(max, e.willRunNow + e.willPauseForCooldown)
    }, 0)

    return {
      fromCities,
      toCities,
      departDate: scanWindow.anchorDate,
      startDate: scanWindow.startDate,
      endDate: scanWindow.endDate,
      dates: scanWindow.dates,
      flexDays: scanWindow.flexDays,
      forceRefresh,
      maxQueriesForSingleEngine,
      requiresConfirmation: maxQueriesForSingleEngine > LIVE_BATCH_CONFIRM_THRESHOLD,
      engines
    }
  }

  enqueue(input: EnqueueLiveJobInput): LiveSearchJob {
    const mode: LiveJobMode = input.mode ?? 'exact'
    const fromCities = normalizeCityArray(input.fromCity, input.fromCities)
    const toCities = normalizeCityArray(input.toCity, input.toCities)
    const fromCity = fromCities[0] ?? (input.fromCity ?? '').trim().toUpperCase()
    const toCity = toCities[0] ?? (input.toCity ?? '').trim().toUpperCase()
    const scanWindow = buildScanWindow(input)
    const uniqueDates = scanWindow.dates
    // Backwards-compatible default: explicit `exact` single-date clicks refresh unless `skipFreshMinutes` or multi-day / multi-O/D delta mode is used;
    // when `forceRefresh` is explicitly passed as `false`, honor delta skipping even on single-date searches.
    const forceRefresh =
      input.forceRefresh !== undefined
        ? input.forceRefresh
        : input.skipFreshMinutes === undefined &&
          fromCities.length === 1 &&
          toCities.length === 1 &&
          uniqueDates.length === 1 &&
          mode !== 'step_dates'
    const skipFreshMinutes = forceRefresh
      ? 0
      : (input.skipFreshMinutes ?? DEFAULT_SKIP_FRESH_MINUTES)
    const uniqueEngines = [...new Set(input.engines.map((e) => e.trim().toUpperCase()))]

    const now = new Date().toISOString()
    const jobId = `job_${crypto.randomUUID().slice(0, 8)}`
    const tasks: LiveJobTaskProgress[] = []

    for (const engine of uniqueEngines) {
      const planned = this.planEngineTasks({
        engine,
        fromCities,
        toCities,
        anchorDate: scanWindow.anchorDate,
        dates: uniqueDates,
        chronologicalPriority: scanWindow.chronologicalPriority,
        cabin: input.cabin,
        forceRefresh,
        skipFreshMinutes,
        nowIso: now
      })
      tasks.push(...planned.tasks)
    }

    const job: LiveSearchJob = {
      id: jobId,
      mode,
      fromCity,
      toCity,
      fromCities,
      toCities,
      departDate: scanWindow.anchorDate,
      startDate: scanWindow.startDate,
      endDate: scanWindow.endDate,
      dates: uniqueDates,
      flexDays: scanWindow.flexDays,
      forceRefresh,
      cabin: input.cabin,
      quantity: input.quantity,
      requestedEngines: uniqueEngines,
      status: this.computeJobStatus(tasks),
      createdAt: now,
      updatedAt: now,
      tasks
    }

    this.jobs.set(jobId, job)
    this.jobOrder.push(jobId)
    while (this.jobOrder.length > this.maxRetainedJobs) {
      const oldestId = this.jobOrder.shift()!
      const oldest = this.jobs.get(oldestId)
      if (
        oldest &&
        oldest.status !== 'queued' &&
        oldest.status !== 'running' &&
        oldest.status !== 'paused_cooldown'
      ) {
        this.jobs.delete(oldestId)
      } else {
        this.jobOrder.unshift(oldestId)
        break
      }
    }

    this.emit('job.updated', cloneJob(job))
    this.enqueueRunnableTasks(jobId, tasks)

    return cloneJob(job)
  }

  /**
   * Manually resumes `paused_cooldown` tasks on a job up to each engine's refreshed burst budget.
   */
  continueJob(jobId: string): LiveSearchJob | undefined {
    const job = this.jobs.get(jobId)
    if (!job) return undefined

    const byEngine = new Map<string, number[]>()
    job.tasks.forEach((task, idx) => {
      if (task.status === 'paused_cooldown') {
        const list = byEngine.get(task.engine) ?? []
        list.push(idx)
        byEngine.set(task.engine, list)
      }
    })

    if (byEngine.size === 0) {
      return cloneJob(job)
    }

    let promotedAny = false
    const enginesToKick = new Set<string>()

    for (const [engine, indices] of byEngine.entries()) {
      const eligibility = this.accounts.isEligibleForLiveSearch(engine)
      if (!eligibility.ok) continue

      let remaining = 0
      try {
        remaining = Math.max(0, this.accounts.getStatus(engine).quota.remaining)
      } catch {
        remaining = 0
      }
      if (remaining <= 0) continue

      const toPromote = indices.slice(0, remaining)
      // Sort promoted tasks chronologically within each O/D pair for sequential stepping
      toPromote.sort((idxA, idxB) => {
        const a = job.tasks[idxA]
        const b = job.tasks[idxB]
        const pairA = `${a.fromCity ?? job.fromCity}-${a.toCity ?? job.toCity}`
        const pairB = `${b.fromCity ?? job.fromCity}-${b.toCity ?? job.toCity}`
        if (pairA !== pairB) return pairA.localeCompare(pairB)
        return a.departDate.localeCompare(b.departDate)
      })

      let q = this.perEngineQueues.get(engine)
      if (!q) {
        q = []
        this.perEngineQueues.set(engine, q)
      }

      for (const taskIndex of toPromote) {
        const t = job.tasks[taskIndex]
        t.status = 'queued'
        t.skippedReason = null
        q.push({ jobId, taskIndex })
        promotedAny = true
        enginesToKick.add(engine)
      }
    }

    if (promotedAny) {
      job.status = this.computeJobStatus(job.tasks)
      job.updatedAt = new Date().toISOString()
      this.emit('job.updated', cloneJob(job))
      for (const engine of enginesToKick) {
        void this.pumpEngineWorker(engine)
      }
    }

    return cloneJob(job)
  }

  private enqueueRunnableTasks(jobId: string, tasks: readonly LiveJobTaskProgress[]): void {
    const enginesToKick = new Set<string>()
    tasks.forEach((task, taskIndex) => {
      if (task.status === 'queued') {
        let q = this.perEngineQueues.get(task.engine)
        if (!q) {
          q = []
          this.perEngineQueues.set(task.engine, q)
        }
        q.push({ jobId, taskIndex })
        enginesToKick.add(task.engine)
      }
    })

    for (const engine of enginesToKick) {
      void this.pumpEngineWorker(engine)
    }
  }

  cancelJob(jobId: string): LiveSearchJob | undefined {
    const job = this.jobs.get(jobId)
    if (!job) return undefined

    let mutated = false
    const now = new Date().toISOString()
    for (const task of job.tasks) {
      if (task.status === 'queued' || task.status === 'paused_cooldown') {
        task.status = 'cancelled'
        task.finishedAt = now
        mutated = true
      }
    }

    if (mutated) {
      for (const [engine, queue] of this.perEngineQueues.entries()) {
        this.perEngineQueues.set(
          engine,
          queue.filter((item) => item.jobId !== jobId)
        )
      }
      job.status = this.computeJobStatus(job.tasks)
      job.updatedAt = now
      this.emit('job.updated', cloneJob(job))
    }

    return cloneJob(job)
  }

  private async pumpEngineWorker(engine: string): Promise<void> {
    if (this.runningWorkers.has(engine)) return
    this.runningWorkers.add(engine)

    try {
      while (true) {
        const queue = this.perEngineQueues.get(engine)
        const nextItem = queue?.shift()
        if (!nextItem) break

        const job = this.jobs.get(nextItem.jobId)
        if (!job) continue
        const task = job.tasks[nextItem.taskIndex]
        if (!task || task.status !== 'queued') continue

        // Re-check eligibility right before execution in case an earlier step hit CAPTCHA/cooldown
        const eligibility = this.accounts.isEligibleForLiveSearch(engine)
        if (!eligibility.ok) {
          const skipTime = new Date().toISOString()
          let isCooldown = false
          try {
            const acc = this.accounts.getStatus(engine)
            isCooldown = acc.attentionReason === 'cooldown' || acc.quota.remaining <= 0
          } catch {
            isCooldown = false
          }

          if (isCooldown) {
            task.status = 'paused_cooldown'
            task.skippedReason =
              eligibility.reason ??
              `Paused at ${engine} burst limit — click Continue Remaining after cooldown`
          } else {
            task.status = 'skipped'
            task.skippedReason = eligibility.reason ?? `${engine} paused`
            task.finishedAt = skipTime
          }
          job.status = this.computeJobStatus(job.tasks)
          job.updatedAt = skipTime
          this.emit('job.updated', cloneJob(job))
          continue
        }

        const startIso = new Date().toISOString()
        task.status = 'running'
        task.startedAt = startIso
        job.status = this.computeJobStatus(job.tasks)
        job.updatedAt = startIso
        this.emit('job.updated', cloneJob(job))

        const taskFrom = task.fromCity ?? job.fromCity
        const taskTo = task.toCity ?? job.toCity

        try {
          const engineAssetDir = this.dataDir
            ? path.join(this.dataDir, engine.toLowerCase())
            : undefined
          const query = new Query({
            partners: true,
            fromCity: taskFrom,
            toCity: taskTo,
            departDate: task.departDate,
            cabin: task.cabin,
            quantity: job.quantity,
            json: engineAssetDir ? { path: engineAssetDir, gzip: true } : undefined,
            html: engineAssetDir ? { path: engineAssetDir, gzip: true } : undefined,
            screenshot: { enabled: false }
          })

          const results = await this.accounts.executeSearch(engine, query)
          const capturedAt = new Date().toISOString()

          if (!results.ok) {
            const errMsg = results.error?.message ?? `${engine} live search failed`
            const failedReqId = saveResultsRequest(this.db, results, {
              source: 'search',
              capturedAt
            })
            task.status = 'failed'
            task.requestId = failedReqId
            task.errorMessage = errMsg
            task.finishedAt = capturedAt
          } else {
            const awards = results.awards
            const reqId = saveResultsRequest(this.db, results, {
              source: 'search',
              capturedAt
            })
            let parserVersion: string | null = null
            try {
              parserVersion = getEngineModule(engine).config.parserVersion
            } catch {
              parserVersion = null
            }
            const insertedIds = ingestParsedAwards(this.db, reqId, awards, {
              parserVersion,
              requestFromCity: taskFrom,
              requestToCity: taskTo,
              capturedAt
            })

            task.status = 'done'
            task.requestId = reqId
            task.awardsIngested = insertedIds.length
            task.offersIngested = awards.filter((a) => a.flight !== null).length
            task.finishedAt = capturedAt
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          task.status = 'failed'
          task.errorMessage = msg
          task.finishedAt = new Date().toISOString()
        }

        job.status = this.computeJobStatus(job.tasks)
        job.updatedAt = new Date().toISOString()
        const snapshot = cloneJob(job)
        this.emit('job.task_done', { job: snapshot, task: { ...task } })
        this.emit('job.updated', snapshot)
      }
    } finally {
      this.runningWorkers.delete(engine)
    }
  }

  private computeJobStatus(tasks: readonly LiveJobTaskProgress[]): LiveJobStatus {
    if (tasks.some((t) => t.status === 'running')) return 'running'
    if (tasks.some((t) => t.status === 'queued')) return 'queued'
    if (tasks.some((t) => t.status === 'paused_cooldown')) return 'paused_cooldown'

    const doneCount = tasks.filter((t) => t.status === 'done').length
    const failedCount = tasks.filter((t) => t.status === 'failed').length
    const cancelledCount = tasks.filter((t) => t.status === 'cancelled').length

    if (doneCount > 0 && failedCount === 0) return 'completed'
    if (doneCount > 0 && failedCount > 0) return 'partial'
    if (failedCount > 0) return 'failed'
    if (cancelledCount > 0 && doneCount === 0) return 'cancelled'
    return 'completed'
  }
}
