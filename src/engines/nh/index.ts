import { EngineConfig } from '../../core/Config.js'
import { CABINS, THROTTLING_PROFILES } from '../../core/consts.js'
import type { EngineModule } from '../registry.js'
import { NHParser } from './parser.js'
import { NHSearcher } from './searcher.js'

export const nhConfig = new EngineConfig({
  id: 'NH',
  name: 'ANA Mileage Club',
  homeURL: 'https://www.ana.co.jp/en/us/',
  searchURL: 'https://www.ana.co.jp/en/us/',
  accent: 'emerald',
  parserVersion: 'nh@2.0',
  waitUntil: 'domcontentloaded',
  validation: { minDays: 1, maxDays: 355 },
  throttling: THROTTLING_PROFILES.slow,
  loginRequired: true,
  roundtripOptimized: false,
  modifiable: ['departDate', 'returnDate'],
  supportedMetros: {
    TYO: ['HND', 'NRT']
  },
  fares: [
    { code: 'FS', cabin: CABINS.first, saver: true, name: 'First' },
    { code: 'CS', cabin: CABINS.business, saver: true, name: 'Business' },
    { code: 'WS', cabin: CABINS.premium, saver: true, name: 'Premium Economy' },
    { code: 'YS', cabin: CABINS.economy, saver: true, name: 'Economy' }
  ]
})

export const nhEngineModule: EngineModule = {
  config: nhConfig,
  createSearcher: (engine) => new NHSearcher(engine),
  createParser: (config) => new NHParser(config.id, config)
}
