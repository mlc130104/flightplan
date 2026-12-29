import { EngineConfig } from '../../core/Config.js'
import { CABINS, THROTTLING_PROFILES } from '../../core/consts.js'
import type { EngineModule } from '../registry.js'
import { ASParser } from './parser.js'
import { ASSearcher } from './searcher.js'

export const asConfig = new EngineConfig({
  id: 'AS',
  name: 'Atmos Rewards',
  homeURL: 'https://www.alaskaair.com/',
  searchURL: 'https://www.alaskaair.com/search/results',
  accent: 'teal',
  parserVersion: 'as@2.0',
  waitUntil: 'domcontentloaded',
  validation: { minDays: 0, maxDays: 331 },
  throttling: THROTTLING_PROFILES.normal,
  modifiable: ['departDate'],
  loginRequired: false,
  oneWaySupported: true,
  roundtripOptimized: false,
  supportedMetros: {
    TYO: ['HND', 'NRT']
  },
  fares: [
    { code: 'FS', cabin: CABINS.first, saver: true, name: 'First Saver' },
    { code: 'FF', cabin: CABINS.first, saver: false, name: 'First Flex' },
    { code: 'CS', cabin: CABINS.business, saver: true, name: 'Partner Business Saver' },
    { code: 'CF', cabin: CABINS.business, saver: false, name: 'Business Flex' },
    { code: 'WS', cabin: CABINS.premium, saver: true, name: 'Premium Saver' },
    { code: 'WF', cabin: CABINS.premium, saver: false, name: 'Premium Flex' },
    { code: 'YS', cabin: CABINS.economy, saver: true, name: 'Main Saver' },
    { code: 'YF', cabin: CABINS.economy, saver: false, name: 'Main Flex' }
  ]
})

export const asEngineModule: EngineModule = {
  config: asConfig,
  createSearcher: (engine) => new ASSearcher(engine),
  createParser: (config) => new ASParser(config.id, config)
}
