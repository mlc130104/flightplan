import { Building2, Plane } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { searchAirports } from '../api'
import type { AirportSearchItem } from '../types'

interface AirportAutocompleteProps {
  id: string
  label: string
  value: string
  onChange: (nextCode: string) => void
}

export function AirportAutocomplete({ id, label, value, onChange }: AirportAutocompleteProps) {
  const [inputText, setInputText] = useState(value)
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<AirportSearchItem[]>([])
  const [highlightIdx, setHighlightIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setInputText(value)
  }, [value])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchAirports(inputText.trim(), 10, controller.signal)
        .then((res) => {
          setItems(res.items)
          setHighlightIdx(0)
        })
        .catch(() => {})
    }, 90)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [inputText, open])

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
        setInputText(value)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [value])

  const commitCode = (code: string) => {
    const clean = code.trim().toUpperCase()
    if (/^[A-Z0-9]{3}$/.test(clean)) {
      onChange(clean)
      setInputText(clean)
    } else {
      setInputText(value)
    }
    setOpen(false)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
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
    if (e.key === 'Enter') {
      e.preventDefault()
      if (open && items[highlightIdx]) {
        commitCode(items[highlightIdx].code)
      } else if (/^[A-Za-z0-9]{3}$/.test(inputText.trim())) {
        commitCode(inputText)
      }
      return
    }
    if (e.key === 'Escape') {
      setOpen(false)
      setInputText(value)
    }
  }

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1">
      <label
        htmlFor={id}
        className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1"
      >
        {label}
      </label>
      <input
        id={id}
        type="text"
        value={inputText}
        onFocus={(e) => {
          setOpen(true)
          e.currentTarget.select()
        }}
        onChange={(e) => {
          const v = e.target.value.toUpperCase()
          setInputText(v)
          setOpen(true)
          if (/^[A-Z0-9]{3}$/.test(v.trim())) {
            onChange(v.trim())
          }
        }}
        onKeyDown={handleKeyDown}
        placeholder="HKG, TYO, London..."
        autoComplete="off"
        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-semibold tracking-wide text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
      />

      {open && items.length > 0 && (
        <ul
          role="listbox"
          className="absolute left-0 right-0 top-full mt-1 z-40 max-h-72 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 shadow-2xl divide-y divide-slate-800/70 min-w-[260px]"
        >
          {items.map((item, idx) => {
            const active = idx === highlightIdx
            return (
              <li key={`${item.isMetro ? 'M' : 'A'}-${item.code}`}>
                <button
                  type="button"
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    commitCode(item.code)
                  }}
                  className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 text-xs transition cursor-pointer ${
                    active ? 'bg-sky-500/20 text-slate-100' : 'text-slate-300 hover:bg-slate-800/80'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {item.isMetro ? (
                      <Building2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    ) : (
                      <Plane className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="font-medium truncate">{item.name}</div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {item.city}, {item.country}
                        {item.isMetro && item.airports ? ` · Includes ${item.airports.join(', ')}` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.isMetro && (
                      <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-500/40 text-[10px] font-semibold text-sky-300">
                        METRO
                      </span>
                    )}
                    <span className="font-mono font-bold text-sm text-slate-100">{item.code}</span>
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
