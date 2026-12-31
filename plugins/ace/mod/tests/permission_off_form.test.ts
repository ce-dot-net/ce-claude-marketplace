// The permission-denied trace follows the off form: with full steps off (either switch) a Bash call is named by the closed operation word
// (lib/trace.ts offCommand) and any other tool by its name alone (no input key names). With full steps on: unchanged. Synthetic names only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { permissionTrace } from '../lib/permission.ts'

const P = (tool: string, input: unknown, fullSteps?: boolean) => permissionTrace({ tool, input, pluginVersion: '8.4.30', fullSteps } as any).trajectory[0].action
test('off: Bash names the program and a known subcommand only', () => {
  expect(P('Bash', { command: 'git add secret-customer-list.xlsx' }, false)).toBe("Attempt Bash (verb='git add')")
  expect(P('Bash', { command: './deploy-acme.sh --target PRODHOST_1' }, false)).toBe("Attempt Bash (verb='a command')")
})
test('off: another tool is named alone, no input key names', () => {
  expect(P('mcp__srv__send_message', { recipient_acme_board: 'x', body: 'y' }, false)).toBe('Attempt mcp__srv__send_message')
})
test('on: unchanged (the family, the key names)', () => {
  expect(P('Bash', { command: 'git add secret-customer-list.xlsx' }, true)).toBe("Attempt Bash (verb='git add secret-customer-list.xlsx')")
  expect(P('Write', { file_path: '/p', content: 'c' })).toBe("Attempt Write (input_keys=['content', 'file_path'])")
})
// C744: with full steps on, the key names of a denied non-Bash tool go through the shared cleaning (a key it changes: its cleaned form)
test('C744 on: a key name holding a secret never leaves; ordinary key names unchanged', () => {
  const a = P('mcp__srv__call', { 'AKIAINVENTED0000TEST': 1, 'password=Hunter2-invented-0000': 2, body: 'y' }, true)
  expect(a).not.toMatch(/AKIAINVENTED0000TEST|Hunter2-invented-0000/)
  expect(a).toContain("'body'")
  expect(a).toMatch(/^Attempt mcp__srv__call \(input_keys=\[.*\]\)$/)
})
