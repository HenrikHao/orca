import { watch, type FSWatcher } from 'node:fs'
import { access } from 'node:fs/promises'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'

const SETTINGS_FILE = 'settings.json'

/** Re-run account setup, one account at a time, when System default's settings.json changes. */
export class ClaudeSettingsFanOut {
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private pass: Promise<void> | null = null
  private dirty = false
  private closed = false

  constructor(
    private readonly args: {
      accountIds: () => string[]
      describe: (accountId: string) => ClaudeProfileDescriptor
      setUp: (profile: ClaudeProfileDescriptor) => Promise<unknown>
      debounceMs?: number
    }
  ) {}

  start(settingsDir: string): void {
    if (this.closed || this.watcher) {
      return
    }
    try {
      // Watch the folder: editors and Claude save by renaming over the file, which ends a file watch.
      this.watcher = watch(settingsDir, (_event, name) => {
        if (!name || name.toString() === SETTINGS_FILE) {
          this.schedule()
        }
      })
      this.watcher.on('error', () => this.stopWatching())
    } catch {
      // A missing folder has nothing to sync; launches still refresh their account.
    }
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

  close(): void {
    this.closed = true
    this.stopWatching()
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

  private stopWatching(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private async runPasses(): Promise<void> {
    do {
      this.dirty = false
      for (const accountId of this.args.accountIds()) {
        if (this.closed) {
          return
        }
        await this.syncAccount(accountId).catch((error: unknown) => {
          console.warn('[claude-profile] Could not sync settings into a Claude account:', error)
        })
      }
    } while (this.dirty && !this.closed)
  }

  private async syncAccount(accountId: string): Promise<void> {
    const profile = this.args.describe(accountId)
    // Accounts that never finished setup get it when first used.
    const prepared = await access(claudeProfileMarkerPath(profile)).then(
      () => true,
      () => false
    )
    if (prepared && !this.closed) {
      await this.args.setUp(profile)
    }
  }
}
