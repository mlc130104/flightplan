import { execFile } from 'node:child_process'

export interface NotificationPayload {
  title: string
  message: string
  engine?: string
  reason?: string
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; env?: NodeJS.ProcessEnv; windowsHide?: boolean },
  callback: (err: Error | null) => void
) => void

export interface SystemNotifierOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  webhookUrl?: string | null
  enabled?: boolean
  execFileFn?: ExecFileFn
  fetchFn?: typeof fetch
}

const WINDOWS_TOAST_PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$title = [string]$env:FP_NOTIFY_TITLE
$body  = [string]$env:FP_NOTIFY_BODY
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$template = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$textNodes = $template.GetElementsByTagName('text')
$textNodes.Item(0).AppendChild($template.CreateTextNode($title)) | Out-Null
$textNodes.Item(1).AppendChild($template.CreateTextNode($body)) | Out-Null
$toast = [Windows.UI.Notifications.ToastNotification]::new($template)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Flightplan OTA').Show($toast)
`.trim()

const MACOS_OSASCRIPT = `
on run argv
  display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"
end run
`.trim()

/**
 * Cross-platform zero-native-addon OS notification dispatcher (macOS, Linux, Windows + optional webhook).
 * Passes user/airline strings strictly via non-interpolated argv or environment variables.
 */
export class SystemNotifier {
  private readonly platform: NodeJS.Platform
  private readonly env: NodeJS.ProcessEnv
  private readonly webhookUrl: string | null
  private readonly enabled: boolean
  private readonly execFileFn: ExecFileFn
  private readonly fetchFn: typeof fetch

  constructor(options: SystemNotifierOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.env = options.env ?? process.env
    this.webhookUrl =
      options.webhookUrl !== undefined
        ? options.webhookUrl
        : (this.env.FLIGHTPLAN_ALERT_WEBHOOK_URL?.trim() || null)
    this.enabled = options.enabled ?? true
    this.execFileFn =
      options.execFileFn ??
      ((file, args, opts, cb) => {
        execFile(file, [...args], opts, (err) => cb(err))
      })
    this.fetchFn = options.fetchFn ?? globalThis.fetch
  }

  async notify(payload: NotificationPayload): Promise<void> {
    if (!this.enabled) return

    const safeTitle = payload.title.slice(0, 120)
    const safeMessage = payload.message.slice(0, 300)

    const tasks: Promise<void>[] = [this.dispatchDesktopNotification(safeTitle, safeMessage)]
    if (this.webhookUrl && typeof this.fetchFn === 'function') {
      tasks.push(this.dispatchWebhook(payload, safeTitle, safeMessage))
    }

    await Promise.allSettled(tasks)
  }

  private dispatchDesktopNotification(title: string, message: string): Promise<void> {
    return new Promise((resolve) => {
      if (this.platform === 'darwin') {
        this.execFileFn(
          'osascript',
          ['-e', MACOS_OSASCRIPT, title, message],
          { timeout: 5000 },
          () => resolve()
        )
        return
      }

      if (this.platform === 'linux') {
        const hasGuiSession = Boolean(this.env.DISPLAY || this.env.WAYLAND_DISPLAY)
        if (!hasGuiSession) {
          resolve()
          return
        }
        this.execFileFn(
          'notify-send',
          ['--app-name=Flightplan', '--urgency=critical', title, message],
          { timeout: 5000, env: this.env },
          () => resolve()
        )
        return
      }

      if (this.platform === 'win32') {
        this.execFileFn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TOAST_PS_SCRIPT],
          {
            timeout: 6000,
            windowsHide: true,
            env: {
              ...this.env,
              FP_NOTIFY_TITLE: title,
              FP_NOTIFY_BODY: message
            }
          },
          () => resolve()
        )
        return
      }

      resolve()
    })
  }

  private async dispatchWebhook(
    payload: NotificationPayload,
    title: string,
    message: string
  ): Promise<void> {
    if (!this.webhookUrl) return
    try {
      await this.fetchFn(this.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          message,
          engine: payload.engine ?? null,
          reason: payload.reason ?? null,
          timestamp: new Date().toISOString()
        })
      })
    } catch {
      // ignore webhook transport failures so engine state machine never crashes
    }
  }
}
