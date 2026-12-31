import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export type NativeBrowserPreference = 'chrome' | 'msedge' | 'chromium'

export interface NativeChromeLaunchOptions {
  executablePath: string
  profileDir: string
  width: number
  height: number
  args?: string[]
  proxyServer?: string
  initialUrl?: string
  startupTimeoutMs?: number
}

export interface NativeChromeLaunchHandle {
  cdpEndpoint: string
  port: number
  executablePath: string
  childProcess: ChildProcess
}

export function getCandidateBrowserPaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  preferred: NativeBrowserPreference = 'chrome'
): string[] {
  const candidates: string[] = []

  const envOverride = env.FLIGHTPLAN_BROWSER_EXECUTABLE?.trim()
  if (envOverride) {
    candidates.push(envOverride)
  }

  if (platform === 'win32') {
    const pf = env.PROGRAMFILES || 'C:\\Program Files'
    const pf86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
    const localAppData = env.LOCALAPPDATA || ''

    const chromePaths = [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localAppData
        ? [path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')]
        : [])
    ]
    const edgePaths = [
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ...(localAppData
        ? [path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]
        : [])
    ]

    if (preferred === 'msedge') {
      candidates.push(...edgePaths, ...chromePaths)
    } else {
      candidates.push(...chromePaths, ...edgePaths)
    }
  } else if (platform === 'darwin') {
    const chromePaths = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    const edgePaths = ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    if (preferred === 'msedge') {
      candidates.push(...edgePaths, ...chromePaths)
    } else {
      candidates.push(...chromePaths, ...edgePaths)
    }
  } else {
    const chromePaths = [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/local/bin/google-chrome',
      '/snap/bin/chromium',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser'
    ]
    const edgePaths = ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable']
    if (preferred === 'msedge') {
      candidates.push(...edgePaths, ...chromePaths)
    } else {
      candidates.push(...chromePaths, ...edgePaths)
    }
  }

  return [...new Set(candidates)]
}

export function findNativeBrowserExecutable(
  preferred: NativeBrowserPreference = 'chrome',
  options?: {
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    existsSync?: (p: string) => boolean
  }
): string | null {
  if (preferred === 'chromium') return null
  const exists = options?.existsSync ?? fs.existsSync
  const candidates = getCandidateBrowserPaths(
    options?.platform ?? process.platform,
    options?.env ?? process.env,
    preferred
  )
  for (const candidate of candidates) {
    try {
      if (exists(candidate)) {
        return candidate
      }
    } catch {
      // ignore fs permission errors on probed path
    }
  }
  return null
}

/**
 * Allocates an ephemeral free TCP port on loopback `127.0.0.1`.
 */
export async function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      if (!addr || typeof addr === 'string') {
        srv.close()
        reject(new Error('Failed to allocate ephemeral loopback port'))
        return
      }
      const { port } = addr
      srv.close((closeErr) => {
        if (closeErr) reject(closeErr)
        else resolve(port)
      })
    })
  })
}

export function buildNativeChromeArgs(params: {
  profileDir: string
  port: number
  width: number
  height: number
  proxyServer?: string
  extraArgs?: readonly string[]
  initialUrl?: string
}): string[] {
  const args = [
    `--user-data-dir=${path.resolve(params.profileDir)}`,
    `--remote-debugging-port=${params.port}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    `--window-size=${Math.max(800, Math.round(params.width))},${Math.max(600, Math.round(params.height))}`
  ]
  if (params.proxyServer) {
    args.push(`--proxy-server=${params.proxyServer}`)
  }
  if (params.extraArgs && params.extraArgs.length > 0) {
    args.push(...params.extraArgs)
  }
  if (params.initialUrl) {
    args.push(params.initialUrl)
  }
  return args
}

async function waitForCdpEndpointReady(
  cdpEndpoint: string,
  childProcess: ChildProcess,
  timeoutMs: number
): Promise<void> {
  let exitInfo: string | null = null
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    exitInfo = `code=${code ?? 'null'}, signal=${signal ?? 'null'}`
  }
  childProcess.once('exit', onExit)

  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      if (exitInfo) {
        throw new Error(`Native Chrome exited before CDP became ready (${exitInfo})`)
      }
      try {
        const res = await fetch(`${cdpEndpoint}/json/version`, {
          signal: AbortSignal.timeout(1000)
        })
        if (res.ok) {
          return
        }
      } catch {
        // still booting
      }
      await delay(200)
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for native Chrome CDP at ${cdpEndpoint}`)
  } finally {
    childProcess.off('exit', onExit)
  }
}

/**
 * Spawns the host's native Chrome/Edge binary directly with `--user-data-dir` and loopback
 * `--remote-debugging-port` (avoiding Playwright's `--no-sandbox` / automation launch wrapper
 * that causes Akamai HTTP/2 resets on login pages like Cathay Pacific).
 */
export async function launchNativeChromeForCdp(
  opts: NativeChromeLaunchOptions
): Promise<NativeChromeLaunchHandle> {
  fs.mkdirSync(opts.profileDir, { recursive: true })
  const port = await allocateLoopbackPort()
  const cdpEndpoint = `http://127.0.0.1:${port}`
  const args = buildNativeChromeArgs({
    profileDir: opts.profileDir,
    port,
    width: opts.width,
    height: opts.height,
    proxyServer: opts.proxyServer,
    extraArgs: opts.args,
    initialUrl: opts.initialUrl ?? 'about:blank'
  })

  const childProcess = spawn(opts.executablePath, args, {
    detached: false,
    stdio: 'ignore',
    windowsHide: false
  })

  try {
    await waitForCdpEndpointReady(cdpEndpoint, childProcess, opts.startupTimeoutMs ?? 15_000)
    return {
      cdpEndpoint,
      port,
      executablePath: opts.executablePath,
      childProcess
    }
  } catch (err) {
    try {
      if (childProcess.exitCode === null && !childProcess.killed) {
        childProcess.kill()
      }
    } catch {
      // ignore cleanup error
    }
    throw err
  }
}

export const PROFILE_OWNER_FILENAME = '.flightplan-owner.json'

export type ProfileLockSource = 'cli' | 'server' | 'browser'

export interface ProfileLockMetadata {
  pid: number
  hostname: string
  source: 'cli' | 'server'
  engineId?: string
  startedAt: string
}

export interface ProfileLockLease {
  profileDir: string
  release: () => void
}

export interface ProfileLockCheckOptions {
  platform?: NodeJS.Platform
  currentHostname?: string
  currentPid?: number
  isPidAliveFn?: (pid: number) => boolean
  readSingletonLockTarget?: (singletonPath: string) => string | null
}

export interface ProfileLockStatus {
  locked: boolean
  ownerPid?: number
  ownerSource?: ProfileLockSource
  engineId?: string
}

export class ProfileLockedError extends Error {
  readonly profileDir: string
  readonly ownerPid?: number
  readonly ownerSource: ProfileLockSource
  readonly engineId?: string

  constructor(params: {
    profileDir: string
    ownerPid?: number
    ownerSource: ProfileLockSource
    engineId?: string
  }) {
    const pidLabel = params.ownerPid ? ` (PID ${params.ownerPid})` : ''
    const engineLabel = params.engineId ? params.engineId.toUpperCase() : 'the program'
    const message =
      params.ownerSource === 'server'
        ? `Browser profile "${params.profileDir}" is currently locked by a running Flightplan server${pidLabel}. Use the Web UI / live search API on that server, disconnect ${engineLabel} in the server Programs Hub, or pass a separate "-a <account>" / "--profile-dir <dir>".`
        : `Browser profile "${params.profileDir}" is currently locked by another running ${
            params.ownerSource === 'cli' ? 'Flightplan CLI session' : 'browser process'
          }${pidLabel}. Close that session first, or pass a separate "-a <account>" / "--profile-dir <dir>".`
    super(message)
    this.name = 'ProfileLockedError'
    this.profileDir = params.profileDir
    this.ownerPid = params.ownerPid
    this.ownerSource = params.ownerSource
    this.engineId = params.engineId
  }
}

const activeProfileLocks = new Map<string, ProfileLockMetadata>()

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === 'EPERM'
  }
}

function sameHostname(a: string | undefined, b: string): boolean {
  if (!a) return false
  const left = a.trim().toLowerCase()
  const right = b.trim().toLowerCase()
  if (left === right) return true
  const leftShort = left.split('.')[0]
  const rightShort = right.split('.')[0]
  return Boolean(leftShort && leftShort === rightShort)
}

export function inspectProfileLock(
  profileDir: string,
  options: ProfileLockCheckOptions = {}
): ProfileLockStatus {
  const resolvedDir = path.resolve(profileDir)
  const platform = options.platform ?? process.platform
  const currentHostname = options.currentHostname ?? os.hostname()
  const currentPid = options.currentPid ?? process.pid
  const checkAlive = options.isPidAliveFn ?? isPidAlive

  const inProcess = activeProfileLocks.get(resolvedDir)
  if (inProcess) {
    return {
      locked: true,
      ownerPid: inProcess.pid,
      ownerSource: inProcess.source,
      engineId: inProcess.engineId
    }
  }

  if (!fs.existsSync(resolvedDir)) {
    return { locked: false }
  }

  // 1. Check Flightplan ownership marker (`.flightplan-owner.json`)
  const ownerPath = path.join(resolvedDir, PROFILE_OWNER_FILENAME)
  try {
    if (fs.existsSync(ownerPath)) {
      const parsed = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as Partial<ProfileLockMetadata>
      if (
        typeof parsed.pid === 'number' &&
        sameHostname(parsed.hostname, currentHostname)
      ) {
        if (parsed.pid !== currentPid && checkAlive(parsed.pid)) {
          return {
            locked: true,
            ownerPid: parsed.pid,
            ownerSource: parsed.source === 'server' ? 'server' : 'cli',
            engineId: parsed.engineId
          }
        }
        if (parsed.pid !== currentPid && !checkAlive(parsed.pid)) {
          try {
            fs.unlinkSync(ownerPath)
          } catch {
            // ignore stale cleanup race
          }
        }
      }
    }
  } catch {
    // ignore unreadable or corrupt owner file and fall through to OS browser lock checks
  }

  // 2. Check Chromium's native profile lock (`SingletonLock` symlink on POSIX, `lockfile` on Windows)
  if (platform !== 'win32') {
    const singletonPath = path.join(resolvedDir, 'SingletonLock')
    try {
      let target: string | null = null
      if (options.readSingletonLockTarget) {
        target = options.readSingletonLockTarget(singletonPath)
      } else {
        const stat = fs.lstatSync(singletonPath)
        if (stat.isSymbolicLink()) {
          target = fs.readlinkSync(singletonPath)
        }
      }
      if (target) {
        const dashIdx = target.lastIndexOf('-')
        if (dashIdx > 0) {
          const lockHost = target.slice(0, dashIdx)
          const lockPid = Number.parseInt(target.slice(dashIdx + 1), 10)
          if (
            sameHostname(lockHost, currentHostname) &&
            Number.isInteger(lockPid) &&
            lockPid > 0 &&
            checkAlive(lockPid)
          ) {
            return {
              locked: true,
              ownerPid: lockPid,
              ownerSource: 'browser'
            }
          }
        }
      }
    } catch {
      // ENOENT or unreadable symlink -> not locked
    }
  } else {
    const winLockPath = path.join(resolvedDir, 'lockfile')
    try {
      if (fs.existsSync(winLockPath)) {
        const fd = fs.openSync(winLockPath, 'r+')
        fs.closeSync(fd)
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'EBUSY' || code === 'EPERM') {
        return {
          locked: true,
          ownerSource: 'browser'
        }
      }
    }
  }

  return { locked: false }
}

export function acquireProfileLock(
  profileDir: string,
  options: ProfileLockCheckOptions & {
    source?: 'cli' | 'server'
    engineId?: string
  } = {}
): ProfileLockLease {
  const resolvedDir = path.resolve(profileDir)
  const status = inspectProfileLock(resolvedDir, options)
  if (status.locked) {
    throw new ProfileLockedError({
      profileDir,
      ownerPid: status.ownerPid,
      ownerSource: status.ownerSource ?? 'browser',
      engineId: options.engineId ?? status.engineId
    })
  }

  const currentHostname = options.currentHostname ?? os.hostname()
  const currentPid = options.currentPid ?? process.pid
  const metadata: ProfileLockMetadata = {
    pid: currentPid,
    hostname: currentHostname,
    source: options.source ?? 'cli',
    engineId: options.engineId,
    startedAt: new Date().toISOString()
  }

  fs.mkdirSync(resolvedDir, { recursive: true })
  const ownerPath = path.join(resolvedDir, PROFILE_OWNER_FILENAME)
  fs.writeFileSync(ownerPath, JSON.stringify(metadata, null, 2), 'utf8')
  activeProfileLocks.set(resolvedDir, metadata)

  let released = false
  return {
    profileDir: resolvedDir,
    release() {
      if (released) return
      released = true
      const active = activeProfileLocks.get(resolvedDir)
      if (active === metadata) {
        activeProfileLocks.delete(resolvedDir)
      }
      try {
        if (fs.existsSync(ownerPath)) {
          const onDisk = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as Partial<ProfileLockMetadata>
          if (onDisk.pid === currentPid) {
            fs.unlinkSync(ownerPath)
          }
        }
      } catch {
        // ignore cleanup race if directory was already deleted
      }
    }
  }
}
