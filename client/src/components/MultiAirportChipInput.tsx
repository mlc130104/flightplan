import { Building2, Layers, Plane, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { searchAirports } from '../api'
import type { AirportSearchItem } from '../types'

interface MultiAirportChipInputProps {
  id: string
  label: string
  values: string[]
  maxChips?: number
  hintBadge?: string | null
  onChange: (nextCodes: string[]) => void
}

export function MultiAirportChipInput({
  id,
  label,
  values,
  maxChips = 4,
  hintBadge,
  onChange
}: MultiAirportChipInputProps) {
  const [inputText, setInputText] = useState('')
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<AirportSearchItem[]>([])
  const [highlightIdx, setHighlightIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const normalizedValues = values.map((v) => v.trim().toUpperCase()).filter(Boolean)
  const atLimit = normalizedValues.length >= maxChips

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchAirports(inputText.trim(), 12, controller.signal)
        .then((res) => {
          setItems(res.items)
          setHighlightIdx(0)
        })
        .catch(() => {})
    }, 80)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [inputText, open])

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
        setInputText('')
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  const addCodes = (codesToAdd: readonly string[]) => {
    const next = [...normalizedValues]
    for (const raw of codesToAdd) {
      const clean = raw.trim().toUpperCase()
      if (!/^[A-Z0-9]{3}$/.test(clean)) continue
      if (next.includes(clean)) continue
      if (next.length >= maxChips) break
      next.push(clean)
    }
    if (next.length > 0) {
      onChange(next)
    }
    setInputText('')
    setOpen(false)
  }

  const commitItem = (item: AirportSearchItem) => {
    if (item.isCityPreset && item.presetAirports && item.presetAirports.length > 0) {
      // If user only had default 1 chip and clicks a multi-airport city preset while replacing or adding:
      // append all preset airports up to `maxChips`!
      addCodes(item.presetAirports)
      return
    }
    addCodes([item.code])
  }

  const removeChip = (code: string) => {
    if (normalizedValues.length <= 1) return
    onChange(normalizedValues.filter((c) => c !== code))
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && inputText.length === 0 && normalizedValues.length > 1) {
      e.preventDefault()
      onChange(normalizedValues.slice(0, -1))
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      setHighlightIdx((prev) => (items.length > 0 ? (prev + 1) % items.length : 0))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlightIdx((prev) => (items.length > 0 ? (prev - 1 + items.length) % items.length : 0))
      return
    }
    if (e.key === 'Enter' || e.key === ',') {
      const trimmed = inputText.replace(/,/g, '').trim()
      if (e.key === ',' || trimmed.length > 0 || open) {
        e.preventDefault()
      }
      if (open && items[highlightIdx] && trimmed.length > 0) {
        commitItem(items[highlightIdx])
      } else if (/^[A-Za-z0-9]{3}$/.test(trimmed)) {
        addCodes([trimmed])
      } else if (open && items[highlightIdx]) {
        commitItem(items[highlightIdx])
      }
      return
    }
    if (e.key === 'Escape') {
      setOpen(false)
      setInputText('')
    }
  }

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1">
      <div className="flex items-center justify-between gap-1 mb-1">
        <label
          htmlFor={id}
          className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 truncate"
        >
          {label}
        </label>
        {hintBadge ? (
          <span className="text-[10px] font-mono text-emerald-300 truncate" title={hintBadge}>
            {hintBadge}
          </span>
        ) : (
          <span className="text-[10px] font-mono text-slate-500 shrink-0">
            {normalizedValues.length}/{maxChips}
          </span>
        )}
      </div>

      <div
        onClick={() => inputRef.current?.focus()}
        className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 flex flex-wrap items-center gap-1.5 focus-within:border-sky-500 cursor-text"
      >
        {normalizedValues.map((code) => (
          <span
            key={code}
            className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-xs font-mono font-bold text-sky-100"
          >
            <span>{code}</span>
            {normalizedValues.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  removeChip(code)
                }}
                aria-label={`Remove ${code}`}
                className="text-sky-300/70 hover:text-white transition cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </span>
        ))}

        {!atLimit && (
          <input
            ref={inputRef}
            id={id}
            type="text"
            value={inputText}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setInputText(e.target.value)
              setOpen(true)
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              normalizedValues.length === 0 ? 'HKG, Tokyo, Shanghai...' : '+ Add city/IATA'
            }
            autoComplete="off"
            className="min-w-[92px] flex-1 bg-transparent text-xs font-medium text-slate-100 placeholder-slate-500 focus:outline-none py-0.5"
          />
        )}
      </div>

      {open && !atLimit && items.length > 0 && (
        <ul
          role="listbox"
          className="absolute left-0 right-0 top-full mt-1 z-40 max-h-72 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 shadow-2xl divide-y divide-slate-800/70 min-w-[280px]"
        >
          {items.map((item, idx) => {
            const active = idx === highlightIdx
            const alreadyAdded =
              !item.isCityPreset && normalizedValues.includes(item.code.toUpperCase())
            return (
              <li
                key={`${item.isCityPreset ? 'P' : item.isMetro ? 'M' : 'A'}-${item.code}`}
              >
                <button
                  type="button"
                  disabled={alreadyAdded}
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    if (!alreadyAdded) {
                      commitItem(item)
                    }
                  }}
                  className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 text-xs transition cursor-pointer disabled:opacity-45 ${
                    active
                      ? 'bg-sky-500/20 text-slate-100'
                      : 'text-slate-300 hover:bg-slate-800/80'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {item.isCityPreset ? (
                      <Layers className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : item.isMetro ? (
                      <Building2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    ) : (
                      <Plane className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="font-medium truncate">{item.name}</div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {item.city}, {item.country}
                        {item.isCityPreset && item.presetAirports
                          ? ` · Inserts explicit chips: ${item.presetAirports.join(', ')}`
                          : item.isMetro && item.airports
                            ? ` · Includes ${item.airports.join(', ')}`
                            : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.isCityPreset && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-[10px] font-semibold text-emerald-300">
                        MULTI-CHIP
                      </span>
                    )}
                    {item.isMetro && (
                      <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-500/40 text-[10px] font-semibold text-sky-300">
                        METRO
                      </span>
                    )}
                    <span className="font-mono font-bold text-xs text-slate-100">{item.code}</span>
                  </div>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
