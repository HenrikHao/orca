import { expect, it } from 'vitest'
import { createTerminalAgentStatusProcessor } from './terminal-agent-status-processor'

it('keeps Kilo blocked across split, unsupported, and malformed frames until valid rest or shell return', () => {
  const idle = '\x1b]777;kilo;activity;1;idle;1796340510517\x07'
  const waiting = '\x1b]777;kilo;activity;1;waiting;1796340510519\x07'
  const busy = '\x1b]777;kilo;activity;1;busy;1796340510518\x07'
  const splitStream = idle + busy + waiting
  for (let split = 0; split <= splitStream.length; split++) {
    const feed = createTerminalAgentStatusProcessor()
    const activity = [feed(splitStream.slice(0, split)), feed(splitStream.slice(split))].flatMap(
      (chunk) => (chunk.programActivity ?? []).map((change) => change.activity)
    )
    expect(activity, `split ${split}`).toEqual(['idle', 'working', 'permission'])
    expect(feed('\x1b]777;kilo;activity;2;idle;1796340510520\x07').programActivity).toBeUndefined()
    expect(feed('\x1b]777;kilo;activity;1;idle;invalid\x07').programActivity).toBeUndefined()
    expect(feed('\x1b]777;kilo;activity;1;maybe;1796340510520\x07').programActivity).toBeUndefined()
    expect(feed(waiting).programActivity).toBeUndefined()
    const settled = feed('\x1b]777;kilo;activity;1;done;1796340510521\x07')
    expect(settled.programActivity?.map((change) => change.activity)).toEqual(['idle'])
    expect(settled.payloads).toMatchObject([{ agentType: 'kilo', state: 'done' }])
    expect(feed('\x1b]133;A\x07').programActivity?.map((change) => change.activity)).toEqual([null])
  }
})
