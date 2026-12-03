type Slot<T> = { running: Promise<T>; rerun?: Promise<T> }

const ignore = (): void => {}

/** One setup per account at a time. Callers share the queued or running setup; a `fresh` request
 *  (settings saved after the run read them) queues one rerun that every later caller shares. */
export class ClaudeProfileSetupRuns<T> {
  private readonly slots = new Map<string, Slot<T>>()

  request(accountId: string, run: () => Promise<T>, fresh = false): Promise<T> {
    const slot = this.slots.get(accountId)
    if (!slot) {
      return this.start(accountId, run)
    }
    if (fresh) {
      slot.rerun ??= slot.running.then(ignore, ignore).then(() => this.start(accountId, run))
    }
    return slot.rerun ?? slot.running
  }

  /** Settles once no setup for the account is running or queued. */
  async settled(accountId: string): Promise<void> {
    for (let slot = this.slots.get(accountId); slot; slot = this.slots.get(accountId)) {
      await (slot.rerun ?? slot.running).then(ignore, ignore)
    }
  }

  private start(accountId: string, run: () => Promise<T>): Promise<T> {
    const slot: Slot<T> = { running: run() }
    this.slots.set(accountId, slot)
    void slot.running.then(ignore, ignore).then(() => {
      if (!slot.rerun && this.slots.get(accountId) === slot) {
        this.slots.delete(accountId)
      }
    })
    return slot.running
  }
}
