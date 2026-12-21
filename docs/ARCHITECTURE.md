# Songly architecture analysis

This document is a read-only architecture review of the Songly repository as of 21 December 2026. It maps the live application, the ACE-Step 1.5 integration, the HTTP API, persistence, tests, and the main design risks. No application code was changed as part of this review.

Songly is a local, single-user web app. A browser submits a text prompt; FastAPI stores a song row, a background worker generates audio, and the UI polls until the song is finished. The default generator is ACE-Step 1.5, which writes a full mix with vocals. An older staged pipeline (instrumental, beats, lyrics, vocals, mix) still exists and is used when music generation is set to `fake` or another non-ACE generator.

The Python package is named `songcraft`. The product name in the UI and README is Songly. FastAPI’s OpenAPI title is still `SongCraft`.

The short design notes that previously lived in this file (ACE-Step vs staged path, swap points) are retained in sections 2 and 3.

## 1. Project structure

```
Songly/
├── README.md
├── LICENSE
├── Makefile                 # backend, frontend, test, setup
├── pytest.ini               # pythonpath=backend, testpaths=backend/tests
├── requirements.txt         # leftover Streamlit/AudioCraft pin set
├── test_svc.py              # leftover SVC install probe
├── .env.example
├── .gitignore
├── .github/workflows/ci.yml
├── docs/
│   ├── ARCHITECTURE.md      # this analysis
│   └── CONFIG.md            # environment variables
├── assets/                  # README demo image and sample mp3s
├── scripts/
│   ├── setup_acestep.ps1    # clone ACE-Step 1.5, create .venv-acestep
│   └── benchmark_generation.py
├── frontend/                # React 19 + TypeScript + Vite
│   ├── package.json
│   ├── vite.config.ts
│   ├── index.html
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── styles.css
│       ├── api/{client.ts,types.ts}
│       ├── hooks/{useSongs.ts,useSongPolling.ts}
│       └── components/{PromptForm,SongList,SongCard,ProgressSteps}
├── backend/
│   ├── requirements.txt     # FastAPI app + older-pipeline extras
│   ├── songcraft/
│   │   ├── main.py          # FastAPI app factory and lifespan
│   │   ├── config.py
│   │   ├── db.py
│   │   ├── models.py
│   │   ├── schemas.py
│   │   ├── paths.py
│   │   ├── clock.py
│   │   ├── device.py
│   │   ├── queue.py
│   │   ├── recovery.py
│   │   ├── api/songs.py
│   │   └── pipeline/
│   │       ├── factory.py
│   │       ├── interfaces.py
│   │       ├── runner.py
│   │       ├── ace_song.py
│   │       ├── warm_worker.py
│   │       ├── acestep_worker.py
│   │       ├── fakes.py
│   │       ├── lyrics.py, vocals.py, mixer.py
│   │       ├── analyze.py, beats.py, melody.py, text.py
│   └── tests/
├── legacy/                  # Streamlit prototype + vendored AudioCraft
│   ├── main.py
│   ├── components/
│   ├── audiocraft/
│   ├── checkpoints/
│   └── tests/               # empty test files
├── ace-step/                # gitignored ACE-Step 1.5 checkout (setup script)
├── .venv/                   # API virtualenv (not present in this workspace)
├── .venv-acestep/           # ACE-Step virtualenv (gitignored)
└── data/                    # gitignored SQLite DB and song files
```

Runtime artifacts that the running app owns:

| Path | Role |
| --- | --- |
| `data/songcraft.db` | SQLite database |
| `data/songs/{id}/final.mp3` | Finished mix (ACE-Step and staged path) |
| `data/songs/{id}/instrumental.wav` | Staged path only |
| `data/songs/{id}/vocals/line_{n}.mp3` | Staged path only |
| `ace-step/checkpoints/` | ACE-Step weights, downloaded on first real song |
| `.venv-acestep/Scripts/python.exe` | Default ACE-Step interpreter on Windows |

`legacy/` is not imported by `songcraft`. Root `requirements.txt`, `test_svc.py`, and `temp/input.ds` belong to the earlier prototype, not the FastAPI app.

## 2. Frontend and backend architecture

### Runtime topology

```mermaid
flowchart LR
  Browser["React UI :5173"] -->|"/api proxy"| API["FastAPI :8000"]
  API --> DB["SQLite WAL"]
  API --> Disk["data/songs/id/"]
  API --> Q["In-process queue, one worker thread"]
  Q --> Runner["run_song"]
  Runner --> ACE["ACE-Step subprocess in .venv-acestep"]
  ACE --> Disk
  DB --> Browser
  Disk --> Browser
```

Development is two processes. Vite serves the UI on port 5173 and proxies `/api` to `127.0.0.1:8000`. The API does not serve the built frontend. There is no production reverse-proxy or static-file story in the repo.

CORS allows `http://localhost:5173` by default (`SONGCRAFT_CORS_ORIGINS`). Credentials are enabled. There is no authentication, session, or per-user isolation.

### Frontend

The UI is a single page with no router.

| Layer | Responsibility |
| --- | --- |
| `main.tsx` | React 19 root, `QueryClient` with `retry: 1` |
| `App.tsx` | Header, prompt form, song list, load/error states |
| `api/client.ts` | `fetch` wrapper, JSON parsing, runtime validation of song payloads |
| `api/types.ts` | Status union, song DTO, pipeline step labels |
| `hooks/useSongs.ts` | Loads `GET /api/songs` into query key `["songs"]` |
| `hooks/useSongPolling.ts` | Polls `GET /api/songs/{id}` every 2s while a song is unfinished; writes the result back into the list cache |
| `PromptForm` | Prompt 3–500 chars, duration slider 10–30s, `POST /api/songs` |
| `SongList` / `SongCard` | One card per song; delete with `window.confirm`; HTML audio players |
| `ProgressSteps` | ACE-Step shows “Generating” (and model-load time when present); staged path shows five steps |

State lives in TanStack Query. Creating a song prepends the 202 payload to the list cache. Each unfinished card starts its own poller. Finished cards stop polling. Audio URLs are same-origin `/api/songs/{id}/audio?track=final|instrumental`.

The form slider starts at 10 seconds because ACE-Step’s minimum is 10. The API still accepts 5–30 seconds and clamps outside that range.

### Backend

`create_app()` in `backend/songcraft/main.py` is the composition root.

Startup (`lifespan`):

1. Resolve settings from `SONGCRAFT_*` and `.env`.
2. Open SQLite, create tables, ensure `data/` and `data/songs/`.
3. Build the pipeline from config names (`factory.build_pipeline`).
4. Recover interrupted jobs: running statuses become `failed` with `"Interrupted by server restart"`; `queued` ids are collected.
5. Start the job queue and re-enqueue recovered queued ids.
6. On shutdown, stop the ACE-Step worker if present, then stop the queue.

Request handling is synchronous FastAPI. Each handler opens a short SQLModel session. The worker thread opens its own sessions. SQLite is configured with `check_same_thread=False`, a 30s busy timeout, and WAL.

Settings (`config.py`) are a cached Pydantic `BaseSettings` object. Duration is clamped in the create handler. Pipeline implementations are chosen by string name.

### Job execution

Two queue implementations share a small protocol:

- `inprocess` (default): one daemon thread, unbounded `queue.Queue`, songs run one at a time.
- `inline`: the handler runs inside `enqueue`. Tests use this so a create request finishes the song before the next GET.

`run_song` is the only job handler. It branches on type:

- If `pipeline.music` is an `AceStepGenerator`, it calls `generate_song` and skips beats, lyrics, vocals, and mixing.
- Otherwise it walks the five staged statuses.

Each step commits the new status before the slow work so a poll can observe progress. Failures store a short sentence on the row. Stack traces stay in logs.

### Persistence split

Metadata lives in SQLite. Audio lives on disk under `data/songs/{id}/`. Track availability is computed at read time by checking whether `final.mp3` and `instrumental.wav` exist. Deleting a song removes the row and `shutil.rmtree`s the song directory.

### Two generation engines

```mermaid
flowchart TD
  Create["POST /api/songs"] --> Queued["status=queued"]
  Queued --> Worker["worker: run_song"]
  Worker --> Branch{"music generator is AceStepGenerator?"}
  Branch -->|yes| ACE["generating_music → ACE-Step full mix"]
  ACE --> Done["completed"]
  Branch -->|no| S1["generating_music: instrumental wav"]
  S1 --> S2["analyzing_beats"]
  S2 --> S3["writing_lyrics"]
  S3 --> S4["synthesizing_vocals"]
  S4 --> S5["mixing → final.mp3"]
  S5 --> Done
```

`POST /api/songs` stores a `queued` row and returns 202. `InProcessJobQueue` runs one song at a time. When `pipeline.music` is an `AceStepGenerator`, `run_song` calls `generate_song` only: status stays on `generating_music`, then `completed`. Lyrics, BPM, and the duration sent to ACE-Step are written on the song row. No instrumental file is produced.

When music is not ACE-Step (currently `fake`, or a future non-ACE generator), the runner walks:

1. `generating_music` — instrumental wav
2. `analyzing_beats` — tempo + beat times
3. `writing_lyrics` — line text from the lyrics generator
4. `synthesizing_vocals` — one clip per line (optional note list for `melody`)
5. `mixing` — overlay onto the instrumental → `final.mp3`

That path can expose both `instrumental` and `final` track flags. ACE-Step only exposes `final`.

The staged path is still fully wired: Qwen instruct or GPT-2 lyrics, gTTS or pitch-shifted gTTS “melody” vocals, librosa beats, pydub mix. ACE-Step is the product path. The staged path is the test path (`fake`) and a leftover experiment path.

`AceStepGenerator.generate()` raises, because ACE-Step does not produce a separate instrumental. The runner therefore cannot treat ACE-Step as a normal `MusicGenerator`. Dispatch is an `isinstance` check.

An archived MusicGen + AudioCraft tree lives under `legacy/audiocraft/` and is not wired into `build_pipeline`.

### Swapping models

`backend/songcraft/pipeline/factory.py` selects each slot by name from settings:

| Slot | Config key | Names in code today |
| --- | --- | --- |
| Music | `SONGCRAFT_MUSIC_GENERATOR` | `acestep`, `fake` |
| Lyrics | `SONGCRAFT_LYRICS_GENERATOR` | `instruct`, `gpt2`, `fake` |
| Vocals | `SONGCRAFT_VOCAL_SYNTHESIZER` | `melody`, `gtts`, `fake` |
| Mixer | `SONGCRAFT_MIXER` | `pydub`, `fake` |
| Beats | `SONGCRAFT_BEAT_ANALYZER` | `librosa`, `fake` |

Add a new implementation behind the matching Protocol in `interfaces.py`, register it in `factory.py`, and point the env var at the new name. Tests use all-`fake` and never download weights. Lyrics, vocals, mixer, and beats are ignored while `MUSIC_GENERATOR=acestep`.

## 3. ACE-Step 1.5 integration

ACE-Step is isolated from the API process because it needs its own PyTorch build and Python 3.11–3.12.

### Install

`scripts/setup_acestep.ps1` (also `make setup`):

1. Finds Python 3.11 or 3.12.
2. Installs `uv` if needed.
3. Clones `https://github.com/ACE-Step/ACE-Step-1.5` into `ace-step/` and checks out pin `ca1e85fe9430179831e6bc6be790c332190a3866`.
4. Creates `.venv-acestep` and runs `uv sync` with `UV_PROJECT_ENVIRONMENT` pointing at that venv.
5. Verifies `import acestep`.

Weights are not downloaded at setup. The first real song calls ACE-Step’s `ensure_main_model` and `ensure_lm_model`, which write into `ace-step/checkpoints`.

The setup script is Windows PowerShell. README states macOS and Linux installs through this script are untested. The default interpreter path is `.venv-acestep/Scripts/python.exe`, which is the Windows venv layout.

### Process boundary

`AceStepGenerator` (`pipeline/ace_song.py`) is the API-side adapter.

| Mode | Config | Behavior |
| --- | --- | --- |
| Warm (default) | `SONGCRAFT_ACESTEP_KEEP_WARM=true` | One long-lived worker, JSON lines on stdin/stdout, models stay loaded |
| Cold | `KEEP_WARM=false` | One subprocess per song; request/result JSON files next to the output mp3 |

The subprocess is `SONGCRAFT_ACESTEP_PYTHON` running `backend/songcraft/pipeline/acestep_worker.py`. With keep-warm, that process stays up, loads `acestep-v15-turbo` and `acestep-5Hz-lm-0.6B` once, and accepts later songs as JSON lines on stdin. It exits after `SONGCRAFT_ACESTEP_IDLE_SECONDS` or when the API stops.

Warm-worker lifecycle (`warm_worker.py`):

- The process starts on the first song, not at API startup.
- Protocol ops: `load`, `generate`, `shutdown`.
- Idle timer (`SONGCRAFT_ACESTEP_IDLE_SECONDS`, default 600) shuts the process down so the GPU can be released. `0` keeps it until the API stops.
- Song timeout (`SONGCRAFT_ACESTEP_SONG_TIMEOUT_SECONDS`, default 300) kills a hung worker. The next song starts a new process.
- Crash, timeout, protocol mismatch, or fatal OOM stops the worker. The next song respawns it.
- On Windows, a Job Object with `KILL_ON_JOB_CLOSE` ties the worker to the API process.
- Stdout is the protocol channel. The worker redirects ACE-Step’s own prints to stderr. The parent also skips non-JSON stdout lines.

Cold mode has no song timeout around `subprocess.run`.

### What the worker does

`acestep_worker.py` runs inside `.venv-acestep`.

Load:

1. Import ACE-Step handlers.
2. Ensure `acestep-v15-turbo` and `acestep-5Hz-lm-0.6B` checkpoints.
3. `AceStepHandler.initialize_service` with `compile_model=True`, CPU offload, `int8_weight_only` quantization, flash attention off.
4. `LLMHandler.initialize` with backend `pt` and CPU offload.

Render:

1. `create_sample(llm, query=prompt, instrumental=False, vocal_language="en")` plans caption, lyrics, BPM, key, and time signature.
2. `generate_music` with `task_type="text2music"`, 8 inference steps, guidance 1.0, shift 3.0, ODE, `thinking=True`, batch size 1, `audio_format="mp3"`.
3. Copy the produced file to `data/songs/{id}/final.mp3`.
4. Return lyrics and BPM to the API.

Device handling: if `SONGCRAFT_DEVICE=auto`, the ACE request still sends `cuda`. CPU and MPS are used only when set explicitly. README notes ACE-Step documents CPU/MPS, while Songly’s worker currently passes CUDA for `auto`.

Duration handling: the API stores the clamped request duration (5–30 by default). Before the worker call, `acestep_duration` lifts values below 10 up to 10 and caps at 600. After success, the runner overwrites `song.duration_seconds` with the duration actually sent to ACE-Step.

Progress on the ACE path:

- Status stays `generating_music` for the whole job. There is no `loading_models` status.
- The first song that loads weights records `step_timings.loading_models`. Later songs on a warm process record only `generating_music`.
- The UI shows a single “Generating” step, plus the load line when that timing exists.

Hard-coded generation choices (not exposed in the UI or settings): English vocals, turbo DiT, 0.6B planner, 8 steps, int8, compile, CPU offload. The user cannot supply lyrics; the planner always writes them. README notes planner lyrics may ignore parts of the prompt.

ACE-Step mp3 export needs `ffmpeg` on PATH for the worker’s `AudioSaver`.

## 4. API endpoints and database models

### HTTP API

Router prefix: `/api`. Songs router prefix: `/songs`. FastAPI also exposes `/docs` and `/redoc` by default. There is no health, metrics, or cancel endpoint.

| Method | Path | Status | Behavior |
| --- | --- | --- | --- |
| `POST` | `/api/songs` | 202 | Validate prompt and duration, insert `queued` row, enqueue, return `SongRead` with status still `queued` |
| `GET` | `/api/songs` | 200 | All songs, newest `created_at` first, then `id` |
| `GET` | `/api/songs/{song_id}` | 200 / 404 | One song. Non-UUID ids return 404 |
| `GET` | `/api/songs/{song_id}/audio?track=final\|instrumental` | 200 / 400 / 404 | Stream `final.mp3` (`audio/mpeg`) or `instrumental.wav` (`audio/wav`). Missing file: 404 `"Audio not ready"` |
| `DELETE` | `/api/songs/{song_id}` | 204 / 404 | Delete files and row |

Create body (`SongCreate`):

- `prompt`: string, stripped, length 3–500
- `duration_seconds`: finite float, then clamped to `[min_duration_seconds, max_duration_seconds]` (defaults 5–30)

Read body (`SongRead`):

| Field | Source |
| --- | --- |
| `id`, `prompt`, `duration_seconds`, `status`, `error_message`, `lyrics`, `tempo_bpm`, `step_timings`, `created_at`, `updated_at` | Song row |
| `engine` | `"acestep"` if current `music_generator` is `acestep`, else `"staged"`. Not stored on the row |
| `tracks.instrumental` / `tracks.final` | File existence at read time |

Validation errors use FastAPI’s 422 shape. The frontend joins `detail[].msg` when `detail` is a list.

OpenAPI is generated from these Pydantic models. There is no separate API version prefix.

### Database

Engine: SQLite via SQLModel / SQLAlchemy. Default URL: `sqlite:///./data/songcraft.db`. Schema is created with `SQLModel.metadata.create_all`. There are no migrations.

One table: `song`.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | string PK | UUID4 |
| `prompt` | string | User text |
| `duration_seconds` | float | Clamped on create; ACE path may rewrite after generation |
| `status` | string, indexed | See statuses below |
| `error_message` | string, nullable | User-facing failure sentence |
| `lyrics` | string, nullable | Planner or staged lyrics |
| `tempo_bpm` | float, nullable | ACE BPM or librosa tempo |
| `step_timings` | JSON | Map of step name to seconds |
| `created_at` | datetime, indexed | UTC; `clock.utcnow()` forces monotonic timestamps on Windows |
| `updated_at` | datetime | UTC |

`SongStatus` values:

| Status | Meaning |
| --- | --- |
| `queued` | Waiting for the worker |
| `generating_music` | ACE-Step full generation, or staged instrumental |
| `analyzing_beats` | Staged only |
| `writing_lyrics` | Staged only |
| `synthesizing_vocals` | Staged only |
| `mixing` | Staged only |
| `completed` | `final.mp3` written |
| `failed` | Terminal error |

`RUNNING_STATUSES` is every status except `queued`, `completed`, and `failed`. Recovery treats those as interrupted.

`step_timings` keys on the staged path match the five work statuses. On the ACE path the keys are `generating_music` and optionally `loading_models`. `loading_models` is a timing key, not a status.

There is no users table, no job table, and no artifact table. Queue membership is implied by `status == queued` plus the in-memory queue. After a crash, recovery rebuilds the in-memory queue from queued rows.

### On-disk layout

```
data/
  songcraft.db
  songs/
    {uuid}/
      final.mp3
      instrumental.wav          # staged only
      vocals/line_0.mp3 ...     # staged only
      final.request.json        # cold ACE only, deleted after the run
      final.result.json
```

## 5. Tests and coverage

`pytest.ini` runs `backend/tests` only. Frontend tests are Vitest (`frontend/package.json`: `vitest run`). CI (`.github/workflows/ci.yml`) installs backend requirements, runs pytest with fake generators, then `npm ci && npm test`. CI does not run `tsc`, coverage, lint, or ACE-Step.

This workspace had no `.venv` and no `frontend/node_modules`, so tests were inventoried from source rather than executed.

### Backend tests (50 functions)

| File | Count | What it covers |
| --- | --- | --- |
| `test_api.py` | 10 | Create/list/get/delete, clamp, prompt validation, 404/400, hidden exception text, audio-not-ready, startup recovery, in-process queue |
| `test_job_lifecycle.py` | 6 | Fake pipeline persistence, empty lyrics, clean failure messages, vocal-step timings, recovery, unknown generator |
| `test_acestep.py` | 5 | Duration floor/ceiling, factory builds ACE without spawning, runner skips vocal steps, cold-path request/timings, `_CallTimer` signature |
| `test_acestep_warm.py` | 7 | Lazy start and reuse, idle shutdown, noisy stdout, crash restart, timeout restart, load timing on first song only, OOM then next song |
| `test_melody.py` | 6 | Line budget, lyric parsing, melody shape, key estimate, melody vocal length |
| `test_beat_mapping.py` | 8 | Beat-to-line placement edge cases |
| `test_real_steps.py` | 8 | Device resolution, lazy weight loading, GPT-2/instruct mocks, gTTS mock, librosa silence, pydub mix |
| `conftest.py` | — | Isolated settings (`SONGCRAFT_TEST_` prefix), temp DB, ffmpeg skip helper |
| `fake_acestep_worker.py` | — | Protocol double for warm-worker tests |

ACE tests never load real weights. Warm tests launch `fake_acestep_worker.py` with the API interpreter.

### Frontend tests (4 cases)

| File | Count | What it covers |
| --- | --- | --- |
| `hooks/useSongPolling.test.tsx` | 1 | Poll every 2s until `completed`, then stop |
| `components/ProgressSteps.test.tsx` | 3 | ACE generating line, ACE load line, staged five-step list |

### Legacy and leftover tests

`legacy/tests/*.py` are empty. `test_svc.py` is a manual install probe, not a pytest suite. `pytest.ini` does not collect them.

### Coverage that exists and is solid

- HTTP happy path and the main validation/404 cases
- Fake staged pipeline end to end
- Recovery of interrupted vs queued jobs
- ACE duration clamp, runner short-circuit, warm-worker process reuse, crash, timeout, OOM, idle exit
- Beat mapping and melody helpers
- Frontend polling interval and ACE vs staged progress chrome

### Missing or thin coverage

Backend:

- Delete while a song is queued or running (`SongRemoved` exists in the runner; no test)
- Cold-path worker failure, missing result file, missing output file, missing ACE Python
- Warm-worker protocol mismatch, job-id mismatch, load failure
- `KEEP_WARM=false` through the HTTP API
- ACE path through `POST /api/songs` (runner is tested with a monkeypatch; the HTTP + ACE combination is not)
- CORS, OpenAPI, settings validation (`min`/`max` duration, device enum, idle/timeout bounds)
- SQLite path creation when the DB directory differs from `data_dir`
- List/get of ACE songs: `engine`, `tracks.instrumental=false`, duration rewrite to 10s
- Concurrent creates against the in-process queue (ordering, second song waits)
- Shutdown while a song is running (queue join timeout is 5s)
- Path canonicalization of UUID variants (uppercase, braces)
- `GET /audio` for a song that exists but requested track is missing after a partial staged failure
- Recovery when `generating_music` was the ACE status
- `clock.utcnow` monotonic behavior
- Factory selection of every staged slot, not only unknown music generator
- Real ACE-Step generation (intentionally out of CI; no optional GPU job)

Frontend:

- `parseSong` / `ApiError` / FastAPI 422 detail joining
- `PromptForm` validation, submit, error, cache prepend
- `SongCard` delete, players, failed error sentence, polling enablement
- `SongList` empty state
- `App` loading and list error
- `useSongs`
- ACE queued vs generating display
- Typecheck in CI (`npm run build` runs `tsc --noEmit`, CI does not)

Cross-cutting:

- No coverage report, no contract test between frontend types and OpenAPI
- No end-to-end browser test
- No test that `engine` is wrong after the operator changes `SONGCRAFT_MUSIC_GENERATOR`

## 6. Architectural weaknesses and improvement opportunities

These are observations about the current design. They are not a change list that was implemented.

### Product and process model

**Single-user local app with no auth.** Any client that can reach port 8000 can list, download, and delete every song. That matches a laptop demo. It is the first limit if the API is ever bound beyond localhost.

**One in-process worker.** A second song waits. The queue is memory-only; durability comes from SQLite `queued` rows plus startup recovery. Horizontal scale, multiple GPUs, and a separate worker process are out of reach without replacing `InProcessJobQueue`.

**Jobs are not resumable.** A running song that dies with the process is marked failed. ACE-Step generation is long (README: about 120–180s for a 30s song on an RTX 4060), so a reload or crash wastes the whole run. `uvicorn --reload` in the Makefile makes this easy to hit during development.

**No cancel.** Delete removes the row. The runner notices `SongRemoved` only at the next status commit. An in-flight ACE-Step call keeps using the GPU until it finishes or times out.

**Queue shutdown is impatient.** `InProcessJobQueue.shutdown` joins for 5 seconds. ACE-Step songs last minutes. Lifespan does stop the ACE worker first, which should unblock the handler, but a staged-path job or a stuck join can still leave work unfinished.

### Dual pipeline and leaky generator interface

The default product path and the staged path share one `Pipeline` object and one status enum. ACE-Step does not implement `MusicGenerator.generate`. The runner special-cases `AceStepGenerator`. Lyrics, vocals, mixer, and beat analyzer are still constructed when music is `acestep`, even though they are unused.

`SongRead.engine` is derived from **current** settings, not from how that song was generated. Switching `SONGCRAFT_MUSIC_GENERATOR` relabels historical songs. Track flags are the reliable signal: ACE songs have `final` only.

Storing `engine` (and maybe `generator_name`) on the row would make reads stable. Splitting “full-song generator” from “instrumental generator” would remove the `isinstance` branch.

The staged path remains useful for tests and for a future non-ACE instrumental model. It also keeps a large amount of lyric, melody, TTS, and mix code on the maintenance surface of a product that no longer uses it for real songs.

### ACE-Step integration

**Windows-shaped defaults.** Setup is PowerShell. The default ACE Python path uses `Scripts/python.exe`. Job Objects are Windows-only; on Linux/macOS a hard API kill can orphan the worker unless the process group is handled another way.

**`auto` means CUDA for ACE-Step.** `resolve_device` can pick MPS or CPU, but `_song_request` rewrites `auto` to `cuda`. A machine without an NVIDIA GPU fails unless the operator sets `SONGCRAFT_DEVICE` explicitly.

**Cold path has no timeout.** Warm mode kills a hung song after 300s. Cold mode can block the single worker indefinitely.

**Generation knobs are hard-coded.** Model ids, English vocals, 8 steps, int8, compile, and CPU offload live in the worker. That keeps the first version small. It also means quality, VRAM, and language cannot be tuned without a code change.

**Planner owns lyrics.** There is no request field for user lyrics (README roadmap item). Prompt adherence depends on `create_sample`.

**Duration semantics drift.** The form offers 10–30s, the API allows 5–30s, ACE-Step raises anything under 10s to 10s, then the stored duration becomes the ACE duration. A client that posts 5s can later read 10s.

**First-song latency includes weight download and compile.** The UI can show load time after the fact. It cannot show download vs compile vs generate as separate statuses.

**Protocol robustness is good but custom.** JSON lines, stdout/stderr split, job-id checks, and a fake worker are the right isolation strategy. The cost is a private RPC protocol that must stay in lockstep with `acestep_worker.py`. A small version field on each message would make upgrades safer.

### Data and API

**No migrations.** `create_all` is enough while there is one table and no production users. The first column change on an existing `data/songcraft.db` has no upgrade path.

**List is unbounded.** `GET /api/songs` returns every row. Fine for a personal library; weak if the app is left running for months.

**`status` is a free string in SQLite.** The API coerces it to `SongStatus` on read. A bad value would 500 rather than fail closed at write time.

**Audio download names are generic.** `FileResponse(..., filename=path.name)` sends `final.mp3` for every song.

**No health endpoint.** Process managers and the Vite proxy cannot distinguish “API up” from “ACE venv missing” until the first song fails.

**Create returns 202 with a queued body, then the inline test queue finishes the job before GET.** That is intentional and tested. Production uses the background thread. Clients must poll; there is no SSE or WebSocket. Polling every 2s per unfinished card is acceptable at this scale.

### Frontend

The UI is small and coherent: Query cache, poll unfinished songs, validate responses at the boundary. Gaps:

- Unfinished ACE cards always show “Generating”, including while `queued`.
- `SongCard` starts polling but renders the `song` prop from the list, relying on the poller to patch `["songs"]`. That works, and it is indirect.
- No shared query invalidation after errors other than local mutation state.
- Duration slider minimum (10) and API minimum (5) differ.
- No production hosting of `frontend/dist`.
- Tests cover polling and progress labels only.

### Operations, repo hygiene, and CI

**Two (plus leftover) dependency sets.** `backend/requirements.txt` is the live API. Root `requirements.txt` pins the Streamlit/AudioCraft world, including `torch==2.1.0+cu121`. ACE-Step lives in a third environment created by `uv sync`. New contributors can install the wrong file.

**Legacy tree is large.** Vendored AudioCraft, empty tests, DiffSinger checkpoints, and Streamlit `legacy/main.py` dominate file count. They are documented as unused, and they still affect clone size, search noise, and license notes (MusicGen weights are CC-BY-NC).

**CI is Linux + fake models.** That is the right default. It does not typecheck the frontend, does not run on Windows (the only ACE setup that is claimed tested), and does not verify the ACE worker against a real or recorded ACE-Step install.

**Naming drift.** Songly / SongCraft / `songcraft` appear in UI, OpenAPI, package, and DB filename. Harmless locally; confusing in logs and client generation.

**Makefile `PYTHON ?= python`.** On this machine `python` resolved to a conda shim, and the project venv was absent. Docs tell the operator to use `.venv\Scripts\python`. The Makefile does not.

### What is already strong

- Clear create-then-poll contract; the tab can close; state survives restart for queued and completed songs.
- Filesystem + SQLite split is easy to inspect and delete.
- Fake generators make CI and local UI work without a GPU.
- ACE-Step isolation (separate venv, subprocess, warm reuse, idle shutdown, timeout, OOM restart) is the right shape for a heavy local model.
- Failure messages shown to the user are short; internals stay in logs.
- UUID path keys and track-name allowlisting keep audio serving narrow.
- Tests around the warm worker protocol are unusually thorough for a local demo app.

### Suggested improvement order

If the goal is a sturdier local product, the highest-leverage sequence is:

1. Record `engine` on the song row; stop deriving it from live settings.
2. Add cancel, or make delete stop the ACE worker for that job.
3. Give the cold path the same song timeout as the warm path; make ACE `auto` device use `resolve_device`.
4. Add a `/api/health` (and optionally `/api/ready` that checks the ACE interpreter when music is `acestep`).
5. Expand frontend tests around the form, card, and API client; run `tsc` in CI.
6. Introduce migrations before the next schema change.
7. Decide whether the staged pipeline stays as a supported engine or becomes test-only; if test-only, stop constructing unused real models on the ACE path.
8. Replace the in-process queue only when a second worker or a second machine is an actual requirement.
9. Move leftover root requirements, empty legacy tests, and `test_svc.py` out of the live project surface.
10. Add a non-Windows ACE setup path if macOS/Linux become supported targets.

Longer-term product options that the current architecture does not yet support: user-supplied lyrics, generation parameters, multi-user libraries, resumable jobs, and serving the built UI from the API.
