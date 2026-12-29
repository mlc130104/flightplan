import { EngineConfig } from '../../core/Config.js'
import { CABINS, THROTTLING_PROFILES } from '../../core/consts.js'
import type { EngineModule } from '../registry.js'
import { AVParser } from './parser.js'
import { AVSearcher } from './searcher.js'

export const avConfig = new EngineConfig({
  id: 'AV',
  name: 'LifeMiles',
  homeURL: 'https://www.lifemiles.com/',
  searchURL: 'https://www.lifemiles.com/fly/find',
  accent: 'rose',
  parserVersion: 'av@2.0',
  waitUntil: 'domcontentloaded',
  validation: { minDays: 0, maxDays: 330 },
  throttling: THROTTLING_PROFILES.slow,
  modifiable: ['departDate'],
  loginRequired: true,
  oneWaySupported: true,
  roundtripOptimized: false,
  // Live-verified on TYO & NYC: LifeMiles displays a non-clickable Metropolis header above individual airports.
  // Keep `supportedMetros` empty so `resolveLiveTargetsForEngine()` auto-expands virtual metros to individual airports.
  supportedMetros: {},
  fares: [
    { code: 'FS', cabin: CABINS.first, saver: true, name: 'First Saver' },
    { code: 'FF', cabin: CABINS.first, saver: false, name: 'First Flex' },
    { code: 'CS', cabin: CABINS.business, saver: true, name: 'Business Saver' },
    { code: 'CF', cabin: CABINS.business, saver: false, name: 'Business Flex' },
    { code: 'WS', cabin: CABINS.premium, saver: true, name: 'Premium Economy Saver' },
    { code: 'WF', cabin: CABINS.premium, saver: false, name: 'Premium Economy Flex' },
    { code: 'YS', cabin: CABINS.economy, saver: true, name: 'Economy Saver' },
    { code: 'YF', cabin: CABINS.economy, saver: false, name: 'Economy Flex' }
  ]
})

export const avEngineModule: EngineModule = {
  config: avConfig,
  createSearcher: (engine) => new AVSearcher(engine),
  createParser: (config) => new AVParser(config.id, config)
}
