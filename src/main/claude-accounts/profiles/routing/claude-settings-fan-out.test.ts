import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeProfileRouter } from './claude-profile-router'
import { ClaudeProfileSetupRuns } from './claude-profile-setup-runs'
import { provisionClaudeAccountProfile } from '../setup/claude-profile-setup'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import type { ClaudeProfileSetupJob } from '../setup/claude-profile-setup-worker'
import { createClaudeProfileReport } from '../claude-profile-report'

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
  // Runs the real setup in-process unless a test stands in for the next full setup.
  let nextFullSetup: ((job: ClaudeProfileSetupJob) => Promise<ClaudeProfileSetupReport>) | null =
    null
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
        const standIn = job.settingsOnly ? null : nextFullSetup
        nextFullSetup = null
        return await (standIn?.(job) ??
          provisionClaudeAccountProfile({ ...job, installHooks: null }))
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
    settingsPath,
    standInForNextFullSetup: (standIn: NonNullable<typeof nextFullSetup>) =>
      (nextFullSetup = standIn)
  }
}

describe('Claude settings fan-out', () => {
  it.each([2, 20])('a save reaches all %i prepared accounts, one run each', async (count) => {
    const host = setUpHost(count)
    for (const id of host.ids) {
      await host.router.prepareAccount(id)
    }
    host.stats.runs = 0
    void host.router.settingsSync.start()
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
    await host.router.prepareAccount('acct-0')
    let release!: () => void
    let readOld!: () => void
    const oldRead = new Promise<void>((resolve) => (readOld = resolve))
    // A full setup that read the settings before the save and writes them after it.
    host.standInForNextFullSetup(async (job) => {
      const old = readFileSync(host.settingsPath, 'utf8')
      readOld()
      await new Promise<void>((resolve) => (release = resolve))
      writeFileSync(join(job.profile.home, 'settings.json'), old)
      return { outcome: 'prepared', ...createClaudeProfileReport() }
    })
    const launch = host.router.prepareAccount('acct-0')
    await oldRead
    host.save(2)
    const settled = vi.spyOn(ClaudeProfileSetupRuns.prototype, 'settled')
    void host.router.settingsSync.start()
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('acct-0'))
    release()
    await launch
    await vi.waitFor(() => expect(host.accountValue('acct-0')).toBe(2))
  })

  it('stops syncing on quit', async () => {
    const host = setUpHost(1)
    await host.router.prepareAccount('acct-0')
    void host.router.settingsSync.start()
    await vi.waitFor(() => expect(host.stats.runs).toBe(2), { timeout: 10_000 })
    host.router.settingsSync.close()
    host.save(2)
    // ast-grep-ignore: test-no-real-time-wait -- proves no watcher event arrives; there is no condition to wait on
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(host.stats.runs).toBe(2)
    expect(host.accountValue('acct-0')).toBe(1)
  })
})
