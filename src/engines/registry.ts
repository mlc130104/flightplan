import type { EngineConfig } from '../core/Config.js'
import type { Engine } from '../core/Engine.js'
import type { Parser } from '../core/Parser.js'
import type { Searcher } from '../core/Searcher.js'

export interface EngineModule {
  config: EngineConfig
  createSearcher: (engine: Engine) => Searcher
  createParser: (config: EngineConfig) => Parser
}

const modules = new Map<string, EngineModule>()

export function registerEngine(module: EngineModule): void {
  modules.set(module.config.id.toUpperCase(), module)
}

export function getEngineModule(id: string): EngineModule {
  const key = id.trim().toUpperCase()
  const mod = modules.get(key)
  if (!mod) {
    throw new Error(`No Engine registered for id: ${id}`)
  }
  return mod
}

export function hasEngineModule(id: string): boolean {
  return modules.has(id.trim().toUpperCase())
}

export function listEngineModules(options?: { publicOnly?: boolean }): EngineModule[] {
  const all = [...modules.values()]
  if (options?.publicOnly) {
    return all.filter((m) => m.config.publicInUi)
  }
  return all.sort((a, b) => a.config.id.localeCompare(b.config.id))
}
