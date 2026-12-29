import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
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
