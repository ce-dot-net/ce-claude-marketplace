// The permission_gate trace (ace_permission_denied.py, v6.5.0 item 15): a classifier denial is a user-boundary signal, never a task. No payload leaves:
// the call is named by a structural fingerprint only (a Bash command family, or the input's key names). Pure; the send is handlers/permission.ts.
import { offCommand, visibleFamily } from './trace'
import { redactSafe } from './redact'

export const DEBOUNCE_S = 60  // max one trace per tool per 60 s
// the phrases of a classifier infrastructure failure, never of a genuine policy deny (ace_permission_denied._INFRA_MARKERS + the documented reason)
const INFRA_MARKERS = ['classifier unavailable', 'is temporarily unavailable, so auto mode cannot determine the safety', 'could not evaluate this action and is blocking it for safety', 'classifier transcript exceeded context window']
export const isInfraReason = (reason: unknown): boolean => typeof reason === 'string' && INFRA_MARKERS.some(m => reason.toLowerCase().includes(m))

// Python's repr() of a str, as the fingerprint shows it
const pyStr = (s: string): string => {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'"
  return q + s.replace(/\\/g, '\\\\').replace(new RegExp(q, 'g'), '\\' + q).replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + q
}
// full steps off (either switch): the off form's closed operation word for Bash (lib/trace.ts offCommand), nothing for any other tool (no key names)
export function fingerprint(tool: string, input: unknown, full = true): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input=non-dict'
  const i = input as Record<string, unknown>
  if (tool === 'Bash') { const cmd = String(i.command ?? ''); return `verb=${pyStr(!full ? offCommand(cmd) : cmd ? visibleFamily(cmd) : '')}` }
  return `input_keys=[${Object.keys(i).map(k => redactSafe(k)).sort().map(pyStr).join(', ')}]`
}
export function permissionTrace(a: { tool: string; input: unknown; sessionId?: string; pluginVersion: string; variant?: string; controlPct?: number; fullSteps?: boolean }) {
  const full = a.fullSteps !== false, fp = full || a.tool === 'Bash' ? fingerprint(a.tool, a.input, full) : ''
  const trace: any = {
    task: `PermissionDenied: ${a.tool}`,
    trajectory: [{ step: 1, tool: a.tool, action: fp ? `Attempt ${a.tool} (${fp})` : `Attempt ${a.tool}`, result: 'denied', status: 'denied' }],
    result: { success: false, failed_steps: 0, denied_steps: 1, output: 'denied', plugin_version: a.pluginVersion, outcome_rule: 'permission-gate-1' },
    playbook_used: [], agent_type: 'permission_gate', chain: 'mod',
  }
  if (a.sessionId) trace.conversation_id = a.sessionId.slice(0, 512)
  if (a.variant) { trace.render_variant = a.variant; trace.render_control_pct = a.controlPct ?? 0 }
  return trace
}
