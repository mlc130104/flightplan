/**
 * Pure, zero-`eval` deserializers for Alaska Airlines (Atmos Rewards) SvelteKit 2 payloads:
 * 1. `text/sveltekit-data` NDJSON (`GET /search/results/__data.json`) using `devalue` pointer arrays
 * 2. Initial SSR inline `<script>` (`__sveltekit_<hash>.resolve(id, () => [...])`) using `devalue.uneval` literals
 */

const DEVALUE_UNDEFINED = -1
const DEVALUE_NAN = -2
const DEVALUE_POSITIVE_INFINITY = -3
const DEVALUE_NEGATIVE_INFINITY = -4
const DEVALUE_NEGATIVE_ZERO = -5

/**
 * Unflattens a SvelteKit / `devalue` pointer-indexed array into plain JS values.
 */
export function unflattenDevalue(
  table: readonly unknown[],
  chunks: ReadonlyMap<number, unknown> = new Map()
): unknown {
  if (!Array.isArray(table) || table.length === 0) {
    return null
  }

  const memo = new Map<number, unknown>()

  const hydrate = (index: number): unknown => {
    if (index === DEVALUE_UNDEFINED) return undefined
    if (index === DEVALUE_NAN) return Number.NaN
    if (index === DEVALUE_POSITIVE_INFINITY) return Number.POSITIVE_INFINITY
    if (index === DEVALUE_NEGATIVE_INFINITY) return Number.NEGATIVE_INFINITY
    if (index === DEVALUE_NEGATIVE_ZERO) return -0

    if (index < 0 || index >= table.length) {
      return undefined
    }
    if (memo.has(index)) {
      return memo.get(index)
    }

    const raw = table[index]
    if (raw === null || typeof raw !== 'object') {
      memo.set(index, raw)
      return raw
    }

    if (Array.isArray(raw)) {
      if (raw.length > 0 && typeof raw[0] === 'string') {
        const tag = raw[0]
        switch (tag) {
          case 'Promise': {
            const chunkId = Number(raw[1])
            const resolved = chunks.has(chunkId) ? chunks.get(chunkId) : undefined
            memo.set(index, resolved)
            return resolved
          }
          case 'Date':
          case 'URL':
          case 'RegExp': {
            const str = String(raw[1] ?? '')
            memo.set(index, str)
            return str
          }
          case 'BigInt': {
            const num = Number(raw[1])
            memo.set(index, num)
            return num
          }
          case 'Set': {
            const arr: unknown[] = []
            memo.set(index, arr)
            for (let i = 1; i < raw.length; i++) {
              const entry = raw[i]
              arr.push(typeof entry === 'number' ? hydrate(entry) : entry)
            }
            return arr
          }
          case 'Map': {
            const out: Record<string, unknown> = {}
            memo.set(index, out)
            for (let i = 1; i + 1 < raw.length; i += 2) {
              const kIdx = raw[i]
              const vIdx = raw[i + 1]
              const k = typeof kIdx === 'number' ? hydrate(kIdx) : kIdx
              const v = typeof vIdx === 'number' ? hydrate(vIdx) : vIdx
              if (k !== undefined && k !== null) {
                out[String(k)] = v
              }
            }
            return out
          }
          case 'Null':
          case 'Object': {
            const inner = raw[1]
            if (typeof inner === 'number') {
              const val = hydrate(inner)
              memo.set(index, val)
              return val
            }
            if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
              const out: Record<string, unknown> = {}
              memo.set(index, out)
              for (const [k, vIdx] of Object.entries(inner as Record<string, unknown>)) {
                const v = typeof vIdx === 'number' ? hydrate(vIdx) : vIdx
                if (v !== undefined) out[k] = v
              }
              return out
            }
            memo.set(index, inner)
            return inner
          }
          default:
            break
        }
      }

      const arr: unknown[] = []
      memo.set(index, arr)
      for (const item of raw) {
        arr.push(typeof item === 'number' ? hydrate(item) : item)
      }
      return arr
    }

    const out: Record<string, unknown> = {}
    memo.set(index, out)
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      const resolved = typeof val === 'number' ? hydrate(val) : val
      if (resolved !== undefined) {
        out[key] = resolved
      }
    }
    return out
  }

  return hydrate(0)
}

interface SvelteKitNdjsonMessage {
  type?: string
  id?: number
  data?: unknown[]
  nodes?: Array<{ type?: string; data?: unknown[] } | null>
}

function collectFlightPayloads(node: unknown, found: Record<string, unknown>[]): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) {
      collectFlightPayloads(item, found)
    }
    return
  }

  const obj = node as Record<string, unknown>
  if (Array.isArray(obj.rows)) {
    found.push(obj)
    return
  }

  for (const child of Object.values(obj)) {
    if (child && typeof child === 'object') {
      collectFlightPayloads(child, found)
    }
  }
}

/**
 * Decodes SvelteKit 2 `__data.json` NDJSON text (or pre-split JSON line objects)
 * into canonical `{ departureStation?, arrivalStation?, rows: [...] }` payloads.
 */
export function decodeSvelteKitDataNdjson(
  input: string | readonly unknown[]
): Record<string, unknown>[] {
  const messages: SvelteKitNdjsonMessage[] = []

  if (typeof input === 'string') {
    for (const line of input.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || !trimmed.startsWith('{')) continue
      messages.push(JSON.parse(trimmed) as SvelteKitNdjsonMessage)
    }
  } else {
    for (const item of input) {
      if (item && typeof item === 'object') {
        messages.push(item as SvelteKitNdjsonMessage)
      }
    }
  }

  // Resolve streamed Promise chunks first (`{"type":"chunk","id":1,"data":[...]}`)
  const chunkMap = new Map<number, unknown>()
  const chunkMessages = messages.filter(
    (m) => m.type === 'chunk' && typeof m.id === 'number' && Array.isArray(m.data)
  )
  // Iterate chunks in reverse-then-forward order or two passes so nested chunk promises resolve cleanly
  for (let pass = 0; pass < 2; pass++) {
    for (const chunk of chunkMessages) {
      chunkMap.set(chunk.id!, unflattenDevalue(chunk.data!, chunkMap))
    }
  }

  const payloads: Record<string, unknown>[] = []

  for (const msg of messages) {
    if (msg.type === 'data' && Array.isArray(msg.nodes)) {
      for (const node of msg.nodes) {
        if (node && node.type === 'data' && Array.isArray(node.data)) {
          const hydrated = unflattenDevalue(node.data, chunkMap)
          collectFlightPayloads(hydrated, payloads)
        }
      }
    }
  }

  // Also check standalone chunks directly in case `rows` was only emitted inside a chunk
  if (payloads.length === 0) {
    for (const val of chunkMap.values()) {
      collectFlightPayloads(val, payloads)
    }
  }

  return payloads
}

/**
 * Recursive-descent parser for `devalue.uneval` JS data literals inside SSR `<script>` blocks.
 * Never calls `eval` or `new Function`.
 */
export function parseUnevalJsLiteral(source: string, startOffset = 0): {
  value: unknown
  nextOffset: number
} {
  let pos = startOffset
  const len = source.length

  const skipWsAndComments = (): void => {
    while (pos < len) {
      const ch = source.charCodeAt(pos)
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
        pos++
        continue
      }
      if (source[pos] === '/' && source[pos + 1] === '/') {
        pos += 2
        while (pos < len && source[pos] !== '\n') pos++
        continue
      }
      if (source[pos] === '/' && source[pos + 1] === '*') {
        pos += 2
        while (pos + 1 < len && !(source[pos] === '*' && source[pos + 1] === '/')) pos++
        pos += 2
        continue
      }
      break
    }
  }

  const parseString = (quote: string): string => {
    pos++ // skip opening quote
    let out = ''
    while (pos < len) {
      const ch = source[pos++]
      if (ch === quote) return out
      if (ch === '\\') {
        const esc = source[pos++]
        switch (esc) {
          case 'n':
            out += '\n'
            break
          case 'r':
            out += '\r'
            break
          case 't':
            out += '\t'
            break
          case 'b':
            out += '\b'
            break
          case 'f':
            out += '\f'
            break
          case 'x': {
            const hex = source.slice(pos, pos + 2)
            pos += 2
            out += String.fromCharCode(Number.parseInt(hex, 16))
            break
          }
          case 'u': {
            if (source[pos] === '{') {
              const close = source.indexOf('}', pos + 1)
              const hex = source.slice(pos + 1, close)
              pos = close + 1
              out += String.fromCodePoint(Number.parseInt(hex, 16))
            } else {
              const hex = source.slice(pos, pos + 4)
              pos += 4
              out += String.fromCharCode(Number.parseInt(hex, 16))
            }
            break
          }
          default:
            out += esc ?? ''
            break
        }
      } else {
        out += ch
      }
    }
    throw new Error('Unterminated string literal in SSR payload')
  }

  const isIdentStart = (c: string): boolean => /[A-Za-z_$]/.test(c)
  const isIdentPart = (c: string): boolean => /[A-Za-z0-9_$]/.test(c)

  const parseIdentifier = (): string => {
    const start = pos
    pos++
    while (pos < len && isIdentPart(source[pos])) pos++
    return source.slice(start, pos)
  }

  const parseNumber = (): number => {
    const match = /^-?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(
      source.slice(pos)
    )
    if (!match) {
      throw new Error(`Invalid numeric literal at offset ${pos}`)
    }
    pos += match[0].length
    return Number(match[0])
  }

  const parseValue = (): unknown => {
    skipWsAndComments()
    if (pos >= len) return undefined

    const ch = source[pos]

    if (ch === '"' || ch === "'") {
      return parseString(ch)
    }

    if (ch === '[') {
      pos++
      const arr: unknown[] = []
      while (pos < len) {
        skipWsAndComments()
        if (source[pos] === ']') {
          pos++
          return arr
        }
        if (source[pos] === ',') {
          arr.push(undefined)
          pos++
          continue
        }
        arr.push(parseValue())
        skipWsAndComments()
        if (source[pos] === ',') {
          pos++
        }
      }
      throw new Error('Unterminated array literal in SSR payload')
    }

    if (ch === '{') {
      pos++
      const obj: Record<string, unknown> = {}
      while (pos < len) {
        skipWsAndComments()
        if (source[pos] === '}') {
          pos++
          return obj
        }
        let key: string
        const kCh = source[pos]
        if (kCh === '"' || kCh === "'") {
          key = parseString(kCh)
        } else if (isIdentStart(kCh)) {
          key = parseIdentifier()
        } else if (/[0-9]/.test(kCh)) {
          key = String(parseNumber())
        } else {
          throw new Error(`Unexpected object key token "${kCh}" at offset ${pos}`)
        }
        skipWsAndComments()
        if (source[pos] !== ':') {
          throw new Error(`Expected ":" after key "${key}" at offset ${pos}`)
        }
        pos++
        const val = parseValue()
        if (val !== undefined) {
          obj[key] = val
        }
        skipWsAndComments()
        if (source[pos] === ',') {
          pos++
        }
      }
      throw new Error('Unterminated object literal in SSR payload')
    }

    if (ch === '!') {
      pos++
      const operand = parseValue()
      return !operand
    }

    if (ch === '-' && source.startsWith('-Infinity', pos)) {
      pos += '-Infinity'.length
      return Number.NEGATIVE_INFINITY
    }

    if (ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) {
      return parseNumber()
    }

    if (isIdentStart(ch)) {
      const ident = parseIdentifier()
      if (ident === 'true') return true
      if (ident === 'false') return false
      if (ident === 'null') return null
      if (ident === 'undefined') return undefined
      if (ident === 'NaN') return Number.NaN
      if (ident === 'Infinity') return Number.POSITIVE_INFINITY
      if (ident === 'void') {
        parseValue()
        return undefined
      }
      if (ident === 'new') {
        skipWsAndComments()
        const ctor = parseIdentifier()
        skipWsAndComments()
        if (source[pos] === '(') {
          pos++
          const arg = source[pos] !== ')' ? parseValue() : undefined
          skipWsAndComments()
          if (source[pos] === ')') pos++
          if (ctor === 'Date' && arg !== undefined) {
            return typeof arg === 'number' ? new Date(arg).toISOString() : String(arg)
          }
          return arg
        }
      }
      return undefined
    }

    throw new Error(`Unexpected token "${ch}" in SSR literal at offset ${pos}`)
  }

  const value = parseValue()
  return { value, nextOffset: pos }
}

/**
 * Extracts flight result payloads (`{ departureStation?, arrivalStation?, rows: [...] }`)
 * from SvelteKit SSR HTML containing `__sveltekit_<hash>.resolve(id, () => [...])` or `kit.start(...)`.
 */
export function extractSsrFlightResultsFromHtml(html: string): Record<string, unknown>[] {
  const payloads: Record<string, unknown>[] = []
  const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
  let scriptMatch: RegExpExecArray | null

  while ((scriptMatch = scriptRegex.exec(html)) !== null) {
    const body = scriptMatch[1]
    if (!body.includes('rows') || (!body.includes('atmosPoints') && !body.includes('solutions'))) {
      continue
    }

    // 1. Match `__sveltekit_<hash>.resolve(<id>, () => <literal>)`
    const resolveRegex = /__sveltekit_\w+\.resolve\(\s*\d+\s*,\s*(?:\(\)\s*=>|function\s*\(\)\s*\{\s*return)\s*/g
    let resMatch: RegExpExecArray | null
    while ((resMatch = resolveRegex.exec(body)) !== null) {
      const literalStart = resMatch.index + resMatch[0].length
      try {
        const { value } = parseUnevalJsLiteral(body, literalStart)
        collectFlightPayloads(value, payloads)
      } catch {
        // continue scanning remaining resolve calls
      }
    }

    // 2. Fallback: locate object literals containing `rows:` directly if SvelteKit embedded inline `data:[...]`
    if (payloads.length === 0) {
      const dataRegex = /\bdata\s*:\s*\[/g
      let dataMatch: RegExpExecArray | null
      while ((dataMatch = dataRegex.exec(body)) !== null) {
        const arrStart = body.indexOf('[', dataMatch.index)
        if (arrStart === -1) continue
        try {
          const { value } = parseUnevalJsLiteral(body, arrStart)
          collectFlightPayloads(value, payloads)
        } catch {
          // ignore non-matching arrays
        }
      }
    }
  }

  return payloads
}
