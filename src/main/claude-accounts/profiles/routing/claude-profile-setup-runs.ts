const ignore = (): void => {}

/** One setup per account at a time; callers during a run share it. */
export class ClaudeProfileSetupRuns<T> {
  private readonly runs = new Map<string, Promise<T>>()

  request(accountId: string, run: () => Promise<T>): Promise<T> {
    const running = this.runs.get(accountId)
    if (running) {
      return running
    }
    const started = run()
    this.runs.set(accountId, started)
    void started.then(ignore, ignore).then(() => {
      if (this.runs.get(accountId) === started) {
        this.runs.delete(accountId)
      }
    })
    return started
  }

  /** Settles once no run for the account is in flight, including one started while waiting. */
  async settled(accountId: string): Promise<void> {
    for (let run = this.runs.get(accountId); run; run = this.runs.get(accountId)) {
      await run.then(ignore, ignore)
    }
  }
}
