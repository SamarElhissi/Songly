---
name: songly-run-tests
description: Runs Songly backend pytest and frontend Vitest on the fake-generator path. Use after Songly code changes, during QA review, or when verifying a worktree before opening a pull request into ai-agents.
paths:
  - backend/**/*.py
  - frontend/src/**/*.ts
  - frontend/src/**/*.tsx
  - frontend/package.json
---

# Songly run tests

Prefer the fake-generator path. Do not download ACE-Step or Hugging Face weights unless the task is specifically about real ACE-Step.

## Backend

From the repository root:

```powershell
.venv\Scripts\python -m pytest
```

`pytest.ini` sets `pythonpath = backend` and `testpaths = backend/tests`.

## Frontend

```powershell
cd frontend
npm test
```

Run `npm run build` when TypeScript, Vite, or production bundling could be affected.

## Rules

- Use the API virtualenv and `backend/requirements.txt`.
- Do not install the live app from root `requirements.txt`.
- Tests must not open the developer database or download model weights.
- If ffmpeg-dependent tests skip, report the skip. Do not treat a skip as a pass for audio behavior.
- Report the exact commands, pass/fail counts, and any failures.

## When to run which suite

- Backend-only change: pytest
- Frontend-only change: `npm test`
- Contract or cross-stack change: both suites
- QA review: both suites unless the coordinator scoped the review more narrowly
