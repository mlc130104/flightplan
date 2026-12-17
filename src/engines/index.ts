import { cxEngineModule } from './cx/index.js'
import { mockEngineModule } from './mock/index.js'
import { nhEngineModule } from './nh/index.js'
import {
  getEngineModule,
  hasEngineModule,
  listEngineModules,
  registerEngine
} from './registry.js'

registerEngine(nhEngineModule)
registerEngine(cxEngineModule)
registerEngine(mockEngineModule)

export {
  getEngineModule,
  hasEngineModule,
  listEngineModules,
  registerEngine
}
export type { EngineModule } from './registry.js'
