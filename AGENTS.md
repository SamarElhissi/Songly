# AGENTS.md

Instructions for agents working in this repository. These notes describe the live Songly app as it exists in code, README, CI, and config. They are not a redesign.

The product name is Songly. The Python package is `songcraft`. FastAPI’s OpenAPI title is `SongCraft`.

Further reading:

- [README.md](README.md) — run instructions, limitations, licenses
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — architecture review
- [docs/CONFIG.md](docs/CONFIG.md) — `SONGCRAFT_*` environment variables

## Architecture

Songly is a local, single-user web app. The browser submits a text prompt. FastAPI stores a song row and returns immediately. One background worker generates audio. The UI polls until the song is `completed` or `failed`.

```
React UI :5173  --/api proxy-->  FastAPI :8000
                                   |-- SQLite (data/songcraft.db, WAL)
                                   |-- files (data/songs/{id}/)
                                   |-- in-process queue, one worker thread
                                         |-- run_song
                                               |-- ACE-Step subprocess (.venv-acestep)
```

Development is two processes. Vite serves the UI on port 5173 and proxies `/api` to `127.0.0.1:8000` (`frontend/vite.config.ts`). The API does not serve the built frontend.

Default generation path: ACE-Step 1.5 writes the full mix, including vocals, to `data/songs/{id}/final.mp3`. There is no `instrumental.wav` on that path.

Older staged path: used when `SONGCRAFT_MUSIC_GENERATOR` is not `acestep` (today that means `fake`, plus optional real lyrics/vocals/mixer/beats). Steps are `generating_music` → `analyzing_beats` → `writing_lyrics` → `synthesizing_vocals` → `mixing`.

`legacy/` is the Streamlit/AudioCraft prototype. `songcraft` does not import it. Root `requirements.txt` and `test_svc.py` belong to that prototype, not the FastAPI app.

### Backend

Composition root: `backend/songcraft/main.py` (`create_app`).

| Module | Role |
| --- | --- |
| `config.py` | Pydantic settings, `SONGCRAFT_` prefix, `.env` at repo root |
| `db.py` | SQLite engine, WAL, session context manager |
| `models.py` | `Song` table and `SongStatus` |
| `schemas.py` | Request/response models; `engine` and track flags |
| `api/songs.py` | HTTP routes |
| `queue.py` | `inprocess` worker thread or `inline` test queue |
| `recovery.py` | On startup, fail running jobs and re-queue `queued` ids |
| `pipeline/factory.py` | Select implementations by config name |
| `pipeline/runner.py` | `run_song` |
| `pipeline/ace_song.py`, `warm_worker.py`, `acestep_worker.py` | ACE-Step process boundary |

HTTP API (`/api/songs`):

| Method | Path | Result |
| --- | --- | --- |
| `POST` | `/api/songs` | 202, body status `queued` |
| `GET` | `/api/songs` | newest first |
| `GET` | `/api/songs/{id}` | one song; non-UUID → 404 |
| `GET` | `/api/songs/{id}/audio?track=final\|instrumental` | file or 404 `"Audio not ready"` |
| `DELETE` | `/api/songs/{id}` | 204; removes row and `data/songs/{id}/` |

Create closes the DB session before `enqueue`. An inline worker would otherwise deadlock on SQLite while the request still holds the connection (`api/songs.py`).

Statuses: `queued`, `generating_music`, `analyzing_beats`, `writing_lyrics`, `synthesizing_vocals`, `mixing`, `completed`, `failed`. On the ACE path, status stays `generating_music` until `completed`. `loading_models` is a `step_timings` key, not a status.

Schema is created with `SQLModel.metadata.create_all`. There are no migrations.

### ACE-Step

ACE-Step runs outside the API virtualenv because it needs its own PyTorch build and Python 3.11–3.12.

- Setup: `scripts/setup_acestep.ps1` (also `make setup`) clones ACE-Step 1.5 at pin `ca1e85fe9430179831e6bc6be790c332190a3866` into `ace-step/` and installs into `.venv-acestep`.
- Default interpreter: `<repo>/.venv-acestep/Scripts/python.exe` unless `SONGCRAFT_ACESTEP_PYTHON` is set.
- Worker script: `backend/songcraft/pipeline/acestep_worker.py`.
- Warm mode (default, `SONGCRAFT_ACESTEP_KEEP_WARM=true`): one process, JSON lines on stdin/stdout, ops `load` / `generate` / `shutdown`. Idle timeout default 600s. Song timeout default 300s.
- Cold mode (`KEEP_WARM=false`): one subprocess per song, request/result JSON files beside the output mp3.
- Models: `acestep-v15-turbo` and `acestep-5Hz-lm-0.6B`. Planner: `create_sample(..., vocal_language="en")`.
- If `SONGCRAFT_DEVICE=auto`, the ACE request sends `auto` and the worker resolves cuda, then mps, then cpu.
- Durations below 10s are raised to 10 before the ACE call (`acestep_duration`). After success, the runner writes that duration onto the song row.
- `AceStepGenerator.generate()` raises. The runner dispatches with `isinstance(..., AceStepGenerator)` and calls `generate_song`.

Stdout is the warm-worker protocol channel. The worker redirects ACE-Step prints to stderr. The parent skips non-JSON stdout lines.

### Frontend

Single page, no router. Named exports only.

| Path | Role |
| --- | --- |
| `frontend/src/main.tsx` | React root, `QueryClient` (`retry: 1`) |
| `frontend/src/App.tsx` | Form + song list |
| `frontend/src/api/client.ts` | `fetch`, JSON parse, runtime `parseSong` |
| `frontend/src/api/types.ts` | Status union and song DTO; must stay aligned with the API |
| `frontend/src/hooks/useSongs.ts` | `GET /api/songs`, query key `["songs"]` |
| `frontend/src/hooks/useSongPolling.ts` | Poll `GET /api/songs/{id}` every 2s until finished; patch the list cache |
| `frontend/src/components/*` | Form, list, card, progress |

Server state lives in TanStack Query. Prompt length is 3–500. The form duration slider is 10–30s. The API clamps duration to `SONGCRAFT_MIN_DURATION_SECONDS`–`SONGCRAFT_MAX_DURATION_SECONDS` (defaults 5–30).

## Coding conventions

These are patterns the live code already follows. There is no project linter or formatter config for the FastAPI app.

### Python (`backend/songcraft`, `backend/tests`)

- Type hints on functions; optional values use `X | None`, not `typing.Optional`.
- Pipeline slots and the job queue are `typing.Protocol`s (`pipeline/interfaces.py`, `queue.py`).
- Implementations are selected by string name in `factory.py` / `build_job_queue`. Unknown names raise `ValueError`.
- Heavy or optional imports (`torch`, `librosa`, `numpy`, `gtts`, `pydub`) happen inside functions so API startup and fake tests do not load them. `test_real_pipeline_builds_without_loading_weights` and `test_explicit_device_does_not_import_torch` check this.
- Private helpers use a leading underscore.
- Loggers are module-level (`logging.getLogger("songcraft.queue")`, `"songcraft.pipeline"`). Messages use `event key=value` text, for example `step_finished job_id=... step=... duration_s=...`.
- User-facing job failures are short sentences stored on `error_message`. Stack traces go to logs, not the API body (`test_failed_job_hides_the_exception_text`).
- Song file paths go through `songcraft.paths`.
- Timestamps go through `songcraft.clock.utcnow`.
- FastAPI handlers are synchronous `def` and take `Request` to reach `app.state`.
- DB access uses `Database.session()`. Sessions set `expire_on_commit=False`.
- JSON `step_timings` updates call `flag_modified`.
- Comments explain non-obvious constraints (SQLite session/enqueue order, Windows clock monotonicity, ACE stdout protocol).
- `acestep_worker.py` runs in `.venv-acestep` and must not import `songcraft`.

### TypeScript / React (`frontend/src`)

- `strict`, `noUnusedLocals`, and `noUnusedParameters` are on (`frontend/tsconfig.json`).
- Components, hooks, and API helpers use named exports. There are no default exports.
- Imports are relative (`./`, `../`).
- API responses are treated as `unknown` and validated in `parseSong` before use.
- Styling is one global `frontend/src/styles.css` with class names.
- Tests are colocated as `*.test.tsx` and use Vitest + Testing Library.

### What is not a repo convention

Do not assume Black, Ruff, ESLint, Prettier, mypy, or a coverage gate. Root `requirements.txt` pins `ruff`, but that file is the leftover prototype environment. CI does not lint or typecheck.

## Development commands

Use the API virtualenv and `backend/requirements.txt`. Do not install the live app from root `requirements.txt`.

Python 3.11 or 3.12. Node 24 is what README and CI use.

Fake generators (no GPU, no model downloads), from the repo root:

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r backend\requirements.txt
copy .env.example .env
```

Set every generator in `.env` to `fake` (`SONGCRAFT_MUSIC_GENERATOR`, `SONGCRAFT_LYRICS_GENERATOR`, `SONGCRAFT_VOCAL_SYNTHESIZER`, `SONGCRAFT_MIXER`, `SONGCRAFT_BEAT_ANALYZER`).

```powershell
cd frontend
npm install
cd ..
.venv\Scripts\python -m uvicorn songcraft.main:app --reload --app-dir backend --host 127.0.0.1 --port 8000
```

Second terminal:

```powershell
cd frontend
npm run dev
```

UI: `http://localhost:5173`. API: `http://127.0.0.1:8000`. OpenAPI: `/docs`.

Makefile targets, if `make` is on PATH: `make backend`, `make frontend`, `make test`, `make setup`. `make backend` uses `PYTHON ?= python`, not `.venv` automatically.

Real ACE-Step songs:

```powershell
make setup
# or: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup_acestep.ps1
copy .env.example .env
# leave SONGCRAFT_MUSIC_GENERATOR=acestep
.venv\Scripts\python -m pip install -r backend\requirements.txt
```

Prerequisites for real songs: NVIDIA GPU, `ffmpeg` on PATH. First real song downloads weights into `ace-step/checkpoints`. The PowerShell setup script is the documented install path; README says macOS/Linux installs via that script are untested.

Benchmark without the HTTP server:

```powershell
.venv\Scripts\python scripts\benchmark_generation.py
```

Settings: copy `.env.example` to `.env`. Full variable list is in [docs/CONFIG.md](docs/CONFIG.md).

Gitignored runtime paths include `.env`, `/data/`, `/ace-step/`, `.venv`, `.venv-acestep/`, `frontend/dist/`, `node_modules/`, and `ffmpeg/`.

## Testing requirements

CI (`.github/workflows/ci.yml`) on Ubuntu:

1. Install ffmpeg.
2. Python 3.11, `pip install -r backend/requirements.txt`.
3. `python -m pytest` with all generators `fake` and `SONGCRAFT_JOB_QUEUE=inline`.
4. Node 24, `npm ci`, `npm test` in `frontend/`.

CI does not download ACE-Step or Hugging Face weights, does not run `tsc`, and does not collect `legacy/tests` or `test_svc.py`.

Local commands:

```powershell
.venv\Scripts\python -m pytest
cd frontend
npm test
npm run build
```

`pytest.ini` sets `pythonpath = backend` and `testpaths = backend/tests`. Run pytest from the repository root.

Backend tests:

- Use `backend/tests/conftest.py` fixtures: `settings`, `settings_factory`, `client`.
- `IsolatedSettings` reads `SONGCRAFT_TEST_` and ignores `.env`, so tests cannot open the developer database.
- Default test settings use all-`fake` pipeline slots and `job_queue=inline`.
- ACE-Step tests must not load real weights. Use a monkeypatch on `AceStepGenerator.generate_song`, a fake cold `subprocess.run`, or `backend/tests/fake_acestep_worker.py` for the warm protocol.
- Tests that need ffmpeg use the `require_ffmpeg` fixture and skip when ffmpeg/ffprobe are missing.
- Optional native deps use `pytest.importorskip` (`numpy`, `librosa`, `pydub`, `torch`).
- `backend/requirements.txt` includes pytest and httpx, plus staged-path extras (`gTTS`, `librosa`, `pydub`, `transformers`). `torch` is not in that file; the instruct-lyrics test skips if torch is absent.

Frontend tests: `frontend/package.json` script `test` is `vitest run`. Current files: `useSongPolling.test.tsx`, `ProgressSteps.test.tsx`.

When changing behavior that existing tests already lock, update those tests in the same change. Relevant locks include:

- Create returns 202 with status `queued`; a later GET can show `completed` under the inline queue.
- Prompt strip and 3–500 validation; duration clamp.
- Failed jobs hide exception text.
- Startup fails interrupted songs and finishes queued ones.
- ACE runner skips staged vocal steps; warm worker reuses, idles out, restarts after crash/timeout/OOM.
- Fake tests never download weights.

## Rules for modifying the application

1. Change the live app under `frontend/` and `backend/songcraft/`. Do not wire `legacy/` into `build_pipeline` or the FastAPI app unless the task is explicitly about the archive.

2. Keep ACE-Step in `.venv-acestep`. Do not import `acestep` from the API process. Keep `warm_worker.py`, `ace_song.py`, `acestep_worker.py`, and `fake_acestep_worker.py` on the same JSON-line protocol (`load`, `generate`, `shutdown`, `ready`, `result`, `bye`).

3. Preserve the create-then-poll contract: `POST /api/songs` returns 202 before generation finishes. Commit each running status before the slow step so polls can observe it. Closing the tab must remain safe; the list reloads from the server.

4. Keep persistence split: song metadata in SQLite, audio under `data/songs/{id}/`. Delete must remove both the row and that directory. Track flags are computed from file existence at read time.

5. Keep user-facing errors short. Do not put stack traces or internal exception text on `error_message`.

6. Add a new generator by implementing the matching Protocol in `interfaces.py`, registering the name in `factory.py`, and documenting the env value. Tests continue to use `fake` and must not download weights.

7. On the ACE path, do not expect an instrumental file or the five staged statuses. The UI uses `engine` (`acestep` vs `staged`) to choose progress chrome. `engine` is currently derived from live `music_generator` settings, not stored on the row.

8. If you change the song JSON shape or statuses, update `schemas.py`, `frontend/src/api/types.ts`, and `parseSong` together.

9. If you change the `Song` table, remember there is no migration layer. `create_all` will not alter an existing `data/songcraft.db`.

10. Close the request DB session before enqueue. Keep SQLite usable from both the request thread and the worker thread (`check_same_thread=False`, WAL).

11. Do not commit `.env`, generated songs, the SQLite file, ACE-Step checkouts/weights, or virtualenvs.

12. Do not treat architecture-review suggestions in `docs/ARCHITECTURE.md` as already-accepted work. Implement only what the current task asks for.

13. After code changes, run the backend pytest suite and the frontend Vitest suite. Prefer the fake-generator path unless the task is specifically about real ACE-Step.
