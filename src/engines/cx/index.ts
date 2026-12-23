import type { Page } from 'playwright'

import { EngineConfig } from '../../core/Config.js'
import { CABINS, THROTTLING_PROFILES } from '../../core/consts.js'
import type { Engine } from '../../core/Engine.js'
import type { Query } from '../../core/Query.js'
import type { Results } from '../../core/Results.js'
import { Searcher } from '../../core/Searcher.js'
import type { EngineModule } from '../registry.js'
import { CXParser } from './parser.js'

export const cxConfig = new EngineConfig({
  id: 'CX',
  name: 'Cathay',
  homeURL: 'https://www.cathaypacific.com/cx/en_HK.html',
  searchURL: 'https://www.cathaypacific.com/cx/en_HK/book-a-trip/redeem-flights/redeem-flight-awards.html',
  accent: 'blue',
  parserVersion: 'cx@1.0',
  waitUntil: 'domcontentloaded',
  validation: { minDays: 1, maxDays: 355 },
  throttling: THROTTLING_PROFILES.fast,
  loginRequired: true,
  roundtripOptimized: false,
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

class CxSearcherPlaceholder extends Searcher {
  constructor(engine: Engine) {
    super(engine)
  }

  async isLoggedIn(_page: Page): Promise<boolean> {
    // Full login detection will be implemented in Milestone 6B
    return false
  }

  async search(_page: Page, _query: Query, _results: Results): Promise<void> {
    throw new Error('CX live searcher will be implemented in Milestone 6B')
  }
}

export const cxEngineModule: EngineModule = {
  config: cxConfig,
  createSearcher: (engine) => new CxSearcherPlaceholder(engine),
  createParser: (config) => new CXParser(config.id, config)
}
