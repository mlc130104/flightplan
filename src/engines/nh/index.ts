import type { Page } from 'playwright'

import { EngineConfig } from '../../core/Config.js'
import { CABINS, THROTTLING_PROFILES } from '../../core/consts.js'
import type { Engine } from '../../core/Engine.js'
import type { Query } from '../../core/Query.js'
import type { Results } from '../../core/Results.js'
import { Searcher } from '../../core/Searcher.js'
import type { EngineModule } from '../registry.js'
import { NHParser } from './parser.js'

export const nhConfig = new EngineConfig({
  id: 'NH',
  name: 'ANA Mileage Club',
  homeURL: 'https://www.ana.co.jp/en/us/',
  searchURL: 'https://www.ana.co.jp/en/us/',
  accent: 'emerald',
  parserVersion: 'nh@1.0',
  waitUntil: 'domcontentloaded',
  validation: { minDays: 1, maxDays: 355 },
  throttling: THROTTLING_PROFILES.fast,
  loginRequired: true,
  roundtripOptimized: false,
  fares: [
    { code: 'FS', cabin: CABINS.first, saver: true, name: 'First' },
    { code: 'CS', cabin: CABINS.business, saver: true, name: 'Business' },
    { code: 'WS', cabin: CABINS.premium, saver: true, name: 'Premium Economy' },
    { code: 'YS', cabin: CABINS.economy, saver: true, name: 'Economy' }
  ]
})

class NhSearcherPlaceholder extends Searcher {
  constructor(engine: Engine) {
    super(engine)
  }

  async isLoggedIn(_page: Page): Promise<boolean> {
    // Full login detection will be implemented in Milestone 5B
    return false
  }

  async search(_page: Page, _query: Query, _results: Results): Promise<void> {
    throw new Error('NH live searcher will be implemented in Milestone 5B')
  }
}

export const nhEngineModule: EngineModule = {
  config: nhConfig,
  createSearcher: (engine) => new NhSearcherPlaceholder(engine),
  createParser: (config) => new NHParser(config.id, config)
}
