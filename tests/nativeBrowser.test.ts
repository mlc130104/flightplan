import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  allocateLoopbackPort,
  buildNativeChromeArgs,
  findNativeBrowserExecutable,
  getCandidateBrowserPaths
} from '../src/core/nativeBrowser.js'

describe('Native Chrome CDP Launcher Helper', () => {
  it('resolves cross-platform Chrome/Edge executables and honors FLIGHTPLAN_BROWSER_EXECUTABLE override', () => {
    const winPaths = getCandidateBrowserPaths(
      'win32',
      {
        PROGRAMFILES: 'C:\\Program Files',
        'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
        LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local'
      },
      'chrome'
    )
    expect(winPaths[0]).toContain('Chrome')
    expect(winPaths.some((p) => p.includes('msedge.exe'))).toBe(true)

    const macEdgeFirst = getCandidateBrowserPaths('darwin', {}, 'msedge')
    expect(macEdgeFirst[0]).toContain('Microsoft Edge')
    expect(macEdgeFirst[1]).toContain('Google Chrome')

    const override = findNativeBrowserExecutable('chrome', {
      platform: 'linux',
      env: { FLIGHTPLAN_BROWSER_EXECUTABLE: '/opt/custom/chrome' },
      existsSync: (p) => p === '/opt/custom/chrome'
    })
    expect(override).toBe('/opt/custom/chrome')

    // Explicit `chromium` skips native browser discovery so Playwright bundled Chromium is used
    expect(
      findNativeBrowserExecutable('chromium', {
        platform: 'linux',
        existsSync: () => true
      })
    ).toBeNull()
  })

  it('builds clean native Chrome args bound to 127.0.0.1 with zero --no-sandbox or automation flags', () => {
    const args = buildNativeChromeArgs({
      profileDir: '.profiles/cx/default',
      port: 9345,
      width: 1240,
      height: 960,
      proxyServer: 'http://127.0.0.1:8888',
      initialUrl: 'about:blank'
    })

    expect(args).toContain(`--user-data-dir=${path.resolve('.profiles/cx/default')}`)
    expect(args).toContain('--remote-debugging-port=9345')
    expect(args).toContain('--remote-debugging-address=127.0.0.1')
    expect(args).toContain('--window-size=1240,960')
    expect(args).toContain('--proxy-server=http://127.0.0.1:8888')
    expect(args.at(-1)).toBe('about:blank')

    // Must never inject Playwright's sandbox-disabling or automation-banner flags
    expect(args.some((a) => /no-sandbox|enable-automation/i.test(a))).toBe(false)
  })

  it('allocates a valid ephemeral loopback TCP port', async () => {
    const port = await allocateLoopbackPort()
    expect(Number.isInteger(port)).toBe(true)
    expect(port).toBeGreaterThan(1024)
    expect(port).toBeLessThanOrEqual(65535)
  })
})
