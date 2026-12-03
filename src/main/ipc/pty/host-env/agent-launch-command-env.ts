import { getAgentLaunchExecutableName } from '../../../../shared/agent-launch/startup/agent-command-line-intent'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import type { BuildPtyHostEnvOptions } from './types'

export function prepareAgentLaunchCommandEnv(
  env: Record<string, string>,
  options: Pick<BuildPtyHostEnvOptions, 'launchAgent' | 'launchCommand'>
): string | undefined {
  const command = resolveSetupAgentSequenceLaunchCommand(env, options.launchCommand)
  const agent = options.launchAgent ?? getAgentLaunchExecutableName(command)
  if (agent === 'kilo' || agent === 'kilocode') {
    env.KILO_TERMINAL_ACTIVITY = '1'
  }
  return command
}
