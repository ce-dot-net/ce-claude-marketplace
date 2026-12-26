// 8.4.5 /ace-up and /ace-down: the typed twins of the band's vote row, the same castReaction (io/reaction.ts). Registered `immediate` (they run
// while Claude works), model-free, no task (isNoTaskCommand: the prompt hook neither searches nor injects). The short aliases aup / adown
// are tried first; an engine that refuses them (a name another command holds refuses the whole registration) still gets the primary names.
import { type Load } from '../io/state'
import { type VoteKind, type Refusal, castReaction, refusalText } from '../io/reaction'
import { dropText } from '../io/vote'

const KIND: Record<string, VoteKind> = { 'ace-up': 'upvote', aup: 'upvote', 'ace-down': 'downvote', adown: 'downvote' }
export const voteKind = (command: string): VoteKind | undefined => KIND[command]

export async function registerVoteCommands($: any) {
  try { await $.command.register({ name: 'ace-up', description: 'Rate the last answer that used ACE patterns: helpful', aliases: ['aup'], immediate: true }) }
  catch { await $.command.register({ name: 'ace-up', description: 'Rate the last answer that used ACE patterns: helpful', immediate: true }).catch(() => undefined) }
  try { await $.command.register({ name: 'ace-down', description: 'Rate the last answer that used ACE patterns: not helpful', aliases: ['adown'], immediate: true }) }
  catch { await $.command.register({ name: 'ace-down', description: 'Rate the last answer that used ACE patterns: not helpful', immediate: true }).catch(() => undefined) }
}

export async function voteCmd($: any, L: Load, kind: VoteKind): Promise<string> {
  // the rule: a command acts on the last COMPLETED answer (the record changes at Stop); while a newer turn runs, that is still the previous one
  // it waits for the queue: "noted" only once the entry exists, else why not (io/vote.ts dropText)
  const r = await castReaction($, { kind, path: 'command' }, { L })
  return r === 'ok' ? `ACE: Vote noted (${kind === 'upvote' ? 'helpful' : 'not helpful'}) for the last answer.` : r.startsWith('dropped:') ? dropText(r.slice(8)) : refusalText(r as Refusal)
}
