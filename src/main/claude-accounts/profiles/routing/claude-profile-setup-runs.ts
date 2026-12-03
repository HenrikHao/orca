type Slot<T> = { running: Promise<T>; rerun?: Promise<T> }

const ignore = (): void => {}

/** One setup per account at a time. A request during a run may follow a settings save the run
 *  already read past, so it queues one rerun that every later caller shares. */
export class ClaudeProfileSetupRuns<T> {
  private readonly slots = new Map<string, Slot<T>>()

  request(accountId: string, run: () => Promise<T>): Promise<T> {
    const slot = this.slots.get(accountId)
    if (slot) {
      slot.rerun ??= slot.running.then(ignore, ignore).then(() => this.start(accountId, run))
      return slot.rerun
    }
    return this.start(accountId, run)
  }

  /** Settles after the current run and any queued rerun. */
  async settled(accountId: string): Promise<void> {
    const slot = this.slots.get(accountId)
    await (slot?.rerun ?? slot?.running)?.catch(ignore)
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
