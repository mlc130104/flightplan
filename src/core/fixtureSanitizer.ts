import fs from 'node:fs'
import path from 'node:path'

export type AllowlistSpec =
  | true
  | { [key: string]: AllowlistSpec }
  | [AllowlistSpec]

export interface FixtureViolation {
  file: string
  rule: string
  line: number | null
  message: string
}

export const SYNTHETIC_PII_CANARY = 'FLIGHTPLAN_SYNTHETIC_PII_CANARY'

const ALLOWED_EXTENSIONS = new Set(['.json', '.html', '.txt', '.md'])

const SECRET_RULES: Array<{ rule: string; pattern: RegExp; message: string }> = [
  {
    rule: 'synthetic-canary',
    pattern: /FLIGHTPLAN_SYNTHETIC_PII_CANARY/i,
    message: 'Contains synthetic PII canary marker'
  },
  {
    rule: 'email-address',
    pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
    message: 'Contains unredacted email address'
  },
  {
    rule: 'auth-header',
    pattern: /(?:^|[\s"'`,{])authorization\s*[:=]\s*["']?(?:bearer|basic)\s+[A-Za-z0-9._~+/-]+=*/i,
    message: 'Contains authorization header or bearer token'
  },
  {
    rule: 'cookie-header',
    pattern: /(?:^|[\s"'`,{])(?:set-)?cookie\s*[:=]\s*["']?[^"'\r\n;]+=/i,
    message: 'Contains HTTP Cookie or Set-Cookie header'
  },
  {
    rule: 'session-token',
    pattern:
      /(?:_abck|bm_sz|ak_bmsc|JSESSIONID|PHPSESSID|_fs_cd_cp_[A-Za-z0-9_-]+|TS01[0-9a-f]{6,}|rfhtkn|idtknhint|sift-sessionID|appSessionNX|_bcnctkn|ba_client_sessionId)\s*=/i,
    message: 'Contains session or anti-bot cookie token'
  },
  {
    rule: 'jwt-token',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
    message: 'Contains JWT token'
  },
  {
    rule: 'member-ffp-field',
    pattern:
      /["']?(?:frequentFlyer|memberNumber|amcNumber|membershipNo|ffpNumber|passportNumber|dateOfBirth|phoneNumber|passengerName)["']?\s*[:=]\s*["'][^"'\r\n]{2,}["']/i,
    message: 'Contains unredacted frequent-flyer or passenger PII field'
  }
]

/**
 * Recursively retains only allowlisted keys/shapes from an object or array.
 */
export function pickAllowlist(value: unknown, spec: AllowlistSpec): unknown {
  if (spec === true) {
    return value
  }
  if (Array.isArray(spec)) {
    if (!Array.isArray(value)) return []
    const itemSpec = spec[0]
    return value.map((item) => pickAllowlist(item, itemSpec))
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const source = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, childSpec] of Object.entries(spec)) {
    if (key in source && source[key] !== undefined) {
      out[key] = pickAllowlist(source[key], childSpec)
    }
  }
  return out
}

/**
 * Deterministic pseudonymizer so linked records share consistent anonymized IDs.
 */
export class Pseudonymizer {
  private readonly maps = new Map<string, Map<string, string>>()

  mapId(category: string, rawValue: string): string {
    const cat = category.trim().toUpperCase()
    let catMap = this.maps.get(cat)
    if (!catMap) {
      catMap = new Map<string, string>()
      this.maps.set(cat, catMap)
    }
    const existing = catMap.get(rawValue)
    if (existing) return existing
    const seq = String(catMap.size + 1).padStart(3, '0')
    const token = `ANON_${cat}_${seq}`
    catMap.set(rawValue, token)
    return token
  }
}

function safeDecodeVariants(text: string): string[] {
  const variants = [text]
  try {
    const urlDecoded = decodeURIComponent(text)
    if (urlDecoded !== text) {
      variants.push(urlDecoded)
    }
  } catch {
    // ignore malformed percent sequences
  }
  const unicodeUnescaped = text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  )
  if (unicodeUnescaped !== text) {
    variants.push(unicodeUnescaped)
  }
  return variants
}

function isLikelyBinary(buffer: Buffer): boolean {
  if (buffer.includes(0)) return true
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096))
  let suspicious = 0
  for (const byte of sample) {
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) {
      suspicious += 1
    }
  }
  return sample.length > 0 && suspicious / sample.length > 0.05
}

/**
 * Scans a fixture buffer for disallowed binaries, PII, cookies, or tokens.
 * Violation objects intentionally omit the matched value so secrets/canaries are never leaked.
 */
export function scanFixtureBuffer(
  buffer: Buffer,
  filePath: string,
  extraCanaries: string[] = []
): FixtureViolation[] {
  const ext = path.extname(filePath).toLowerCase()
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return [
      {
        file: filePath,
        rule: 'disallowed-extension',
        line: null,
        message: `Disallowed fixture extension (${ext || 'none'})`
      }
    ]
  }

  if (isLikelyBinary(buffer)) {
    return [
      {
        file: filePath,
        rule: 'binary-payload',
        line: null,
        message: 'Unrecognized binary payload detected in fixture'
      }
    ]
  }

  const text = buffer.toString('utf8')
  const violations: FixtureViolation[] = []
  const seen = new Set<string>()

  const checkText = (variant: string) => {
    const lines = variant.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      for (const { rule, pattern, message } of SECRET_RULES) {
        if (pattern.test(line)) {
          const key = `${rule}:${i + 1}`
          if (!seen.has(key)) {
            seen.add(key)
            violations.push({
              file: filePath,
              rule,
              line: i + 1,
              message
            })
          }
        }
      }
      for (let c = 0; c < extraCanaries.length; c++) {
        const canary = extraCanaries[c]
        if (canary && line.includes(canary)) {
          const key = `extra-canary-${c}:${i + 1}`
          if (!seen.has(key)) {
            seen.add(key)
            violations.push({
              file: filePath,
              rule: 'synthetic-canary',
              line: i + 1,
              message: 'Contains prohibited synthetic marker'
            })
          }
        }
      }
    }
  }

  for (const variant of safeDecodeVariants(text)) {
    checkText(variant)
  }

  return violations
}

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full))
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

export function scanFixtureDirectory(
  dir: string,
  extraCanaries: string[] = []
): FixtureViolation[] {
  const files = listFilesRecursive(dir)
  const violations: FixtureViolation[] = []
  for (const file of files) {
    const buf = fs.readFileSync(file)
    violations.push(...scanFixtureBuffer(buf, file, extraCanaries))
  }
  return violations
}
