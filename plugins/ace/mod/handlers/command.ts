// command.run: the model-free answer of every ACE command (commands/index.ts); any other command passes through.
import { findCommand, runCommand } from '../commands/index'
import { voteCmd, voteKind } from '../commands/vote'
import type { HookArgs, Load } from '../io/state'

export async function commandRun($: HookArgs<'command.run'>[0], L: Load, e: HookArgs<'command.run'>[1], next: HookArgs<'command.run'>[2]) {
  const vote = voteKind(e.command)
  if (vote) return { text: await voteCmd($, L, vote, (e as any).origin).catch(() => 'ACE: Nothing to vote on (no recent answer with patterns).') }
  const cmd = findCommand(e.command)
  if (!cmd) return next(e)
  // `--approved` is the person's confirmation: only their own Enter (composer) or the SDK host's turn (-p, origin sdk) may carry it. The Remote Control
  // bridge is NOT accepted (types: a bridge message is "not attestably the owner's hand": a phone or web client, or a relay); a peer, a channel, an observer,
  // a schedule or another plugin's $.command.run gets the preview / ask step too. Remote Control users confirm with the band's button or in the terminal.
  const origin = (e as any).origin?.kind
  return { text: await runCommand($, L, cmd, e.args, origin === 'composer' || origin === 'sdk') }
}
