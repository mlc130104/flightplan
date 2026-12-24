import { describe, expect, it, vi } from 'vitest'

import type { Engine } from '../src/core/Engine.js'
import { BlockedAccessError, Searcher, SearcherError } from '../src/core/Searcher.js'

class TestSearcher extends Searcher {
  async search(): Promise<void> {}
}

function setup() {
  const trigger = vi.fn()
  const engine = { id: 'test', config: {}, _triggerCooldown: trigger } as unknown as Engine
  return { searcher: new TestSearcher(engine), trigger }
}

const res = (status: number) =>
  ({ status: () => status, url: () => 'https://example.com' }) as never

describe('Searcher.checkResponse', () => {
  it.each([200, 304])('passes on %i', (s) => {
    const { searcher, trigger } = setup()
    expect(() => searcher.checkResponse(res(s))).not.toThrow()
    expect(trigger).not.toHaveBeenCalled()
  })

  it.each([403, 429, 503])('blocks and cools down on %i', (s) => {
    const { searcher, trigger } = setup()
    expect(() => searcher.checkResponse(res(s))).toThrow(BlockedAccessError)
    expect(trigger).toHaveBeenCalledTimes(1)
  })

  it('throws SearcherError without cooldown on 500', () => {
    const { searcher, trigger } = setup()
    expect(() => searcher.checkResponse(res(500))).toThrow(SearcherError)
    expect(() => searcher.checkResponse(res(500))).not.toThrow(BlockedAccessError)
    expect(trigger).not.toHaveBeenCalled()
  })

  it('ignores null response', () => {
    const { searcher, trigger } = setup()
    expect(() => searcher.checkResponse(null)).not.toThrow()
    expect(trigger).not.toHaveBeenCalled()
  })
})
