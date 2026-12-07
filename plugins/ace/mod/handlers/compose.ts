// prompt.compose: after a main compaction, the task's re-inject copy of the patterns as its own section.
import { readText } from '../io/fs'
import { noteSwallowed } from '../io/health'
import { type HookArgs, type Load, type Sess, conversationArm, injects, readState } from '../io/state'
import { isValidPatternId } from '../lib/render'

async function reinjectText($: any, s: Sess): Promise<string | undefined> { return (await readState($, s, 'main'))?.rendered_context || await readText($, `${s.sdir}/rendered-main.txt`) }
// stage c: the ids of the re-inject copy, visible while the section is composed (from the compaction to the next prompt);
// the domain shift of the main context skips them. ponytail: ids found by shape in the text (both layouts); a uuid inside
// a pattern's content counts too (at worst one row fewer)
export async function reinjectIds($: any, L: Load, s: Sess): Promise<string[]> {
  if (!L.compacted) return []
  const text = await reinjectText($, s).catch(() => undefined)
  return (text?.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|ctx-[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? []).filter(isValidPatternId)
}
export async function promptCompose($: HookArgs<'prompt.compose'>[0], L: Load, e: HookArgs<'prompt.compose'>[1], next: HookArgs<'prompt.compose'>[2]) {
  const r: any = await next(e)
  if (!L.compacted || !L.sess) return r
  try {
    if (!injects(await conversationArm($, L, L.sess))) return r  // stage c: the arm flag gates the re-inject too (fail closed)
    const text = await reinjectText($, L.sess)
    // ponytail: subagent requests composed in this window get the section too; per-request agent scoping when compose says who asks
    if (text) return { ...r, sections: [...(r?.sections ?? []).filter((x: any) => x.id !== 'ace:patterns'), { id: 'ace:patterns', text, scope: 'session' }] }
  } catch { /* never break the prompt */ void noteSwallowed($, L, 'compose') }
  return r
}
