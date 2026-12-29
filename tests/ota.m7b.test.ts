import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Query, type QueryParams } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { BotDetectedError, BurstLimitError } from '../src/core/Searcher.js'
import { FlightplanDb } from '../src/db/repository.js'
import { AccountSessionManager, type ManagedEngineHandle } from '../src/server/accounts.js'
import { createApp } from '../src/server/app.js'
import { LiveSearchQueue } from '../src/server/liveQueue.js'
import { SystemNotifier } from '../src/server/notifier.js'
import type { BurstQuotaStatus } from '../src/types.js'

const CX_FIXTURE_PATH = path.resolve('tests/fixtures/cx/cx-calendar-multicabin-2026.json')

describe('Milestone 7B — Cross-Platform Notifier, Account Sessions, Live Queue & SSE', () => {
  const tempDirs: string[] = []

  function makeTempProfileRoot(readyEngines: string[] = []): (engineId: string) => string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-m7b-'))
    tempDirs.push(root)
    for (const eng of readyEngines) {
      const dir = path.join(root, eng.toLowerCase())
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'Cookies'), 'placeholder')
    }
    return (engineId: string) => path.join(root, engineId.toLowerCase())
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('dispatches cross-platform notifications safely across macOS, Linux, Windows, and webhook', async () => {
    // 1. macOS osascript with non-interpolated argv
    const macCalls: Array<{ file: string; args: readonly string[] }> = []
    const macNotifier = new SystemNotifier({
      platform: 'darwin',
      execFileFn: (file, args, _opts, cb) => {
        macCalls.push({ file, args })
        cb(null)
      }
    })
    await macNotifier.notify({ title: 'NH CAPTCHA', message: 'Solve Image authentication' })
    expect(macCalls).toHaveLength(1)
    expect(macCalls[0].file).toBe('osascript')
    expect(macCalls[0].args.slice(-2)).toEqual(['NH CAPTCHA', 'Solve Image authentication'])

    // 2. Linux notify-send when DISPLAY is set; no-ops cleanly on headless Linux
    const linuxCalls: Array<{ file: string; args: readonly string[] }> = []
    const headlessLinux = new SystemNotifier({
      platform: 'linux',
      env: {},
      execFileFn: (file, args, _opts, cb) => {
        linuxCalls.push({ file, args })
        cb(null)
      }
    })
    await headlessLinux.notify({ title: 'Test', message: 'Headless' })
    expect(linuxCalls).toHaveLength(0)

    const desktopLinux = new SystemNotifier({
      platform: 'linux',
      env: { DISPLAY: ':0' },
      execFileFn: (file, args, _opts, cb) => {
        linuxCalls.push({ file, args })
        cb(null)
      }
    })
    await desktopLinux.notify({ title: 'CX Cooldown', message: '20/20 reached' })
    expect(linuxCalls).toHaveLength(1)
    expect(linuxCalls[0].file).toBe('notify-send')

    // 3. Windows PowerShell toast with env vars + webhook POST
    const winEnvs: Array<NodeJS.ProcessEnv | undefined> = []
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true })
    const winNotifier = new SystemNotifier({
      platform: 'win32',
      webhookUrl: 'https://alerts.example.test/hook',
      fetchFn: fetchSpy as unknown as typeof fetch,
      execFileFn: (_file, _args, opts, cb) => {
        winEnvs.push(opts.env)
        cb(null)
      }
    })
    await winNotifier.notify({
      title: 'Flightplan Alert',
      message: 'Session expired',
      engine: 'CX',
      reason: 'session_expired'
    })
    expect(winEnvs[0]?.FP_NOTIFY_TITLE).toBe('Flightplan Alert')
    expect(winEnvs[0]?.FP_NOTIFY_BODY).toBe('Session expired')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('runs CX live while gracefully skipping unready NH, ingests CX awards into SQLite, and pauses on NH CAPTCHA with notification', async () => {
    const db = new FlightplanDb(':memory:')
    const cxRaw = JSON.parse(fs.readFileSync(CX_FIXTURE_PATH, 'utf8'))
    const notifications: Array<{ title: string; message: string; reason?: string }> = []

    const stubNotifier = {
      notify: async (p: { title: string; message: string; reason?: string }) => {
        notifications.push(p)
      }
    } as unknown as SystemNotifier

    // CX has a saved profile (`ready`), NH has no profile yet (`signed_out`)
    const profileDirResolver = makeTempProfileRoot(['CX'])
    let nhLoggedIn = false
    let nhMode: 'captcha' | 'burst' = 'captcha'

    const makeFakeHandle = (id: string): ManagedEngineHandle => ({
      id,
      page: null,
      initialize: async () => {},
      isLoggedIn: async () => (id === 'CX' ? true : nhLoggedIn),
      gotoHomeOrSearch: async () => {},
      getQuotaStatus: (): BurstQuotaStatus => ({
        limit: id === 'CX' ? 20 : 5,
        used: 1,
        remaining: id === 'CX' ? 19 : 4,
        windowMs: 20 * 60_000,
        resetAt: null
      }),
      close: async () => {},
      search: async (input: Query | QueryParams) => {
        const q = input instanceof Query ? input : new Query(input)
        const res = new Results(id, q, null)
        if (id === 'CX') {
          await delay(20)
          await res.saveJSON('results', cxRaw)
          return res
        }
        if (nhMode === 'captcha') {
          res.setError(new BotDetectedError())
          return res
        }
        res.setError(new BurstLimitError('NH', 5, new Date(Date.now() + 600_000).toISOString()))
        return res
      }
    })

    const accounts = new AccountSessionManager({
      profileDirResolver,
      notifier: stubNotifier,
      engineFactory: makeFakeHandle
    })
    const liveQueue = new LiveSearchQueue(db, accounts, { dataDir: null })
    const app = createApp(db, { accounts, liveQueue })

    try {
      // 1. Check initial account statuses: CX ready, NH signed_out
      const accRes = await request(app).get('/api/accounts')
      expect(accRes.status).toBe(200)
      const cxAcc = accRes.body.accounts.find((a: { engine: string }) => a.engine === 'CX')
      const nhAcc = accRes.body.accounts.find((a: { engine: string }) => a.engine === 'NH')
      expect(cxAcc.state).toBe('ready')
      expect(nhAcc.state).toBe('signed_out')

      // 2. Enqueue Fetch Live for ['CX', 'NH']: NH is skipped immediately without failing CX!
      const jobRes = await request(app).post('/api/live/jobs').send({
        mode: 'exact',
        fromCity: 'HKG',
        toCity: 'TYO',
        departDate: '2027-05-04',
        cabin: 'business',
        quantity: 1,
        engines: ['CX', 'NH']
      })
      expect(jobRes.status).toBe(202)
      const jobId = jobRes.body.job.id as string
      const initialNhTask = jobRes.body.job.tasks.find((t: { engine: string }) => t.engine === 'NH')
      expect(initialNhTask.status).toBe('skipped')

      // Wait for async CX worker to complete
      for (let i = 0; i < 30; i++) {
        const jobsCheck = await request(app).get('/api/live/jobs')
        const j = jobsCheck.body.jobs.find((x: { id: string }) => x.id === jobId)
        if (j.status === 'completed') break
        await delay(20)
      }

      const doneJobs = await request(app).get('/api/live/jobs')
      const completedJob = doneJobs.body.jobs.find((x: { id: string }) => x.id === jobId)
      expect(completedJob.status).toBe('completed')
      const cxTask = completedJob.tasks.find((t: { engine: string }) => t.engine === 'CX')
      expect(cxTask.status).toBe('done')
      expect(cxTask.awardsIngested).toBeGreaterThan(0)

      // Verify CX flights are immediately queryable via /api/search with metro code TYO!
      const searchRes = await request(app).get('/api/search').query({
        fromCity: 'HKG',
        toCity: 'TYO',
        startDate: '2027-05-01',
        endDate: '2027-05-10',
        date: '2027-05-04'
      })
      expect(searchRes.status).toBe(200)
      expect(searchRes.body.total).toBeGreaterThan(0)

      // 3. Connect NH -> simulate sign-in -> trigger NH CAPTCHA -> verify attention_needed & notification!
      nhLoggedIn = true
      const connectNh = await request(app).post('/api/accounts/NH/connect')
      expect(connectNh.status).toBe(200)
      expect(connectNh.body.account.state).toBe('ready')

      const nhJobRes = await request(app).post('/api/live/jobs').send({
        mode: 'exact',
        fromCity: 'HKG',
        toCity: 'TYO',
        departDate: '2027-05-04',
        cabin: 'business',
        quantity: 1,
        engines: ['NH']
      })
      expect(nhJobRes.status).toBe(202)

      for (let i = 0; i < 20; i++) {
        if (notifications.length > 0) break
        await delay(20)
      }

      expect(notifications).toHaveLength(1)
      expect(notifications[0].reason).toBe('captcha')

      const afterCaptcha = await request(app).get('/api/accounts')
      const pausedNh = afterCaptcha.body.accounts.find((a: { engine: string }) => a.engine === 'NH')
      expect(pausedNh.state).toBe('attention_needed')
      expect(pausedNh.attentionReason).toBe('captcha')

      // 4. Mark Solved & Resume restores NH to ready
      const resumed = await request(app).post('/api/accounts/NH/resume')
      expect(resumed.status).toBe(200)
      expect(resumed.body.account.state).toBe('ready')

      // 5. BurstLimitError transitions account to cooldown with resetAt timestamp
      nhMode = 'burst'
      await request(app).post('/api/live/jobs').send({
        mode: 'exact',
        fromCity: 'HKG',
        toCity: 'TYO',
        departDate: '2027-05-05',
        cabin: 'business',
        quantity: 1,
        engines: ['NH']
      })
      for (let i = 0; i < 20; i++) {
        if (notifications.length >= 2) break
        await delay(20)
      }
      expect(notifications[1].reason).toBe('cooldown')
      const afterBurst = await request(app).get('/api/accounts')
      const cooldownNh = afterBurst.body.accounts.find((a: { engine: string }) => a.engine === 'NH')
      expect(cooldownNh.attentionReason).toBe('cooldown')
      expect(cooldownNh.cooldownUntil).toBeTruthy()
    } finally {
      await accounts.closeAll()
      db.close()
    }
  })
})
