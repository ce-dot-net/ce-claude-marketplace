// The mod's $.state contract (8.1.0): the context band and a writing command's pending confirmation.
export type AceProject = { orgId: string; projectId: string; name: string }
export type AceBand = {
  state: string | null
  line?: string
  projectId?: string | null
  suggestion?: AceProject | null
  projects?: AceProject[]
  picking?: boolean
  dismissed?: boolean
  busy?: string | null
} | null
export type AcePending = {
  label: string
  preview: string
  kind: 'cli' | 'exec' | 'bind' | 'clean' | 'login' | 'install' | 'export'
  path?: string
  argv?: string[]
  stdin?: string
  report?: string  // 8.2.0 kind 'cli': the NAME of a result formatter (lib/reports.ts reportLine); absent = the raw stdout
  orgId?: string
  projectId?: string
  cwd?: string     // 8.2.7 kind 'bind': the session cwd the press writes for (`--approved` must match it)
  target?: string  // 8.2.7 kind 'bind': the file the press writes (named in the preview, matched by `--approved`)
  scan?: { key: string, values: number, complete: boolean }  // /ace-bootstrap: the preview's history scan (HEAD|days|limit), reused by the run
  historyStop?: string  // /ace-bootstrap: the preview stopped the history part (the argv is then local-files)
} | null
export type AceShadow = { path: string; root: string } | null  // band [Remove] (cli 4.4.1 worktree_file_shadows_main)
export type AcePolicy = string | null  // 8.1.4: the dismissed client_policy band line
declare module 'claude-code' {
  interface PluginState {
    ace: {
      band: AceBand; pending: AcePending; shadow: AceShadow; policy: AcePolicy
      vote: string | null  // 8.4.5: a redraw trigger of the vote row (the voted / recorded task); never any text
      'backfill-run': null     // RETIRED (8.4.12): declared only so io/retired.ts can clear what an older version stored; never set to anything else
      'backfill-resume': null  // RETIRED (8.4.12): same
    }
  }
}
