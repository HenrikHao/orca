import { watch, type FSWatcher } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'

const SETTINGS_FILE = 'settings.json'

/** Re-run account setup, one account at a time, when System default's settings.json changes. */
export class ClaudeSettingsFanOut {
  private settingsDir: string | null = null
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private pass: Promise<void> | null = null
  private dirty = false
  private closed = false
  // Bytes the last pass synced; a save that leaves them unchanged starts no pass.
  private synced: string | null = null

  constructor(
    private readonly args: {
      accountIds: () => string[]
      describe: (accountId: string) => ClaudeProfileDescriptor
      /** Must not reuse a run that may have read the settings before this request. */
      setUpFresh: (profile: ClaudeProfileDescriptor) => Promise<unknown>
      debounceMs?: number
    }
  ) {}

  start(settingsDir: string): void {
    if (this.closed || this.settingsDir) {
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
      const source = await readFile(join(dir, SETTINGS_FILE), 'utf8').catch(() => '')
      if (source === this.synced) {
        continue
      }
      this.synced = source
      for (const accountId of this.args.accountIds()) {
        if (this.closed) {
          return
        }
        await this.syncAccount(accountId).catch((error: unknown) => {
          console.warn('[claude-profile] Could not sync settings into a Claude account:', error)
        })
      }
    } while (this.dirty && !this.closed)
    // Setup can create a folder that was missing at startup.
    this.watchFolder(dir)
  }

  private async syncAccount(accountId: string): Promise<void> {
    const profile = this.args.describe(accountId)
    // Accounts that never finished setup get it when first used.
    const prepared = await access(claudeProfileMarkerPath(profile)).then(
      () => true,
      () => false
    )
    if (prepared && !this.closed) {
      await this.args.setUpFresh(profile)
    }
  }
}
