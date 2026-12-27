// One line per problem state, the adoption line and the `ace-cli init` warnings. The only copy (the Python table it was once
// generated from is gone since 8.1.0): every reader imports it from here.
export const LINES = {
 "unbound": "ACE ▼ Repo not bound: /ace-configure",
 "not_logged_in": "ACE ▼ not logged in: /ace-login",
 "expired": "ACE ▼ login expired: /ace-login",
 "project_not_found": "ACE ▼ project not found: /ace-configure",
 "no_access": "ACE ▼ no access to the project: /ace-configure",
 "server_error": "ACE ▼ server not reachable",
 "cli_missing": "ACE ▼ ace-cli missing: /ace-install-cli",
 "config_refused": "ACE ▼ .ace/config.json holds apiToken/serverUrl and is ignored: /ace-configure",
 "config_invalid": "ACE ▼ binding file is not valid JSON: /ace-doctor"
}
export const ADOPT_LINE = "ACE: binding saved as .ace/config.json. Please commit it, then it holds in every clone and on every machine."
export const WARN_LINES = {
 "worktree_file_shadows_main": "ACE ▼ This worktree has its own .ace/config.json, which overrides the binding of the main checkout",
 "worktree_topology_untrusted": "ACE ▼ worktree layout cannot be verified (.git/commondir?): nothing written to the main checkout"
}
