import type { Cabin } from '../types.js'

export const CABINS = Object.freeze({
  first: 'first' as Cabin,
  business: 'business' as Cabin,
  premium: 'premium' as Cabin,
  economy: 'economy' as Cabin
})

export const CABIN_CODES = Object.freeze({
  first: 'F',
  business: 'J',
  premium: 'W',
  economy: 'Y'
} as const)

export const CABIN_ORDER: readonly Cabin[] = Object.freeze([
  'first',
  'business',
  'premium',
  'economy'
])

export interface ThrottlingProfile {
  delayBetweenRequests: [string, string]
  requestsPerHour: number
  restPeriod: [string, string]
}

export const THROTTLING_PROFILES: Record<'slow' | 'normal' | 'fast', ThrottlingProfile> = {
  slow: {
    delayBetweenRequests: ['00:30', '00:45'],
    requestsPerHour: 45,
    restPeriod: ['10:00', '25:00']
  },
  normal: {
    delayBetweenRequests: ['00:20', '00:30'],
    requestsPerHour: 60,
    restPeriod: ['15:00', '30:00']
  },
  fast: {
    delayBetweenRequests: ['00:05', '00:20'],
    requestsPerHour: 90,
    restPeriod: ['20:00', '40:00']
  }
}

export const DEFAULT_ENGINE_CONFIG = {
  waitUntil: 'networkidle' as const,
  roundtripOptimized: true,
  tripMinDays: 3,
  oneWaySupported: true,
  loginRequired: false,
  modifiable: [] as string[]
}

export const DEFAULT_ENGINE_OPTIONS = {
  headless: false,
  throttle: true,
  timeoutMs: 90_000,
  verbose: true
}
