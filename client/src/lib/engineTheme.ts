import type { EngineConfigSummary } from '../types'

export interface EngineThemeClasses {
  pill: string
  buttonActive: string
  badge: string
  swatch: string
}

const ACCENT_THEMES: Record<string, EngineThemeClasses> = {
  emerald: {
    pill: 'border border-emerald-500/60 bg-emerald-500/20 text-emerald-200',
    buttonActive: 'border-emerald-500/70 bg-emerald-500/15 text-emerald-200',
    badge: 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/50',
    swatch: 'bg-emerald-500'
  },
  blue: {
    pill: 'border border-blue-500/60 bg-blue-500/20 text-blue-200',
    buttonActive: 'border-blue-500/70 bg-blue-500/15 text-blue-200',
    badge: 'bg-blue-500/20 text-blue-200 border border-blue-500/50',
    swatch: 'bg-blue-500'
  },
  violet: {
    pill: 'border border-violet-500/60 bg-violet-500/20 text-violet-200',
    buttonActive: 'border-violet-500/70 bg-violet-500/15 text-violet-200',
    badge: 'bg-violet-500/20 text-violet-200 border border-violet-500/50',
    swatch: 'bg-violet-500'
  },
  cyan: {
    pill: 'border border-cyan-500/60 bg-cyan-500/20 text-cyan-200',
    buttonActive: 'border-cyan-500/70 bg-cyan-500/15 text-cyan-200',
    badge: 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/50',
    swatch: 'bg-cyan-500'
  },
  rose: {
    pill: 'border border-rose-500/60 bg-rose-500/20 text-rose-200',
    buttonActive: 'border-rose-500/70 bg-rose-500/15 text-rose-200',
    badge: 'bg-rose-500/20 text-rose-200 border border-rose-500/50',
    swatch: 'bg-rose-500'
  },
  indigo: {
    pill: 'border border-indigo-500/60 bg-indigo-500/20 text-indigo-200',
    buttonActive: 'border-indigo-500/70 bg-indigo-500/15 text-indigo-200',
    badge: 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/50',
    swatch: 'bg-indigo-500'
  },
  teal: {
    pill: 'border border-teal-500/60 bg-teal-500/20 text-teal-200',
    buttonActive: 'border-teal-500/70 bg-teal-500/15 text-teal-200',
    badge: 'bg-teal-500/20 text-teal-200 border border-teal-500/50',
    swatch: 'bg-teal-500'
  },
  orange: {
    pill: 'border border-orange-500/60 bg-orange-500/20 text-orange-200',
    buttonActive: 'border-orange-500/70 bg-orange-500/15 text-orange-200',
    badge: 'bg-orange-500/20 text-orange-200 border border-orange-500/50',
    swatch: 'bg-orange-500'
  },
  slate: {
    pill: 'border border-slate-500/60 bg-slate-700/40 text-slate-200',
    buttonActive: 'border-slate-500/70 bg-slate-700/40 text-slate-200',
    badge: 'bg-slate-700/50 text-slate-200 border border-slate-600',
    swatch: 'bg-slate-400'
  }
}

const FALLBACK_KEYS = ['violet', 'cyan', 'teal', 'indigo', 'orange', 'rose']

function hashEngineAccent(engineId: string): string {
  let sum = 0
  for (let i = 0; i < engineId.length; i++) {
    sum = (sum * 31 + engineId.charCodeAt(i)) >>> 0
  }
  return FALLBACK_KEYS[sum % FALLBACK_KEYS.length]
}

export function getEngineTheme(
  engineId: string,
  engines?: ReadonlyArray<Pick<EngineConfigSummary, 'id' | 'accent'>>
): EngineThemeClasses {
  const id = engineId.toUpperCase()
  const match = engines?.find((e) => e.id.toUpperCase() === id)
  if (match?.accent && ACCENT_THEMES[match.accent]) {
    return ACCENT_THEMES[match.accent]
  }
  return ACCENT_THEMES[hashEngineAccent(id)] ?? ACCENT_THEMES.slate
}
