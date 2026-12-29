import type { EngineConfigSummary, FareDefinition } from '../types.js'
import { DEFAULT_ENGINE_CONFIG, THROTTLING_PROFILES, type ThrottlingProfile } from './consts.js'

export interface EngineValidationConfig {
  minDays: number
  maxDays: number
}

export type WaitUntilState = 'load' | 'domcontentloaded' | 'networkidle' | 'commit'

export interface EngineConfigOptions {
  id: string
  name: string
  homeURL: string
  searchURL: string
  website?: string
  accent?: string
  parserVersion?: string
  waitUntil?: WaitUntilState
  validation?: EngineValidationConfig
  throttling?: ThrottlingProfile
  modifiable?: string[]
  fares: FareDefinition[]
  loginRequired?: boolean
  roundtripOptimized?: boolean
  tripMinDays?: number
  oneWaySupported?: boolean
  publicInUi?: boolean
  /**
   * Empirically live-verified pure virtual IATA metro codes supported by this airline's search transport
   * (e.g. `{ TYO: ['HND', 'NRT'] }`). Unlisted virtual metro codes auto-expand to individual airports.
   */
  supportedMetros?: Record<string, readonly string[]>
}

export class EngineConfig {
  readonly id: string
  readonly name: string
  readonly website: string
  readonly accent: string
  readonly parserVersion: string
  readonly homeURL: string
  readonly searchURL: string
  readonly waitUntil: WaitUntilState
  readonly validation: EngineValidationConfig
  readonly throttling: ThrottlingProfile
  readonly modifiable: readonly string[]
  readonly fares: readonly FareDefinition[]
  readonly loginRequired: boolean
  readonly roundtripOptimized: boolean
  readonly tripMinDays: number
  readonly oneWaySupported: boolean
  readonly publicInUi: boolean
  readonly supportedMetros: Readonly<Record<string, readonly string[]>>

  constructor(options: EngineConfigOptions) {
    if (!/^[A-Z0-9]{2,8}$/i.test(options.id)) {
      throw new Error(`Invalid engine id: ${options.id}`)
    }
    if (!options.name) {
      throw new Error(`EngineConfig(${options.id}): name is required`)
    }
    if (!Array.isArray(options.fares) || options.fares.length === 0) {
      throw new Error(`EngineConfig(${options.id}): fares must be a non-empty array`)
    }

    this.id = options.id.toUpperCase()
    this.name = options.name
    this.homeURL = options.homeURL
    this.searchURL = options.searchURL
    this.website = options.website ?? new URL(options.homeURL).origin
    this.accent = options.accent ?? 'slate'
    this.parserVersion = options.parserVersion ?? `${this.id.toLowerCase()}@0.1`
    this.waitUntil = options.waitUntil ?? DEFAULT_ENGINE_CONFIG.waitUntil
    this.validation = options.validation ?? { minDays: 0, maxDays: 365 }
    this.throttling = options.throttling ?? THROTTLING_PROFILES.normal
    this.modifiable = Object.freeze([...(options.modifiable ?? DEFAULT_ENGINE_CONFIG.modifiable)])
    this.fares = Object.freeze(options.fares.map((f) => Object.freeze({ ...f })))
    this.loginRequired = options.loginRequired ?? DEFAULT_ENGINE_CONFIG.loginRequired
    this.roundtripOptimized = options.roundtripOptimized ?? DEFAULT_ENGINE_CONFIG.roundtripOptimized
    this.tripMinDays = options.tripMinDays ?? DEFAULT_ENGINE_CONFIG.tripMinDays
    this.oneWaySupported = options.oneWaySupported ?? DEFAULT_ENGINE_CONFIG.oneWaySupported
    this.publicInUi = options.publicInUi ?? true

    const normalizedMetros: Record<string, readonly string[]> = {}
    if (options.supportedMetros) {
      for (const [metroCode, members] of Object.entries(options.supportedMetros)) {
        normalizedMetros[metroCode.trim().toUpperCase()] = Object.freeze(
          members.map((m) => m.trim().toUpperCase())
        )
      }
    }
    this.supportedMetros = Object.freeze(normalizedMetros)
  }

  toSummary(): EngineConfigSummary {
    return {
      id: this.id,
      name: this.name,
      website: this.website,
      accent: this.accent,
      fares: this.fares.map((f) => ({ ...f })),
      supportedMetros: Object.fromEntries(
        Object.entries(this.supportedMetros).map(([k, v]) => [k, [...v]])
      )
    }
  }
}
