import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  acquireProfileLock,
  allocateLoopbackPort,
  buildNativeChromeArgs,
  findNativeBrowserExecutable,
  getCandidateBrowserPaths,
  inspectProfileLock,
  PROFILE_OWNER_FILENAME,
  ProfileLockedError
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

  describe('Profile Lock Detection & Ownership Leases', () => {
    const tempDirs: string[] = []

    function makeTempProfileDir(): string {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-profile-lock-'))
      tempDirs.push(dir)
      return dir
    }

    afterEach(() => {
      for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('acquires an in-process profile lock, rejects concurrent acquisition, and cleans up on release', () => {
      const dir = makeTempProfileDir()
      const lease = acquireProfileLock(dir, { source: 'cli', engineId: 'CX' })

      expect(fs.existsSync(path.join(dir, PROFILE_OWNER_FILENAME))).toBe(true)
      expect(() => acquireProfileLock(dir, { source: 'cli', engineId: 'CX' })).toThrow(
        ProfileLockedError
      )

      lease.release()
      expect(fs.existsSync(path.join(dir, PROFILE_OWNER_FILENAME))).toBe(false)

      const secondLease = acquireProfileLock(dir, { source: 'server', engineId: 'CX' })
      secondLease.release()
    })

    it('detects live server locks via .flightplan-owner.json and recovers from stale crashed PIDs', () => {
      const dir = makeTempProfileDir()
      const ownerPath = path.join(dir, PROFILE_OWNER_FILENAME)
      fs.writeFileSync(
        ownerPath,
        JSON.stringify({
          pid: 99991,
          hostname: 'macbook.local',
          source: 'server',
          engineId: 'NH',
          startedAt: new Date().toISOString()
        })
      )

      let caught: unknown
      try {
        acquireProfileLock(dir, {
          source: 'cli',
          engineId: 'NH',
          currentHostname: 'macbook.local',
          currentPid: 12345,
          isPidAliveFn: (pid) => pid === 99991
        })
      } catch (err) {
        caught = err
      }

      expect(caught).toBeInstanceOf(ProfileLockedError)
      expect((caught as ProfileLockedError).ownerSource).toBe('server')
      expect((caught as ProfileLockedError).ownerPid).toBe(99991)
      expect((caught as Error).message).toContain('Flightplan server')

      // Stale crashed server PID is cleaned up and lock acquisition succeeds
      const recovered = acquireProfileLock(dir, {
        source: 'cli',
        engineId: 'NH',
        currentHostname: 'macbook.local',
        currentPid: 12345,
        isPidAliveFn: () => false
      })
      recovered.release()
    })

    it('detects POSIX Chromium SingletonLock symlinks for live browser PIDs and ignores stale symlinks', () => {
      const dir = makeTempProfileDir()
      let useInjectedReader = false
      try {
        fs.symlinkSync('mac-host.local-42424', path.join(dir, 'SingletonLock'))
      } catch (err) {
        // Non-elevated Windows environments without Developer Mode reject fs.symlinkSync with EPERM
        if ((err as NodeJS.ErrnoException)?.code === 'EPERM') {
          useInjectedReader = true
        } else {
          throw err
        }
      }
      const readerOpt = useInjectedReader
        ? { readSingletonLockTarget: () => 'mac-host.local-42424' }
        : {}

      const liveStatus = inspectProfileLock(dir, {
        platform: 'darwin',
        currentHostname: 'mac-host.local',
        currentPid: 11111,
        isPidAliveFn: (pid) => pid === 42424,
        ...readerOpt
      })
      expect(liveStatus).toEqual({
        locked: true,
        ownerPid: 42424,
        ownerSource: 'browser'
      })

      expect(() =>
        acquireProfileLock(dir, {
          platform: 'darwin',
          currentHostname: 'mac-host.local',
          currentPid: 11111,
          isPidAliveFn: (pid) => pid === 42424,
          ...readerOpt
        })
      ).toThrow(ProfileLockedError)

      // Dead browser PID on SingletonLock is ignored
      const staleLease = acquireProfileLock(dir, {
        platform: 'darwin',
        currentHostname: 'mac-host.local',
        currentPid: 11111,
        isPidAliveFn: () => false,
        ...readerOpt
      })
      staleLease.release()
    })
  })
})
