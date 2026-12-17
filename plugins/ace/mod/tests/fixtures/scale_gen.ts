// synthetic search response generator (deterministic)
let seed = 12345
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
const W = 'the client should when plugin render pattern search state trace hook budget gate lesson ceiling retrieval score bandit rank context inject cache redact queue token session subagent prompt domain shift compaction dedupe vote evidence haystack handler config path value cap limit measure server response field array object string number parse write read file spawn process timeout retry'.split(' ')
const TOK = ['`plugins/ace/mod/lib/render.ts`', '`renderBudget`', '`mergeState`', '`--top-k`', 'lib/state.ts', '`bandit_rank`', 'hoistAndStrip', '`ACE_TRACE_HARD_CAP_BYTES`', 'io/spawn.ts', '`usedPatternIds`']
const text = (n: number) => { let s = ''; while (s.length < n) s += (rnd() < 0.08 ? TOK[Math.floor(rnd() * TOK.length)] : W[Math.floor(rnd() * W.length)]) + ' '; return s.slice(0, n).trim() + '.' }
const hex = (n: number) => { let s = ''; for (let i = 0; i < n; i++) s += Math.floor(rnd() * 16).toString(16); return s }
const uuid = () => `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`
export type Shape = 'steep' | 'flat'
export function gen(N: number, shape: Shape, opt: { tiny?: boolean; ctx?: boolean; shuffle?: boolean; rerank?: number } = {}) {
  const rows: any[] = []
  for (let i = 0; i < N; i++) {
    let score: number
    if (shape === 'flat') score = 0.8 - 0.0399 * (i / Math.max(1, N - 1))      // all within 5% of top (>= 0.7601 > 0.76)
    else score = i < 8 ? 0.8 - 0.004 * i : 0.7 - 0.4 * ((i - 8) / Math.max(1, N - 9))  // 8 admitted, then 0.70 -> 0.30
    score = Math.round(score * 1e6) / 1e6
    const ev = [text(150)]; if (rnd() < 0.5) ev.push(text(150))
    rows.push({
      id: opt.ctx ? 'ctx-' + hex(4) + i.toString(36) : uuid(), domain: 'ace-plugin-release-management', section: ['strategies_and_hard_rules', 'useful_code_snippets', 'apis_to_use'][i % 3],
      content: opt.tiny ? text(10) : text(300 + Math.floor(rnd() * 400)), root_cause: opt.tiny ? '' : text(200), error_context: opt.tiny ? '' : text(150),
      evidence: opt.tiny ? [] : ev, confidence: Math.round(rnd() * 100) / 100, helpful: Math.round(rnd() * 30) / 10, harmful: 0, cumulative_v15_reward: rnd() * 3,
      n_hot_pos: 0, n_hot_neg: 0, isAtRisk: false,
      match_factors: { bandit_rank: i + 1, semantic_score: score, retrieval_log_id: 1_000_000 + i, ...(opt.rerank && i < opt.rerank ? { rerank_score: Math.round((0.95 - 0.01 * i) * 1e6) / 1e6 } : {}) },
    })
  }
  if (opt.shuffle !== false) for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]] }
  return { retrieval_id: uuid(), similar_patterns: rows, count: N, domains_summary: { 'ace-plugin-release-management': N }, search_params: { top_k: N, org: 'o', project: 'p' },
    tokens_in_response: N * 300, local_count: 0, session_id: uuid(), feedback_downvote: true, render_control_pct: 20, vote_scope: true }
}
export { text, uuid }
