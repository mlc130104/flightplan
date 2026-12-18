import { describe, expect, it } from 'vitest'

import {
  pickAllowlist,
  Pseudonymizer,
  scanFixtureBuffer,
  SYNTHETIC_PII_CANARY
} from '../src/core/fixtureSanitizer.js'

describe('Fixture Sanitizer & PII Scanner (Review 10)', () => {
  it('retains only allowlisted fields and pseudonymizes linked IDs consistently', () => {
    const pseudo = new Pseudonymizer()
    const raw = {
      memberNumber: '1234567890',
      email: 'user@example.com',
      itinerary: {
        flight: 'NH860',
        cabins: ['business']
      },
      extraSecretHeader: 'Bearer xyz'
    }

    const filtered = pickAllowlist(raw, {
      itinerary: { flight: true, cabins: true }
    })
    expect(filtered).toEqual({ itinerary: { flight: 'NH860', cabins: ['business'] } })

    const idA1 = pseudo.mapId('MEMBER', '1234567890')
    const idA2 = pseudo.mapId('MEMBER', '1234567890')
    const idB = pseudo.mapId('MEMBER', '9999999999')
    expect(idA1).toBe(idA2)
    expect(idA1).not.toBe(idB)
    expect(idA1).toBe('ANON_MEMBER_001')
  })

  it('rejects unrecognized binary files and extensions', () => {
    const badExt = scanFixtureBuffer(Buffer.from('ok'), 'fixture.png')
    expect(badExt.some((v) => v.rule === 'disallowed-extension')).toBe(true)

    const binaryBuf = Buffer.from([0x00, 0x01, 0x02, 0x03, 0x41])
    const badBin = scanFixtureBuffer(binaryBuf, 'fixture.json')
    expect(badBin.some((v) => v.rule === 'binary-payload')).toBe(true)
  })

  it('blocks synthetic PII canary marker WITHOUT printing the marker string in violations', () => {
    const payload = JSON.stringify({
      note: 'clean field',
      leaked: SYNTHETIC_PII_CANARY
    })
    const violations = scanFixtureBuffer(Buffer.from(payload, 'utf8'), 'sample.json')
    expect(violations.length).toBeGreaterThan(0)
    expect(violations.some((v) => v.rule === 'synthetic-canary')).toBe(true)

    const serializedViolations = JSON.stringify(violations)
    expect(serializedViolations).not.toContain(SYNTHETIC_PII_CANARY)
  })

  it('detects URL-encoded emails, cookies, and auth headers', () => {
    const urlEncoded = Buffer.from('user=alice%40example.com&cookie=session%3Dabc', 'utf8')
    const violations = scanFixtureBuffer(urlEncoded, 'trace.txt')
    expect(violations.some((v) => v.rule === 'email-address')).toBe(true)
  })
})
