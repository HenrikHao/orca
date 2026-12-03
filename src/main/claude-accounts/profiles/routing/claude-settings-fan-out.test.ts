import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeProfileRouter } from './claude-profile-router'
import { ClaudeProfileSetupRuns } from './claude-profile-setup-runs'
import { provisionClaudeAccountProfile } from '../setup/claude-profile-setup'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))

const roots: string[] = []
const routers: ClaudeProfileRouter[] = []

afterEach(() => {
  vi.restoreAllMocks()
  routers.splice(0).forEach((router) => router.settingsSync.close())
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function setUpHost(accountCount: number) {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-fan-out-'))
  roots.push(root)
  const userHome = join(root, 'user')
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  const settingsPath = join(userHome, '.claude', 'settings.json')
  const save = (value: number): void => writeFileSync(settingsPath, JSON.stringify({ value }))
  save(1)
  const ids = Array.from({ length: accountCount }, (_, index) => `acct-${index}`)
  let running = 0
  const stats = { runs: 0, maxRunning: 0 }
  // Runs the real setup in-process; `afterRun` lets a test hold a run after it read settings.
  let afterRun: () => Promise<void> = async () => {}
  const router = new ClaudeProfileRouter({
    dataRoot: join(root, 'data'),
    userHome,
    env: {},
    getSettings: () => ({
      claudeManagedAccounts: ids.map((id): ClaudeManagedAccount => ({
        id,
        email: `${id}@example.com`,
        managedAuthPath: '',
        authMethod: 'subscription-oauth',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      })),
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: {} },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    runSetup: async (job) => {
      stats.runs += 1
      stats.maxRunning = Math.max(stats.maxRunning, ++running)
      try {
        const report = await provisionClaudeAccountProfile({ ...job, installHooks: null })
        await afterRun()
        return report
      } finally {
        running -= 1
      }
    }
  })
  routers.push(router)
  const accountValue = (id: string): unknown =>
    JSON.parse(readFileSync(join(router.accountHome(id), 'settings.json'), 'utf8')).value
  return {
    router,
    ids,
    save,
    stats,
    accountValue,
    holdAfterRun: (hold: typeof afterRun) => (afterRun = hold)
  }
}

describe('Claude settings fan-out', () => {
  it.each([2, 20])('a save reaches all %i prepared accounts, one run each', async (count) => {
    const host = setUpHost(count)
    for (const id of host.ids) {
      await host.router.prepareAccount(id)
    }
    host.stats.runs = 0
    void host.router.startSettingsSync()
    await vi.waitFor(() => expect(host.stats.runs).toBe(count), { timeout: 10_000 })

    host.save(2)
    host.save(3)
    // Startup pass plus one debounced pass; never two accounts at once.
    await vi.waitFor(
      () => {
        expect(host.ids.map(host.accountValue)).toEqual(host.ids.map(() => 3))
        expect(host.stats.runs).toBe(2 * count)
      },
      { timeout: 10_000 }
    )
    expect(host.stats.maxRunning).toBe(1)
  })

  it('a save during a running setup is not lost', async () => {
    const host = setUpHost(1)
    let release!: () => void
    let ranOnce!: () => void
    const firstRunRead = new Promise<void>((resolve) => (ranOnce = resolve))
    host.holdAfterRun(() => {
      host.holdAfterRun(async () => {})
      ranOnce()
      return new Promise((resolve) => (release = resolve))
    })
    const first = host.router.prepareAccount('acct-0')
    const joined = host.router.prepareAccount('acct-0')
    await firstRunRead
    expect(host.stats.runs).toBe(1)

    host.save(2)
    const requests = vi.spyOn(ClaudeProfileSetupRuns.prototype, 'request')
    void host.router.startSettingsSync()
    await vi.waitFor(() =>
      expect(requests).toHaveBeenCalledWith('acct-0', expect.any(Function), true)
    )
    // A launch arriving after the save shares the rerun, not the run that read the old file.
    const afterSave = host.router.prepareAccount('acct-0')
    release()
    await afterSave
    expect(host.accountValue('acct-0')).toBe(2)
    await Promise.all([first, joined])
    expect(host.stats.runs).toBe(2)
  })

  it('stops syncing on quit', async () => {
    const host = setUpHost(1)
    await host.router.prepareAccount('acct-0')
    void host.router.startSettingsSync()
    await vi.waitFor(() => expect(host.stats.runs).toBe(2), { timeout: 10_000 })
    host.router.settingsSync.close()
    host.save(2)
    // ast-grep-ignore: test-no-real-time-wait -- proves no watcher event arrives; there is no condition to wait on
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(host.stats.runs).toBe(2)
    expect(host.accountValue('acct-0')).toBe(1)
  })
})
