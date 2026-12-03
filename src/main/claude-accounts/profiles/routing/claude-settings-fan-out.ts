import { watch, type FSWatcher } from 'node:fs'
import { access } from 'node:fs/promises'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'

const SETTINGS_FILE = 'settings.json'

/** Sync System default's settings.json into every prepared account, one at a time, at start and on save. */
export class ClaudeSettingsFanOut {
  private settingsDir: string | null = null
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private pass: Promise<void> | null = null
  private dirty = false
  private started = false
  private closed = false
  private active: { accountId: string; run: Promise<unknown> } | null = null

  constructor(
    private readonly args: {
      settingsDir: () => Promise<string>
      accountIds: () => string[]
      describe: (accountId: string) => ClaudeProfileDescriptor
      /** Must run after any setup in flight, which may have read the settings before a save. */
      syncSettings: (profile: ClaudeProfileDescriptor) => Promise<unknown>
      debounceMs?: number
    }
  ) {}

  async start(): Promise<void> {
    if (this.closed || this.started) {
      return
    }
    this.started = true
    const settingsDir = await this.args.settingsDir()
    if (this.closed) {
      return
    }
    this.settingsDir = settingsDir
    this.watchFolder(settingsDir)
    void this.request()
  }

  /** Runs a pass now, or once more after the current pass so a save mid-pass reaches every account. */
  request(): Promise<void> {
    if (this.closed) {
      return Promise.resolve()
    }
    if (this.pass) {
      this.dirty = true
      return this.pass
    }
    this.pass = this.runPasses().finally(() => {
      this.pass = null
    })
    return this.pass
  }

  /** Settles once no sync into the account is running. */
  async settled(accountId: string): Promise<void> {
    while (this.active?.accountId === accountId) {
      await this.active.run.catch(() => {})
    }
  }

  close(): void {
    this.closed = true
    this.watcher?.close()
    this.watcher = null
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  // Watch the folder: editors and Claude save by renaming over the file, which ends a file watch.
  private watchFolder(dir: string): void {
    if (this.watcher || this.closed) {
      return
    }
    try {
      const watcher = watch(dir, (_event, name) => {
        if (!name || name.toString() === SETTINGS_FILE) {
          this.schedule()
        }
      })
      watcher.on('error', () => {
        watcher.close()
        this.watcher = null
      })
      this.watcher = watcher
    } catch {
      // A missing folder has nothing to sync yet; the next pass or launch tries again.
    }
  }

  private schedule(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = setTimeout(() => {
      this.timer = null
      void this.request()
    }, this.args.debounceMs ?? 300)
    this.timer.unref?.()
  }

  private async runPasses(): Promise<void> {
    const dir = this.settingsDir
    if (!dir) {
      return
    }
    do {
      this.dirty = false
      for (const accountId of this.args.accountIds()) {
        if (this.closed) {
          return
        }
        const run = this.syncAccount(accountId)
        this.active = { accountId, run }
        await run.catch((error: unknown) => {
          console.warn('[claude-profile] Could not sync settings into a Claude account:', error)
        })
        this.active = null
      }
    } while (this.dirty && !this.closed)
    // Setup can create a folder that was missing at startup.
    this.watchFolder(dir)
  }

  private async syncAccount(accountId: string): Promise<void> {
    const profile = this.args.describe(accountId)
    // Accounts that never finished setup, or are being removed, are left to launch setup.
    const exists = (path: string): Promise<boolean> =>
      access(path).then(
        () => true,
        () => false
      )
    const prepared =
      (await exists(claudeProfileMarkerPath(profile))) && (await exists(profile.home))
    if (prepared && !this.closed) {
      await this.args.syncSettings(profile)
    }
  }
}
