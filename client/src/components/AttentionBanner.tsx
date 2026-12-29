import { AlertTriangle, CheckCircle2, ExternalLink, Timer } from 'lucide-react'
import { useState } from 'react'

import { connectAccount, resumeAccount } from '../api'
import type { AccountStatusSummary } from '../types'

interface AttentionBannerProps {
  accounts: AccountStatusSummary[]
  onAccountChange: (account: AccountStatusSummary) => void
}

export function AttentionBanner({ accounts, onAccountChange }: AttentionBannerProps) {
  const [busyEngine, setBusyEngine] = useState<string | null>(null)
  const pausedAccounts = accounts.filter((a) => a.state === 'attention_needed')

  if (pausedAccounts.length === 0) return null

  const handleOpenChrome = async (engine: string) => {
    setBusyEngine(engine)
    try {
      const res = await connectAccount(engine)
      onAccountChange(res.account)
    } finally {
      setBusyEngine(null)
    }
  }

  const handleResume = async (engine: string) => {
    setBusyEngine(engine)
    try {
      const res = await resumeAccount(engine)
      onAccountChange(res.account)
    } finally {
      setBusyEngine(null)
    }
  }

  return (
    <div className="space-y-2" role="alert">
      {pausedAccounts.map((acc) => {
        const isCooldown = acc.attentionReason === 'cooldown'
        const isBusy = busyEngine === acc.engine
        return (
          <div
            key={acc.engine}
            className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
              isCooldown
                ? 'border-sky-500/40 bg-sky-950/40 text-sky-100'
                : 'border-amber-500/50 bg-amber-950/40 text-amber-100'
            }`}
          >
            <div className="flex items-start gap-3 min-w-0">
              {isCooldown ? (
                <Timer className="w-5 h-5 text-sky-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold uppercase tracking-wide flex items-center gap-2">
                  <span>
                    {acc.name} ({acc.engine}) —{' '}
                    {acc.attentionReason === 'captcha'
                      ? 'CAPTCHA Challenge Paused Queue'
                      : acc.attentionReason === 'session_expired'
                        ? 'Session Expired'
                        : acc.attentionReason === 'cooldown'
                          ? 'Rolling Burst Cooldown Active'
                          : 'Rate-Limit / WAF Pause'}
                  </span>
                </div>
                <p className="text-xs text-slate-300 mt-0.5">
                  {acc.attentionMessage ??
                    `Action required in ${acc.engine} Chrome window. Other ready programs continue unaffected.`}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {!isCooldown && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleOpenChrome(acc.engine)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 px-3 py-1.5 text-xs font-medium text-slate-100 transition cursor-pointer disabled:opacity-50"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open {acc.engine} Chrome
                </button>
              )}
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleResume(acc.engine)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {isCooldown ? 'Override & Resume' : 'Mark Solved & Resume'}
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
