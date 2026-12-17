export default [
 {
  "event": {
   "reason": "[Rule] destructive",
   "session_id": "sess-1",
   "tool_input": {
    "command": "rm -rf /tmp/build-cache"
   },
   "tool_name": "Bash"
  },
  "trace": {
   "agent_type": "permission_gate",
   "chain": "python",
   "conversation_id": "sess-1",
   "playbook_used": [],
   "render_control_pct": 0,
   "render_path": "mod",
   "render_variant": "budget",
   "result": {
    "denied_steps": 1,
    "failed_steps": 0,
    "outcome_rule": "permission-gate-1",
    "output": "denied",
    "success": false
   },
   "task": "PermissionDenied: Bash",
   "trajectory": [
    {
     "action": "Attempt Bash (verb='rm')",
     "result": "denied",
     "status": "denied",
     "step": 1,
     "tool": "Bash"
    }
   ]
  }
 },
 {
  "event": {
   "reason": "[Rule] net",
   "session_id": "sess-1",
   "tool_input": {
    "command": "API_KEY=sk-demo-0000 curl https://example.test/x"
   },
   "tool_name": "Bash"
  },
  "trace": {
   "agent_type": "permission_gate",
   "chain": "python",
   "conversation_id": "sess-1",
   "playbook_used": [],
   "render_control_pct": 0,
   "render_path": "mod",
   "render_variant": "budget",
   "result": {
    "denied_steps": 1,
    "failed_steps": 0,
    "outcome_rule": "permission-gate-1",
    "output": "denied",
    "success": false
   },
   "task": "PermissionDenied: Bash",
   "trajectory": [
    {
     "action": "Attempt Bash (verb='unknown')",
     "result": "denied",
     "status": "denied",
     "step": 1,
     "tool": "Bash"
    }
   ]
  }
 },
 {
  "event": {
   "reason": "[Rule] push",
   "session_id": "sess-1",
   "tool_input": {
    "command": "git push --force origin main"
   },
   "tool_name": "Bash"
  },
  "trace": {
   "agent_type": "permission_gate",
   "chain": "python",
   "conversation_id": "sess-1",
   "playbook_used": [],
   "render_control_pct": 0,
   "render_path": "mod",
   "render_variant": "budget",
   "result": {
    "denied_steps": 1,
    "failed_steps": 0,
    "outcome_rule": "permission-gate-1",
    "output": "denied",
    "success": false
   },
   "task": "PermissionDenied: Bash",
   "trajectory": [
    {
     "action": "Attempt Bash (verb='git push')",
     "result": "denied",
     "status": "denied",
     "step": 1,
     "tool": "Bash"
    }
   ]
  }
 },
 {
  "event": {
   "reason": "[Rule] edit",
   "session_id": "sess-1",
   "tool_input": {
    "file_path": "/proj/a.py",
    "new_string": "b",
    "old_string": "a"
   },
   "tool_name": "Edit"
  },
  "trace": {
   "agent_type": "permission_gate",
   "chain": "python",
   "conversation_id": "sess-1",
   "playbook_used": [],
   "render_control_pct": 0,
   "render_path": "mod",
   "render_variant": "budget",
   "result": {
    "denied_steps": 1,
    "failed_steps": 0,
    "outcome_rule": "permission-gate-1",
    "output": "denied",
    "success": false
   },
   "task": "PermissionDenied: Edit",
   "trajectory": [
    {
     "action": "Attempt Edit (input_keys=['file_path', 'new_string', 'old_string'])",
     "result": "denied",
     "status": "denied",
     "step": 1,
     "tool": "Edit"
    }
   ]
  }
 },
 {
  "event": {
   "reason": "[Rule] mcp",
   "session_id": "sess-1",
   "tool_input": {},
   "tool_name": "mcp__demo__ping"
  },
  "trace": {
   "agent_type": "permission_gate",
   "chain": "python",
   "conversation_id": "sess-1",
   "playbook_used": [],
   "render_control_pct": 0,
   "render_path": "mod",
   "render_variant": "budget",
   "result": {
    "denied_steps": 1,
    "failed_steps": 0,
    "outcome_rule": "permission-gate-1",
    "output": "denied",
    "success": false
   },
   "task": "PermissionDenied: mcp__demo__ping",
   "trajectory": [
    {
     "action": "Attempt mcp__demo__ping (input_keys=[])",
     "result": "denied",
     "status": "denied",
     "step": 1,
     "tool": "mcp__demo__ping"
    }
   ]
  }
 },
 {
  "event": {
   "reason": "[Rule] odd",
   "session_id": "sess-1",
   "tool_input": "not-a-dict",
   "tool_name": "Write"
  },
  "trace": {
   "agent_type": "permission_gate",
   "chain": "python",
   "conversation_id": "sess-1",
   "playbook_used": [],
   "render_control_pct": 0,
   "render_path": "mod",
   "render_variant": "budget",
   "result": {
    "denied_steps": 1,
    "failed_steps": 0,
    "outcome_rule": "permission-gate-1",
    "output": "denied",
    "success": false
   },
   "task": "PermissionDenied: Write",
   "trajectory": [
    {
     "action": "Attempt Write (input=non-dict)",
     "result": "denied",
     "status": "denied",
     "step": 1,
     "tool": "Write"
    }
   ]
  }
 }
]
