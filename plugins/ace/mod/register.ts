// ACE v8 production mod (DESIGN §13.1): search -> inject -> subagent inject (and the action search) -> detached learn with
// F-080 credit, in-process. 8.1.0: one binding core (context/), the context band (ui/band.ts), model-free commands. Python is only the learn queue helper and the spawned analyzers.
// ace-cli is consumed as-is via $.process.run; state lives on disk.
// Wiring only: one on(event, hook) per event; each hook hands its arguments and the per-load state to its handler.
import type { Register } from 'claude-code'
import { type Load, ensure, newLoad } from './io/state'
import { sessionStart, sessionEnd } from './handlers/session'
import { sessionCompact } from './handlers/compact'
import { promptCompose } from './handlers/compose'
import { absorbPending, promptSubmit } from './handlers/prompt'
import { classicUserPromptSubmit, classicStop, classicSubagentStop, classicPostTool } from './handlers/classic'
import { turnStart, turnComplete } from './handlers/turn'
import { agentSpawn } from './handlers/agent'
import { toolCall, toolCheck } from './handlers/tool'
import { commandRun } from './handlers/command'
import { toolJudge } from './handlers/permission'
import { renderBand } from './ui/band'
import { caught, noteSwallowed } from './io/health'
import { noteQueuedCommand } from './io/usermsg'
import { HOOKS, enterPart, seed, track } from './io/parts'

export const register: Register = (on) => {
  const L = newLoad(), P = L.health.parts
  // io/parts.ts fired counters: the registered set is named here, before any hook fires (the same names each hook below counts under; a glob
  // counts under its glob and the concrete next.event). Counting is synchronous and swallowed: track() hands the hook's own result back untouched.
  seed(P, HOOKS)  // io/parts.ts HOOKS: the one list of these registrations' names (tests/test_register_parts_source.py holds the two together)
  on('session.start', ($, e, next) => track(enterPart(P, 'session.start'), sessionStart($, L, e, next))).catch(($, e, next) => caught($, L, 'session.start', e, next))
  on('session.compact', ($, e, next) => track(enterPart(P, 'session.compact'), sessionCompact($, L, e, next))).catch(($, e, next) => caught($, L, 'session.compact', e, next))
  on('prompt.compose', ($, e, next) => track(enterPart(P, 'prompt.compose'), promptCompose($, L, e, next))).catch(($, e, next) => caught($, L, 'prompt.compose', e, next))
  on('prompt.submit', ($, e, next) => track(enterPart(P, 'prompt.submit'), promptSubmit($, L, e, next))).catch(($, e, next) => caught($, L, 'prompt.submit', e, next))
  on('classic.UserPromptSubmit', ($, e, next) => track(enterPart(P, 'classic.UserPromptSubmit'), classicUserPromptSubmit($, L, e, next))).catch(($, e, next) => caught($, L, 'classic.UserPromptSubmit', e, next))
  on('classic.Stop', ($, e, next) => track(enterPart(P, 'classic.Stop'), classicStop($, L, e, next))).catch(($, e, next) => caught($, L, 'classic.Stop', e, next))
  on('classic.SubagentStop', ($, e, next) => track(enterPart(P, 'classic.SubagentStop'), classicSubagentStop($, L, e, next))).catch(($, e, next) => caught($, L, 'classic.SubagentStop', e, next))
  // the proof a call ran (lib/refused.ts): both known on the floor (2.1.311); only the id is read, everything passes through
  on('classic.PostToolUse', ($, e, next) => track(enterPart(P, 'classic.PostToolUse'), classicPostTool(L, e, next))).catch(($, e, next) => caught($, L, 'classic.PostToolUse', e, next))
  on('classic.PostToolUseFailure', ($, e, next) => track(enterPart(P, 'classic.PostToolUseFailure'), classicPostTool(L, e, next))).catch(($, e, next) => caught($, L, 'classic.PostToolUseFailure', e, next))
  on('turn.start', ($, e, next) => track(enterPart(P, 'turn.start'), turnStart($, L, e, next))).catch(($, e, next) => caught($, L, 'turn.start', e, next))
  on('agent.spawn', ($, e, next) => track(enterPart(P, 'agent.spawn'), agentSpawn($, L, e, next))).catch(($, e, next) => caught($, L, 'agent.spawn', e, next))
  on('tool.call', ($, e, next) => track(enterPart(P, 'tool.call'), toolCall($, L, e, next))).catch(($, e, next) => caught($, L, 'tool.call', e, next))
  // `tool.judge` is not an event on Claude Code 2.1.311 (the manifest floor, verified with that binary): naming it refuses the WHOLE module. A glob is
  // the documented way to span versions (types: "hook a glob such as `prompt.*` and test `next.event`"): the `{ input }` matcher keeps only tool.check and tool.judge (the events whose input has an `input` key: tool.call has none, ace hears it on its own
  // on('tool.call'); tool.run is heard by nobody), so tool.offer / tool.describe / tool.list (a worker hop each, ~1,100 per turn)
  // never reach ace; the others pass straight through.
  // tool.check: its verdict is noted by tool_use_id (lib/refused.ts: who refused a call that tool.call then sees as an error), passed on unchanged.
  // tool.run is NOT heard: it is not an event on the floor (2.1.311), and naming it refuses the whole module; the classic post events say a call ran.
  on('tool.*', { input: /(?:)/ }, ($, e, next: any) => track(enterPart(P, 'tool.*', next.event), next.event === 'tool.judge' ? toolJudge($, L, e as any, next) : next.event === 'tool.check' ? toolCheck(L, e, next) : next(e))).catch(($, e, next: any) => next.event === 'tool.judge' ? caught($, L, 'tool.judge', e, next) : undefined)
  // the host's proof that a queued text was delivered into the running turn (io/usermsg.ts noteQueuedCommand). Not named: a floor host that lacks
  // `prompt.attachment` refuses a module naming it, and a glob spans versions; the matcher keeps every other prompt.* event (none has this `type`) off it.
  // The attachment is passed on unchanged, always.
  on('prompt.*', { type: 'queued_command' } as any, (($: any, e: any, next: any) => track(enterPart(P, 'prompt.*', next.event), promptAttachment($, L, e, next))) as any)
  on('turn.complete', ($, e, next) => track(enterPart(P, 'turn.complete'), turnComplete($, L, e, next))).catch(($, e, next) => caught($, L, 'turn.complete', e, next))
  on('session.end', ($, e, next) => track(enterPart(P, 'session.end'), sessionEnd($, L, e, next))).catch(($, e, next) => caught($, L, 'session.end', e, next))
  on('command.run', ($, e, next) => track(enterPart(P, 'command.run'), commandRun($, L, e, next))).catch(($, e, next) => caught($, L, 'command.run', e, next))
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => track(enterPart(P, 'ui.render'), renderBand($, L, e, next))).catch(($, e, next) => caught($, L, 'ui.render', e, next))
}
// prompt.* (register above): the host's proof that a queued text was delivered into the running turn; the attachment is passed on unchanged, always
async function promptAttachment($: any, L: Load, e: any, next: any) {
  if (next.event === 'prompt.attachment') {
    const kind = typeof e.origin?.kind === 'string' ? e.origin.kind : undefined
    try { const s = await ensure($, L); if (s && typeof e.text === 'string') await noteQueuedCommand($, L, s, e.text, e.agentId === undefined, kind) } catch { void noteSwallowed($, L, 'prompt.attachment') }
    // the same proof ends a waiting queued prompt's id: absorbed by the running task (handlers/prompt.ts absorbPending; ids only, no consent gate)
    try { const s = await ensure($, L); if (s && typeof e.text === 'string' && e.agentId === undefined) await absorbPending($, L, s, e.text, kind) } catch { void noteSwallowed($, L, 'prompt.attachment') }
  }
  return next(e)
}
