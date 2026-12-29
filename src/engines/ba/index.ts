import { EngineConfig } from '../../core/Config.js'
import { CABINS, THROTTLING_PROFILES } from '../../core/consts.js'
import type { EngineModule } from '../registry.js'
import { BAParser } from './parser.js'
import { BASearcher } from './searcher.js'

export const baConfig = new EngineConfig({
  id: 'BA',
  name: 'British Airways Club',
  homeURL: 'https://www.britishairways.com/',
  searchURL:
    'https://www.britishairways.com/travel/redeem/execclub/_gf/en_hk?eId=106019&tab_selected=redeem&redemption_type=STD_RED',
  accent: 'indigo',
  parserVersion: 'ba@2.0',
  waitUntil: 'domcontentloaded',
  validation: { minDays: 0, maxDays: 354 },
  throttling: THROTTLING_PROFILES.normal,
  modifiable: ['departDate'],
  loginRequired: true,
  oneWaySupported: true,
  roundtripOptimized: false,
  // Live-verified Dec 27 via `ul#destChoices > li[id="<CODE>"]` and `LON -> NYC` results across LHR/LCY -> JFK/EWR
  supportedMetros: {
    LON: ['LHR', 'LGW', 'LCY', 'STN', 'LTN'],
    NYC: ['JFK', 'EWR', 'LGA'],
    TYO: ['HND', 'NRT']
  },
  fares: [
    { code: 'FS', cabin: CABINS.first, saver: true, name: 'First (Off-Peak)' },
    { code: 'FF', cabin: CABINS.first, saver: false, name: 'First (Peak)' },
    { code: 'CS', cabin: CABINS.business, saver: true, name: 'Club World / Europe (Off-Peak)' },
    { code: 'CF', cabin: CABINS.business, saver: false, name: 'Club World / Europe (Peak)' },
    { code: 'WS', cabin: CABINS.premium, saver: true, name: 'World Traveller Plus (Off-Peak)' },
    { code: 'WF', cabin: CABINS.premium, saver: false, name: 'World Traveller Plus (Peak)' },
    { code: 'YS', cabin: CABINS.economy, saver: true, name: 'World / Euro Traveller (Off-Peak)' },
    { code: 'YF', cabin: CABINS.economy, saver: false, name: 'World / Euro Traveller (Peak)' }
  ]
})

export const baEngineModule: EngineModule = {
  config: baConfig,
  createSearcher: (engine) => new BASearcher(engine),
  createParser: (config) => new BAParser(config.id, config)
}
