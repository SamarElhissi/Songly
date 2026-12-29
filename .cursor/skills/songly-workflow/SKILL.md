---
name: songly-workflow
description: Coordinates the Songly multi-agent workflow. Use when planning Songly work, delegating to backend or frontend implementers, running architecture QA, opening a PR into ai-agents, or managing review and correction cycles.
icon: git-branch
color: blue
---

# Songly workflow

Use this playbook for Songly implementation work. `main` stays untouched. `ai-agents` is the integration branch.

## Roles

| Role | Agent | Writes code |
| --- | --- | --- |
| Coordinator | `coordinator` or the parent chat following this skill | No application code |
| Backend | `backend-implementer` | Backend only |
| Frontend | `frontend-implementer` | Frontend only |
| Reviewer | `architecture-qa` | No, readonly |

## Workflow

1. Inspect Git state with read-only commands. Do not reset, clean, or discard work.
2. Plan the task: scope, files, contract impact, tests, and done criteria.
3. Create a separate branch and worktree for each implementer:
   - `agent/backend/<task>`
   - `agent/frontend/<task>`
4. Ask for isolation when launching implementer subagents. Default subagents share the parent checkout. Cursor does not assign worktrees from agent config alone.
5. New Cursor worktrees run `.cursor/setup-worktree-windows.ps1` through `.cursor/worktrees.json`. That script installs backend and frontend dependencies and does not copy `.env`, databases, ACE-Step files, or model weights.
6. For API contract changes, run backend first, then frontend.
7. Implementers run the tests in `songly-run-tests`. The `stop` and `subagentStop` hooks also run the relevant suites and, on failure, return `followup_message` to the implementing agent.
8. After tests pass, the coordinator launches `architecture-qa` on the implementer branch. Hooks cannot start that review by themselves.
9. If QA returns `changes-requested`, resume the same implementer with the findings.
10. Repeat test and review until QA returns `approve` or the work is blocked.
11. Open a pull request into `ai-agents`. Do not merge. Do not modify `main`.

## Pull request rules

- Base branch: `ai-agents`
- Head branch: the implementer branch
- Include summary, test plan, and QA verdict
- Leave merge to a human after review and CI

## Stop conditions

Stop and report instead of continuing when:

- The change would modify `main`
- Existing work would be discarded
- A contract change is required and the other side of the stack is out of scope
- Tests fail after the correction cycle
- QA finds a critical issue that the implementer cannot resolve
