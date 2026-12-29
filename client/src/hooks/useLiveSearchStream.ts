import { useCallback, useEffect, useRef, useState } from 'react'

import { fetchAccounts } from '../api'
import type {
  AccountStatusSummary,
  LiveJobTaskProgress,
  LiveSearchJob,
  LiveStreamEvent
} from '../types'

const MUTED_STORAGE_KEY = 'flightplan_v2_live_muted'

function loadMutedEngines(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(MUTED_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, boolean> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'boolean') {
        out[k.toUpperCase()] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

export function useLiveSearchStream(options: {
  onTaskCompleted?: (job: LiveSearchJob, task: LiveJobTaskProgress) => void
}) {
  const [accounts, setAccounts] = useState<AccountStatusSummary[]>([])
  const [jobs, setJobs] = useState<LiveSearchJob[]>([])
  const [streamConnected, setStreamConnected] = useState(false)
  const [liveMutedByEngine, setLiveMutedByEngine] = useState<Record<string, boolean>>(loadMutedEngines)
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'default'
  )

  const onTaskCompletedRef = useRef(options.onTaskCompleted)
  onTaskCompletedRef.current = options.onTaskCompleted

  useEffect(() => {
    try {
      localStorage.setItem(MUTED_STORAGE_KEY, JSON.stringify(liveMutedByEngine))
    } catch {
      // ignore storage errors
    }
  }, [liveMutedByEngine])

  const toggleLiveMute = useCallback((engine: string) => {
    const upper = engine.toUpperCase()
    setLiveMutedByEngine((prev) => ({
      ...prev,
      [upper]: !prev[upper]
    }))
  }, [])

  const requestBrowserNotifications = useCallback(async () => {
    if (typeof Notification === 'undefined') return
    try {
      const perm = await Notification.requestPermission()
      setNotificationPermission(perm)
    } catch {
      // ignore permission prompt errors
    }
  }, [])

  const upsertAccount = useCallback((account: AccountStatusSummary) => {
    setAccounts((prev) => {
      const idx = prev.findIndex((a) => a.engine === account.engine)
      if (idx === -1) return [...prev, account]
      const copy = [...prev]
      copy[idx] = account
      return copy
    })
  }, [])

  const upsertJob = useCallback((job: LiveSearchJob) => {
    setJobs((prev) => {
      const idx = prev.findIndex((j) => j.id === job.id)
      if (idx === -1) return [job, ...prev].slice(0, 20)
      const copy = [...prev]
      copy[idx] = job
      return copy
    })
  }, [])

  // Initial HTTP fetch so pills render immediately even before EventSource opens
  useEffect(() => {
    const controller = new AbortController()
    fetchAccounts(controller.signal)
      .then((res) => setAccounts(res.accounts))
      .catch(() => {})
    return () => controller.abort()
  }, [])

  // Real-time SSE connection
  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    const es = new EventSource('/api/live/stream')

    es.onopen = () => {
      setStreamConnected(true)
    }

    es.onerror = () => {
      setStreamConnected(false)
    }

    es.onmessage = (msg) => {
      try {
        const event = JSON.parse(msg.data) as LiveStreamEvent
        if (event.type === 'snapshot') {
          setAccounts(event.accounts)
          if (event.activeJobs.length > 0) {
            setJobs((prev) => {
              const byId = new Map(prev.map((j) => [j.id, j]))
              for (const aj of event.activeJobs) {
                byId.set(aj.id, aj)
              }
              return [...byId.values()]
            })
          }
          return
        }

        if (event.type === 'account.updated') {
          upsertAccount(event.account)
          return
        }

        if (event.type === 'account.attention') {
          upsertAccount(event.account)
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              new Notification(event.title, {
                body: event.message,
                tag: `flightplan-attention-${event.account.engine}`
              })
            } catch {
              // ignore browser notification errors
            }
          }
          return
        }

        if (event.type === 'job.updated') {
          upsertJob(event.job)
          return
        }

        if (event.type === 'job.task_done') {
          upsertJob(event.job)
          onTaskCompletedRef.current?.(event.job, event.task)
        }
      } catch {
        // ignore malformed SSE payloads
      }
    }

    return () => {
      es.close()
      setStreamConnected(false)
    }
  }, [upsertAccount, upsertJob])

  const activeJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'running')

  return {
    accounts,
    jobs,
    activeJobs,
    streamConnected,
    liveMutedByEngine,
    toggleLiveMute,
    upsertAccount,
    upsertJob,
    notificationPermission,
    requestBrowserNotifications
  }
}
