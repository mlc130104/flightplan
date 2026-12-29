import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Database,
  FileCode2,
  FileSpreadsheet,
  Filter,
  Loader2,
  Upload,
  X
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import {
  downloadExportTransfer,
  importBundleTransfer,
  importCaptureTransfer
} from '../api'
import type {
  AppConfig,
  Cabin,
  DbStats,
  ExportFormat,
  ExportScope
} from '../types'

interface CurrentSearchContext {
  engines: string[]
  fromCities: string[]
  toCities: string[]
  startDate: string
  endDate: string
  cabins: Cabin[]
  departDate: string
  quantity: number
}

interface ImportExportModalProps {
  isOpen: boolean
  onClose: () => void
  config: AppConfig | null
  stats: DbStats | null
  currentSearch: CurrentSearchContext
  onImportSuccess: () => void
}

type ModalTab = 'export' | 'import'
type DetectedImportKind = 'bundle' | 'capture'

interface BundlePreview {
  exportedAt: string | null
  requests: number
  awards: number
  scratchpad: number
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function ImportExportModal({
  isOpen,
  onClose,
  config,
  stats,
  currentSearch,
  onImportSuccess
}: ImportExportModalProps) {
  const exportDefaults = config?.defaults?.export ?? {
    scope: 'all' as ExportScope,
    format: 'json' as ExportFormat,
    includeWaitlisted: true,
    includeScratchpad: true,
    gzip: false
  }
  const harDefaults = config?.defaults?.harUrlMatchByEngine ?? {}
  const defaultEngineId = config?.engines[0]?.id.toUpperCase() ?? 'CX'

  const [tab, setTab] = useState<ModalTab>('export')

  // Export state (aligned with DEFAULT_EXPORT_SETTINGS)
  const [scope, setScope] = useState<ExportScope>(exportDefaults.scope)
  const [format, setFormat] = useState<ExportFormat>(exportDefaults.format)
  const [includeWaitlisted, setIncludeWaitlisted] = useState<boolean>(
    exportDefaults.includeWaitlisted
  )
  const [includeScratchpad, setIncludeScratchpad] = useState<boolean>(
    exportDefaults.includeScratchpad
  )
  const [gzip, setGzip] = useState<boolean>(exportDefaults.gzip)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)

  // Import state
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [fileBase64, setFileBase64] = useState<string | null>(null)
  const [importKind, setImportKind] = useState<DetectedImportKind>('bundle')
  const [bundlePreview, setBundlePreview] = useState<BundlePreview | null>(null)
  const [captureEngine, setCaptureEngine] = useState<string>(defaultEngineId)
  const [captureFrom, setCaptureFrom] = useState<string>(currentSearch.fromCities[0] ?? 'HKG')
  const [captureTo, setCaptureTo] = useState<string>(currentSearch.toCities[0] ?? 'TYO')
  const [captureDate, setCaptureDate] = useState<string>(currentSearch.departDate)
  const [captureQty, setCaptureQty] = useState<number>(currentSearch.quantity)
  const [capturePartners, setCapturePartners] = useState<boolean>(
    config?.defaults?.search.partners ?? true
  )
  const [captureUrlMatch, setCaptureUrlMatch] = useState<string>(
    harDefaults[defaultEngineId] ?? ''
  )
  const [importBusy, setImportBusy] = useState(false)
  const [importNotice, setImportNotice] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)

  // Reset transient notices when modal opens
  useEffect(() => {
    if (!isOpen) return
    setExportNotice(null)
    setExportError(null)
    setImportNotice(null)
    setImportError(null)
    setCaptureFrom(currentSearch.fromCities[0] ?? 'HKG')
    setCaptureTo(currentSearch.toCities[0] ?? 'TYO')
    setCaptureDate(currentSearch.departDate)
    setCaptureQty(currentSearch.quantity)
  }, [isOpen, currentSearch.fromCities, currentSearch.toCities, currentSearch.departDate, currentSearch.quantity])

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isOpen, onClose])

  const cliPreview = useMemo(() => {
    const parts = ['flightplan export', `--format ${format}`]
    if (scope === 'filtered') {
      if (currentSearch.engines.length > 0) parts.push(`--engine ${currentSearch.engines.join(',')}`)
      if (currentSearch.fromCities.length > 0) parts.push(`--from ${currentSearch.fromCities.join(',')}`)
      if (currentSearch.toCities.length > 0) parts.push(`--to ${currentSearch.toCities.join(',')}`)
      if (currentSearch.startDate) parts.push(`--start ${currentSearch.startDate}`)
      if (currentSearch.endDate) parts.push(`--end ${currentSearch.endDate}`)
      if (currentSearch.cabins.length > 0) parts.push(`--cabin ${currentSearch.cabins.join(',')}`)
    }
    if (!includeWaitlisted) parts.push('--open-only')
    if (format === 'json' && !includeScratchpad) parts.push('--no-scratchpad')
    if (gzip) parts.push('--gzip')
    return parts.join(' ')
  }, [scope, format, includeWaitlisted, includeScratchpad, gzip, currentSearch])

  if (!isOpen) return null

  const isHarFile = Boolean(selectedFile && /\.har(\.gz)?$/i.test(selectedFile.name))
  const isGzipJsonFile = Boolean(selectedFile && /\.json\.gz$/i.test(selectedFile.name))

  const handleDownloadExport = async () => {
    setExportBusy(true)
    setExportError(null)
    setExportNotice(null)
    try {
      const result = await downloadExportTransfer({
        format,
        engines: scope === 'filtered' ? currentSearch.engines : undefined,
        fromCities: scope === 'filtered' ? currentSearch.fromCities : undefined,
        toCities: scope === 'filtered' ? currentSearch.toCities : undefined,
        startDate: scope === 'filtered' ? currentSearch.startDate : undefined,
        endDate: scope === 'filtered' ? currentSearch.endDate : undefined,
        cabins: scope === 'filtered' ? currentSearch.cabins : undefined,
        includeWaitlisted,
        includeScratchpad: format === 'json' ? includeScratchpad : false,
        gzip
      })
      setExportNotice(
        `Downloaded ${result.filename} (${formatBytes(result.bytes)}) — ${result.awards} awards, ${result.offers} offers${format === 'json' && includeScratchpad ? `, ${result.scratchpad} scratchpad pins` : ''}.`
      )
    } catch (err) {
      setExportError((err as Error).message || 'Export failed')
    } finally {
      setExportBusy(false)
    }
  }

  const handleSelectFile = async (file: File | null) => {
    setSelectedFile(file)
    setFileBase64(null)
    setBundlePreview(null)
    setImportNotice(null)
    setImportError(null)
    if (!file) return

    try {
      const buffer = await file.arrayBuffer()
      setFileBase64(arrayBufferToBase64(buffer))
      const lower = file.name.toLowerCase()

      if (lower.endsWith('.json')) {
        try {
          const text = new TextDecoder().decode(buffer)
          const parsed = JSON.parse(text) as {
            schema?: string
            exportedAt?: string
            requests?: unknown[]
            awards?: unknown[]
            scratchpad?: unknown[]
          }
          if (parsed && parsed.schema === 'flightplan-bundle/v1') {
            setImportKind('bundle')
            setBundlePreview({
              exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
              requests: Array.isArray(parsed.requests) ? parsed.requests.length : 0,
              awards: Array.isArray(parsed.awards) ? parsed.awards.length : 0,
              scratchpad: Array.isArray(parsed.scratchpad) ? parsed.scratchpad.length : 0
            })
            return
          }
        } catch {
          // fall through to capture mode
        }
        setImportKind('capture')
        return
      }

      if (lower.endsWith('.json.gz')) {
        // Default to portable bundle; user can flip to Raw Capture if needed
        setImportKind('bundle')
        return
      }

      setImportKind('capture')
      if (/\.har(\.gz)?$/i.test(lower)) {
        setCaptureUrlMatch(harDefaults[captureEngine] ?? '')
      }
    } catch (err) {
      setImportError((err as Error).message || 'Could not read selected file')
    }
  }

  const handleEngineChange = (nextEngine: string) => {
    const upper = nextEngine.toUpperCase()
    setCaptureEngine(upper)
    setCaptureUrlMatch(harDefaults[upper] ?? '')
  }

  const handleRunImport = async () => {
    if (!selectedFile || !fileBase64) return
    setImportBusy(true)
    setImportError(null)
    setImportNotice(null)

    try {
      if (importKind === 'bundle') {
        const res = await importBundleTransfer({ contentBase64: fileBase64 })
        const s = res.summary
        setImportNotice(
          `Merged bundle: ${s.importedRequests} new requests (${s.skippedRequests} already present), ${s.awardsSaved} awards, ${s.offersSaved} offers, ${s.scratchpadUpserted} scratchpad pins synced.`
        )
      } else {
        const from = captureFrom.trim().toUpperCase()
        const to = captureTo.trim().toUpperCase()
        if (!/^[A-Z0-9]{3}$/.test(from) || !/^[A-Z0-9]{3}$/.test(to)) {
          throw new Error('From and To must be 3-letter IATA airport/metro codes.')
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(captureDate)) {
          throw new Error('Depart date must be YYYY-MM-DD.')
        }
        const res = await importCaptureTransfer({
          engine: captureEngine,
          fromCity: from,
          toCity: to,
          departDate: captureDate,
          quantity: captureQty,
          partners: capturePartners,
          filename: selectedFile.name,
          urlMatch: isHarFile && captureUrlMatch.trim() ? captureUrlMatch.trim() : undefined,
          contentBase64: fileBase64
        })
        const s = res.summary
        setImportNotice(
          s.skippedDuplicate
            ? `Capture already exists in SQLite (request #${s.requestId}, duplicate hash skipped).`
            : `Imported ${captureEngine} capture (request #${s.requestId}): ${s.awardsSaved} awards, ${s.offersSaved} offers.`
        )
      }
      onImportSuccess()
    } catch (err) {
      setImportError((err as Error).message || 'Import failed')
    } finally {
      setImportBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Import and Export Flightplan Data"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="w-full max-w-xl rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-100">Import &amp; Export Data</h2>
            <p className="text-[11px] text-slate-400">
              Byte-identical with CLI (`flightplan export` / `flightplan import`) · zero cookies or PII
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import export modal"
            className="rounded-lg p-1.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 border-b border-slate-800 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('export')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition cursor-pointer ${
              tab === 'export'
                ? 'border-sky-400 text-sky-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <ArrowDownToLine className="w-3.5 h-3.5" />
            Export Results
          </button>
          <button
            type="button"
            onClick={() => setTab('import')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition cursor-pointer ${
              tab === 'import'
                ? 'border-sky-400 text-sky-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <ArrowUpFromLine className="w-3.5 h-3.5" />
            Import Bundle / Capture
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {tab === 'export' ? (
            <>
              {/* Scope */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Export Scope
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setScope('all')}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                      scope === 'all'
                        ? 'border-sky-500/70 bg-sky-500/15 text-sky-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      <Database className="w-3.5 h-3.5 text-sky-400" />
                      Full Database
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      {stats
                        ? `${stats.totalAwards} awards · ${stats.totalOffers} offers across all cached routes`
                        : 'All cached itineraries & offers'}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setScope('filtered')}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                      scope === 'filtered'
                        ? 'border-sky-500/70 bg-sky-500/15 text-sky-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      <Filter className="w-3.5 h-3.5 text-sky-400" />
                      Use Current Search Filter
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1 truncate">
                      {currentSearch.fromCities.join(',')} → {currentSearch.toCities.join(',')} ·{' '}
                      {currentSearch.startDate === currentSearch.endDate
                        ? currentSearch.startDate
                        : `${currentSearch.startDate}..${currentSearch.endDate}`}
                    </p>
                  </button>
                </div>
              </div>

              {/* Format */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Format
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setFormat('json')}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                      format === 'json'
                        ? 'border-sky-500/70 bg-sky-500/15 text-sky-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      <FileCode2 className="w-3.5 h-3.5 text-sky-400" />
                      Portable JSON Bundle
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      `flightplan-bundle/v1` · lossless re-import &amp; sync
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setFormat('csv')}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                      format === 'csv'
                        ? 'border-sky-500/70 bg-sky-500/15 text-sky-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                      Spreadsheet CSV
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Long format · 1 row per flight × cabin offer
                    </p>
                  </button>
                </div>
              </div>

              {/* Export Options */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeWaitlisted}
                    onChange={(e) => setIncludeWaitlisted(e.target.checked)}
                    className="accent-sky-500"
                  />
                  <span>Include waitlisted offers</span>
                </label>

                <label
                  className={`flex items-center gap-2 ${
                    format === 'json' ? 'text-slate-200 cursor-pointer' : 'text-slate-500'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={format !== 'json'}
                    checked={format === 'json' && includeScratchpad}
                    onChange={(e) => setIncludeScratchpad(e.target.checked)}
                    className="accent-sky-500"
                  />
                  <span>Include Scratchpad pins (JSON bundle only)</span>
                </label>

                <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gzip}
                    onChange={(e) => setGzip(e.target.checked)}
                    className="accent-sky-500"
                  />
                  <span>Compress output with Gzip (.gz)</span>
                </label>
              </div>

              {/* Equivalent CLI Preview */}
              <div className="rounded-lg border border-slate-800/80 bg-slate-950 px-3 py-2 font-mono text-[11px] text-slate-400 overflow-x-auto">
                <span className="text-slate-500 select-none">$ </span>
                {cliPreview}
              </div>

              {exportError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{exportError}</span>
                </div>
              )}

              {exportNotice && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{exportNotice}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl border border-slate-700 bg-slate-950 hover:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-300 transition cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={exportBusy}
                  onClick={handleDownloadExport}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-500 px-4 py-2 text-xs font-semibold text-slate-950 transition cursor-pointer"
                >
                  {exportBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ArrowDownToLine className="w-3.5 h-3.5" />
                  )}
                  Download {format.toUpperCase()}
                  {gzip ? '.GZ' : ''}
                </button>
              </div>
            </>
          ) : (
            <>
              {/* File Picker */}
              <label className="block rounded-xl border border-dashed border-slate-700 hover:border-sky-500/60 bg-slate-950/60 p-4 text-center cursor-pointer transition">
                <input
                  type="file"
                  accept=".json,.har,.html,.htm,.gz"
                  onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
                  className="hidden"
                />
                <Upload className="w-5 h-5 text-sky-400 mx-auto mb-1.5" />
                {selectedFile ? (
                  <div className="space-y-0.5">
                    <div className="font-semibold text-slate-100">{selectedFile.name}</div>
                    <div className="text-[11px] text-slate-400">
                      {formatBytes(selectedFile.size)} · Click to choose a different file
                    </div>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    <div className="font-semibold text-slate-200">
                      Choose a Flightplan bundle or airline capture
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Supports portable `.json` / `.json.gz` bundles, DevTools `.har`, or raw `.json` / `.html` captures
                    </div>
                  </div>
                )}
              </label>

              {/* Mode switch for ambiguous .json.gz files */}
              {selectedFile && isGzipJsonFile && (
                <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2">
                  <span className="text-slate-300">Treat `.json.gz` as:</span>
                  <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5">
                    <button
                      type="button"
                      onClick={() => setImportKind('bundle')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                        importKind === 'bundle'
                          ? 'bg-sky-500 text-slate-950'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Flightplan Bundle
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportKind('capture')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                        importKind === 'capture'
                          ? 'bg-sky-500 text-slate-950'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Raw Airline Capture
                    </button>
                  </div>
                </div>
              )}

              {/* Bundle Preview or Raw Capture Metadata */}
              {selectedFile && importKind === 'bundle' && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3 space-y-1">
                  <div className="font-semibold text-emerald-200">
                    Detected Portable Flightplan Bundle (`flightplan-bundle/v1`)
                  </div>
                  {bundlePreview ? (
                    <p className="text-[11px] text-slate-300">
                      {bundlePreview.requests} requests · {bundlePreview.awards} awards ·{' '}
                      {bundlePreview.scratchpad} scratchpad pins
                      {bundlePreview.exportedAt ? ` · Exported ${bundlePreview.exportedAt}` : ''}
                    </p>
                  ) : (
                    <p className="text-[11px] text-slate-300">
                      Compressed bundle will be decompressed, validated, and merged idempotently into SQLite.
                    </p>
                  )}
                </div>
              )}

              {selectedFile && importKind === 'capture' && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
                  <div className="font-semibold text-slate-200">
                    Raw Airline Capture Metadata
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        Program
                      </label>
                      <select
                        value={captureEngine}
                        onChange={(e) => handleEngineChange(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100"
                      >
                        {(config?.engines ?? []).map((eng) => (
                          <option key={eng.id} value={eng.id.toUpperCase()}>
                            {eng.id.toUpperCase()} · {eng.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        From (IATA)
                      </label>
                      <input
                        type="text"
                        maxLength={3}
                        value={captureFrom}
                        onChange={(e) => setCaptureFrom(e.target.value.toUpperCase())}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-100 uppercase"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        To (IATA)
                      </label>
                      <input
                        type="text"
                        maxLength={3}
                        value={captureTo}
                        onChange={(e) => setCaptureTo(e.target.value.toUpperCase())}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-100 uppercase"
                      />
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        Depart Date
                      </label>
                      <input
                        type="date"
                        value={captureDate}
                        onChange={(e) => setCaptureDate(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        Pax
                      </label>
                      <select
                        value={captureQty}
                        onChange={(e) => setCaptureQty(Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100"
                      >
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-end pb-1">
                      <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={capturePartners}
                          onChange={(e) => setCapturePartners(e.target.checked)}
                          className="accent-sky-500"
                        />
                        <span>Partners</span>
                      </label>
                    </div>
                  </div>

                  {isHarFile && (
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        HAR URL Substring Match (optional — defaults by program)
                      </label>
                      <input
                        type="text"
                        value={captureUrlMatch}
                        onChange={(e) => setCaptureUrlMatch(e.target.value)}
                        placeholder={harDefaults[captureEngine] ?? 'e.g. availability'}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                      />
                    </div>
                  )}
                </div>
              )}

              {importError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{importError}</span>
                </div>
              )}

              {importNotice && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{importNotice}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl border border-slate-700 bg-slate-950 hover:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-300 transition cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={!selectedFile || !fileBase64 || importBusy}
                  onClick={handleRunImport}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-500 px-4 py-2 text-xs font-semibold text-slate-950 transition cursor-pointer"
                >
                  {importBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ArrowUpFromLine className="w-3.5 h-3.5" />
                  )}
                  {importKind === 'bundle' ? 'Merge Bundle into Cache' : 'Import Airline Capture'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
