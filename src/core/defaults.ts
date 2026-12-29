import type { Cabin } from '../types.js'

export const DEFAULT_SEARCH_SETTINGS = Object.freeze({
  oneWay: true,
  partners: true,
  cabin: 'economy' as Cabin,
  quantity: 1,
  freshnessTtlHours: 6,
  freshnessTtlMinutes: 6 * 60
})

export type ExportFormat = 'json' | 'csv'
export type ExportScope = 'all' | 'filtered'

export const DEFAULT_EXPORT_SETTINGS = Object.freeze({
  scope: 'all' as ExportScope,
  format: 'json' as ExportFormat,
  includeWaitlisted: true,
  includeScratchpad: true,
  gzip: false
})

/**
 * Default URL substrings used to locate the single target availability response
 * when importing a DevTools `.har` file in either GUI or CLI.
 */
export const DEFAULT_HAR_URL_MATCH_BY_ENGINE: Readonly<Record<string, string>> = Object.freeze({
  CX: 'availability',
  NH: 'award_search',
  AS: '__data.json',
  AV: 'find-flight-private',
  BA: 'redeem/execclub'
})

export function defaultHarUrlMatchForEngine(engineId: string): string {
  return DEFAULT_HAR_URL_MATCH_BY_ENGINE[engineId.trim().toUpperCase()] ?? ''
}
