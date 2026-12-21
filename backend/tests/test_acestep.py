import inspect
import json
import subprocess
from pathlib import Path

from songcraft.db import Database
from songcraft.models import Song, SongStatus
from songcraft.paths import final_path, instrumental_path
from songcraft.pipeline.ace_song import AceStepGenerator, acestep_duration
from songcraft.pipeline.acestep_worker import _CallTimer, _resolve_device
from songcraft.pipeline.factory import build_pipeline
from songcraft.pipeline.runner import run_song


def test_duration_is_at_least_ten_seconds() -> None:
    assert acestep_duration(8) == 10
    assert acestep_duration(30) == 30
    assert acestep_duration(900) == 600


def test_acestep_builds_without_starting_a_process(settings_factory) -> None:
    pipeline = build_pipeline(settings_factory(music_generator="acestep"))
    assert isinstance(pipeline.music, AceStepGenerator)


def test_acestep_saves_the_mix_and_skips_the_vocal_steps(settings_factory, monkeypatch) -> None:
    settings = settings_factory(music_generator="acestep")
    database = Database(settings)
    database.create_all(settings)
    song_id = "ace-song"
    pipeline = build_pipeline(settings)

    def generate_song(
        self,
        prompt: str,
        duration_seconds: float,
        output_path: Path,
        *,
        job_id: str | None = None,
        on_loaded: object = None,
    ) -> dict:
        assert prompt == "rain"
        assert duration_seconds == 8
        assert job_id == song_id
        output_path.write_bytes(b"ID3-ace")
        return {"lyrics": "Rain on the glass", "bpm": 96, "duration": 10.0}

    monkeypatch.setattr(AceStepGenerator, "generate_song", generate_song)
    with database.session() as session:
        session.add(
            Song(
                id=song_id,
                prompt="rain",
                duration_seconds=8,
                status=SongStatus.queued.value,
            )
        )
        session.commit()
        run_song(song_id, session, pipeline, settings)
        song = session.get(Song, song_id)

    assert song is not None
    assert song.status == SongStatus.completed.value
    assert song.lyrics == "Rain on the glass"
    assert song.tempo_bpm == 96
    assert song.duration_seconds == 10
    assert song.step_timings == {"generating_music": song.step_timings["generating_music"]}
    assert final_path(settings, song_id).read_bytes() == b"ID3-ace"
    assert not instrumental_path(settings, song_id).exists()


def test_generate_song_keeps_worker_timings(settings_factory, monkeypatch, tmp_path: Path) -> None:
    python = tmp_path / "python.exe"
    python.write_bytes(b"")
    settings = settings_factory(
        music_generator="acestep",
        acestep_python=str(python),
        acestep_root=tmp_path / "ace",
        acestep_keep_warm=False,
    )
    output = tmp_path / "final.mp3"
    seen: dict[str, object] = {}

    def fake_run(cmd: list[str], check: bool = False) -> subprocess.CompletedProcess[bytes]:
        request = json.loads(Path(cmd[2]).read_text(encoding="utf-8"))
        seen["request"] = request
        Path(cmd[3]).write_text(
            json.dumps(
                {
                    "ok": True,
                    "lyrics": "line",
                    "bpm": 100,
                    "timings": {"process_start": 1.25, "total": 3.5},
                    "timing_details": {"loading_dit": 9.0},
                }
            ),
            encoding="utf-8",
        )
        output.write_bytes(b"ID3")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr("songcraft.pipeline.ace_song.subprocess.run", fake_run)
    payload = AceStepGenerator(settings).generate_song("a gentle song", 30, output, job_id="job-9")

    request = seen["request"]
    assert isinstance(request, dict)
    assert request["job_id"] == "job-9"
    assert request["model"] == "acestep-v15-turbo"
    assert request["lm_model"] == "acestep-5Hz-lm-0.6B"
    assert request["device"] == "cpu"
    timings = payload["timings"]
    assert isinstance(timings, dict)
    assert timings["process_start"] == 1.25
    assert timings["subprocess_wall"] >= 0
    assert payload["timing_details"] == {"loading_dit": 9.0}
    assert not output.with_suffix(".request.json").exists()
    assert not output.with_suffix(".result.json").exists()


class _Probe:
    def __init__(self, cuda: bool, mps: bool) -> None:
        self.cuda = type("Cuda", (), {"is_available": staticmethod(lambda: cuda)})()
        self.backends = type("Backends", (), {})()
        self.backends.mps = type("Mps", (), {"is_available": staticmethod(lambda: mps)})()


def _cold_request(settings_factory, monkeypatch, tmp_path: Path, **overrides: object) -> dict[str, object]:
    python = tmp_path / "python.exe"
    python.write_bytes(b"")
    values: dict[str, object] = {
        "music_generator": "acestep",
        "acestep_python": str(python),
        "acestep_root": tmp_path / "ace",
        "acestep_keep_warm": False,
    }
    values.update(overrides)
    settings = settings_factory(**values)
    output = tmp_path / "final.mp3"
    seen: dict[str, object] = {}

    def fake_run(cmd: list[str], check: bool = False) -> subprocess.CompletedProcess[bytes]:
        request = json.loads(Path(cmd[2]).read_text(encoding="utf-8"))
        seen["request"] = request
        Path(cmd[3]).write_text(json.dumps({"ok": True, "lyrics": "line", "bpm": 100}), encoding="utf-8")
        output.write_bytes(b"ID3")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr("songcraft.pipeline.ace_song.subprocess.run", fake_run)
    AceStepGenerator(settings).generate_song("a gentle song", 30, output, job_id="job-device")
    request = seen["request"]
    assert isinstance(request, dict)
    return request


def test_auto_device_is_sent_to_the_worker_unresolved(settings_factory, monkeypatch, tmp_path: Path) -> None:
    def boom():
        raise AssertionError("API process should not import torch to choose the ACE device")

    monkeypatch.setattr("songcraft.device._torch", boom)
    monkeypatch.setattr("songcraft.pipeline.acestep_worker._torch", boom)
    request = _cold_request(settings_factory, monkeypatch, tmp_path, device="auto")
    assert request["device"] == "auto"


def test_explicit_ace_device_is_passed_through(settings_factory, monkeypatch, tmp_path: Path) -> None:
    request = _cold_request(settings_factory, monkeypatch, tmp_path, device="mps")
    assert request["device"] == "mps"


def test_worker_auto_device_order(monkeypatch) -> None:
    monkeypatch.setattr("songcraft.pipeline.acestep_worker._torch", lambda: _Probe(cuda=True, mps=True))
    assert _resolve_device("auto") == "cuda"
    monkeypatch.setattr("songcraft.pipeline.acestep_worker._torch", lambda: _Probe(cuda=False, mps=True))
    assert _resolve_device("auto") == "mps"
    monkeypatch.setattr("songcraft.pipeline.acestep_worker._torch", lambda: _Probe(cuda=False, mps=False))
    assert _resolve_device("auto") == "cpu"


def test_worker_explicit_device_does_not_import_torch(monkeypatch) -> None:
    def boom():
        raise AssertionError("torch should stay unloaded")

    monkeypatch.setattr("songcraft.pipeline.acestep_worker._torch", boom)
    assert _resolve_device("cpu") == "cpu"
    assert _resolve_device("cuda") == "cuda"
    assert _resolve_device("mps") == "mps"


def test_call_timer_keeps_the_wrapped_signature() -> None:
    class Handler:
        def generate_music(self, captions: str, lyrics: str = "") -> str:
            return captions + lyrics

    handler = Handler()
    timer = _CallTimer()
    restore = timer.install(handler, "generate_music")
    try:
        assert list(inspect.signature(handler.generate_music).parameters) == ["captions", "lyrics"]
        assert handler.generate_music("a", lyrics="b") == "ab"
        assert timer.seconds >= 0
    finally:
        restore()
    assert handler.generate_music("a") == "a"

    class Saver:
        def save_audio(self, path: str) -> str:
            return path

    save_timer = _CallTimer()
    restore_save = save_timer.install(Saver, "save_audio")
    try:
        assert Saver().save_audio("out.mp3") == "out.mp3"
        assert save_timer.seconds >= 0
    finally:
        restore_save()
