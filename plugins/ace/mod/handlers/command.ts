// command.run: the model-free answer of every ACE command (commands/index.ts); any other command passes through.
import { findCommand, runCommand } from '../commands/index'
import { voteCmd, voteKind } from '../commands/vote'
import type { HookArgs, Load } from '../io/state'

export async function commandRun($: HookArgs<'command.run'>[0], L: Load, e: HookArgs<'command.run'>[1], next: HookArgs<'command.run'>[2]) {
  const vote = voteKind(e.command)
  if (vote) return { text: await voteCmd($, L, vote).catch(() => 'ACE: Nothing to vote on (no recent answer that used patterns).') }
  const cmd = findCommand(e.command)
  if (!cmd) return next(e)
  return { text: await runCommand($, L, cmd, e.args) }
}
