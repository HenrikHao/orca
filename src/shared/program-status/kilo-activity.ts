import type { ProgramStatusMessage, ProgramStatusState } from './protocol'

export const KILO_ACTIVITY_OSC_PREFIX = '\x1b]777;kilo;activity;1;'

const STATES = {
  idle: 'idle',
  busy: 'working',
  retry: 'working',
  waiting: 'blocked',
  error: 'error',
  done: 'done'
} as const satisfies Record<string, ProgramStatusState>

export function parseKiloActivity(body: string): ProgramStatusMessage | null {
  // The stream orders transitions. The emitter's timestamp never enters the status record.
  const activity = /^([a-z]+);\d{1,16}$/.exec(body)?.[1]
  if (!activity || !Object.hasOwn(STATES, activity)) {
    return null
  }
  const state = STATES[activity as keyof typeof STATES]
  return {
    type: 'report',
    report: { id: null, app: 'kilo', state, ...(state === 'blocked' ? { kind: 'permission' } : {}) }
  }
}
