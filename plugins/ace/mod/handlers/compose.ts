// prompt.compose: after a main compaction, the task's re-inject copy of the patterns as its own section.
import { readText } from '../io/fs'
import { noteSwallowed } from '../io/health'
import { type HookArgs, type Load, type Sess, conversationArm, injects, readState, updateState } from '../io/state'
import { findPatternIds } from '../lib/render'

async function reinjectText($: any, s: Sess): Promise<string | undefined> { return (await readState($, s, 'main'))?.rendered_context ?? await readText($, `${s.sdir}/rendered-main.txt`) }
// stage c: the ids of the re-inject copy, visible while the section is composed (from the compaction to the next prompt);
// the action search of the main context skips them. ponytail: ids found by shape in the text (both layouts); a uuid inside
// a pattern's content counts too (at worst one row fewer)
export async function reinjectIds($: any, L: Load, s: Sess): Promise<string[]> {
  if (!L.compacted) return []
  const text = await reinjectText($, s).catch(() => undefined)
  return findPatternIds(text)
}
export async function promptCompose($: HookArgs<'prompt.compose'>[0], L: Load, e: HookArgs<'prompt.compose'>[1], next: HookArgs<'prompt.compose'>[2]) {
  const r: any = await next(e)
  if (!L.compacted || !L.sess) return r
  try {
    if (!injects(await conversationArm($, L, L.sess))) return r  // stage c: the arm flag gates the re-inject too (fail closed)
    // ONE read of the state: the copy, its ids / log ids / contents and the task they belong to. The merge below is anchored to that task and checked inside the
    // queued update, so a reset between the read and the merge cannot move this task's credit into the next one.
    const st = await readState($, L.sess, 'main')
    const text: string | undefined = st?.rendered_context ?? await readText($, `${L.sess.sdir}/rendered-main.txt`)
    // 8.4.12: the copy re-shows the rows of THAT earlier search (rendered_shown, with its cached flag): they join its shown_by_retrieval entry;
    // when that search showed nothing fresh it has none yet, and the replay gives it one of its own. No id is invented.
    // The replay also carries its own lesson ids, log ids and contents into the state: a lesson the model sees again after the compaction earns credit and matches evidence.
    // ponytail: this writes the state on every prompt.compose while compacted (a union, idempotent); once per replay would need a marker.
    const rs = text ? st?.rendered_shown : undefined
    const plain = (x: any) => x && typeof x === 'object' && !Array.isArray(x) ? x : {}
    const rc: Record<string, number> = plain(st?.rendered_credit), rco: Record<string, string> = plain(st?.rendered_contents)
    if (rs?.retrieval_id && Array.isArray(rs.log_ids)) await updateState($, L, L.sess, 'main', { shown: rs, ids: Object.keys(rc), rlog: rc, contents: rco, expectTask: st?.task_session_id ?? null })
    // ponytail: subagent requests composed in this window get the section too; per-request agent scoping when compose says who asks
    if (text) return { ...r, sections: [...(r?.sections ?? []).filter((x: any) => x.id !== 'ace:patterns'), { id: 'ace:patterns', text, scope: 'session' }] }
  } catch { /* never break the prompt */ void noteSwallowed($, L, 'compose') }
  return r
}
