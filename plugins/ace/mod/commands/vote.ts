// 8.4.5 /ace-up and /ace-down: the typed twins of the band's vote row, the same castVote (io/vote.ts). Registered `immediate` (they run
// while Claude works), model-free, no task (isNoTaskCommand: the prompt hook neither searches nor injects). The short aliases aup / adown
// are tried first; an engine that refuses them (a name another command holds refuses the whole registration) still gets the primary names.
import { type Load } from '../io/state'
import { type VoteKind, castVote } from '../io/vote'

const KIND: Record<string, VoteKind> = { 'ace-up': 'upvote', aup: 'upvote', 'ace-down': 'downvote', adown: 'downvote' }
export const voteKind = (command: string): VoteKind | undefined => KIND[command]

export async function registerVoteCommands($: any) {
  try { await $.command.register({ name: 'ace-up', description: 'Rate the last answer that used ACE patterns: helpful', aliases: ['aup'], immediate: true }) }
  catch { await $.command.register({ name: 'ace-up', description: 'Rate the last answer that used ACE patterns: helpful', immediate: true }).catch(() => undefined) }
  try { await $.command.register({ name: 'ace-down', description: 'Rate the last answer that used ACE patterns: not helpful', aliases: ['adown'], immediate: true }) }
  catch { await $.command.register({ name: 'ace-down', description: 'Rate the last answer that used ACE patterns: not helpful', immediate: true }).catch(() => undefined) }
}

export async function voteCmd($: any, L: Load, kind: VoteKind): Promise<string> {
  const r = await castVote($, L, kind)
  if (r === 'control') return 'ACE: no vote in this session (control group)'
  // the rule: a command acts on the last COMPLETED answer (the record changes at Stop); while a newer turn runs, that is still the previous one
  return r === 'ok' ? `ACE: Vote noted (${kind === 'upvote' ? 'helpful' : 'not helpful'}) for the last answer.`
    : r === 'voted' || r === 'stale' ? 'ACE: Already voted on this task.' : 'ACE: Nothing to vote on (no recent answer with patterns).'
}
