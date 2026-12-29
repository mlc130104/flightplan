import { EngineConfig } from '../../core/Config.js'
import { CABINS, THROTTLING_PROFILES } from '../../core/consts.js'
import type { EngineModule } from '../registry.js'
import { CXParser } from './parser.js'
import { CXSearcher } from './searcher.js'

export const cxConfig = new EngineConfig({
  id: 'CX',
  name: 'Cathay',
  homeURL: 'https://www.cathaypacific.com/cx/en_HK.html',
  searchURL: 'https://www.cathaypacific.com/cx/en_HK/book-a-trip/redeem-flights/redeem-flight-awards.html',
  accent: 'blue',
  parserVersion: 'cx@2.0',
  waitUntil: 'domcontentloaded',
  validation: { minDays: 1, maxDays: 355 },
  throttling: THROTTLING_PROFILES.normal,
  modifiable: ['departDate', 'returnDate'],
  loginRequired: true,
  roundtripOptimized: false,
  supportedMetros: {
    TYO: ['HND', 'NRT']
  },
  fares: [
    { code: 'FS', cabin: CABINS.first, saver: true, name: 'First Standard' },
    { code: 'F1', cabin: CABINS.first, saver: false, name: 'First Choice' },
    { code: 'F2', cabin: CABINS.first, saver: false, name: 'First Tailored' },
    { code: 'CS', cabin: CABINS.business, saver: true, name: 'Business Standard' },
    { code: 'C1', cabin: CABINS.business, saver: false, name: 'Business Choice' },
    { code: 'C2', cabin: CABINS.business, saver: false, name: 'Business Tailored' },
    { code: 'WS', cabin: CABINS.premium, saver: true, name: 'Prem. Econ. Standard' },
    { code: 'W1', cabin: CABINS.premium, saver: false, name: 'Prem. Econ. Choice' },
    { code: 'W2', cabin: CABINS.premium, saver: false, name: 'Prem. Econ. Tailored' },
    { code: 'YS', cabin: CABINS.economy, saver: true, name: 'Economy Standard' },
    { code: 'Y1', cabin: CABINS.economy, saver: false, name: 'Economy Choice' },
    { code: 'Y2', cabin: CABINS.economy, saver: false, name: 'Economy Tailored' }
  ]
})

export const cxEngineModule: EngineModule = {
  config: cxConfig,
  createSearcher: (engine) => new CXSearcher(engine),
  createParser: (config) => new CXParser(config.id, config)
}
