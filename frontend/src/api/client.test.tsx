import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  createSong,
  deleteSong,
  getStats,
  getVersion,
  listSongs,
  parseSong,
  parseStats,
  parseVersion,
} from "./client";
import type { Song } from "./types";

function songPayload(overrides: Partial<Song> = {}): Song {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    prompt: "rain",
    duration_seconds: 30,
    status: "queued",
    error_message: null,
    lyrics: null,
    tempo_bpm: null,
    step_timings: {},
    engine: "acestep",
    tracks: { instrumental: false, final: false },
    created_at: "2026-12-21T00:00:00Z",
    updated_at: "2026-12-21T00:00:00Z",
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("parseVersion", () => {
  it("accepts a name and version payload", () => {
    expect(parseVersion({ name: "Songly", version: "0.0.1" })).toEqual({
      name: "Songly",
      version: "0.0.1",
    });
  });

  it("rejects a missing version", () => {
    expect(() => parseVersion({ name: "Songly" })).toThrow("Invalid version");
  });

  it("rejects an empty name", () => {
    expect(() => parseVersion({ name: "", version: "0.0.1" })).toThrow("Invalid name");
  });

  it("rejects a non-object payload", () => {
    expect(() => parseVersion("0.0.1")).toThrow("Invalid version");
  });
});

describe("parseStats", () => {
  it("accepts song and completed counts", () => {
    expect(parseStats({ song_count: 2, completed_count: 1 })).toEqual({
      song_count: 2,
      completed_count: 1,
    });
  });

  it("accepts an empty library", () => {
    expect(parseStats({ song_count: 0, completed_count: 0 })).toEqual({
      song_count: 0,
      completed_count: 0,
    });
  });

  it("rejects a non-object payload", () => {
    expect(() => parseStats("2")).toThrow("Invalid stats");
  });

  it("rejects a missing song_count", () => {
    expect(() => parseStats({ completed_count: 1 })).toThrow("Invalid song_count");
  });

  it("rejects a missing completed_count", () => {
    expect(() => parseStats({ song_count: 2 })).toThrow("Invalid completed_count");
  });

  it("rejects a non-integer song_count", () => {
    expect(() => parseStats({ song_count: 1.5, completed_count: 1 })).toThrow(
      "Invalid song_count",
    );
  });

  it("rejects a non-integer completed_count", () => {
    expect(() => parseStats({ song_count: 2, completed_count: "1" })).toThrow(
      "Invalid completed_count",
    );
  });

  it("rejects a negative song_count", () => {
    expect(() => parseStats({ song_count: -1, completed_count: 0 })).toThrow(
      "Invalid song_count",
    );
  });

  it("rejects a negative completed_count", () => {
    expect(() => parseStats({ song_count: 2, completed_count: -1 })).toThrow(
      "Invalid completed_count",
    );
  });
});

describe("parseSong", () => {
  it("accepts a complete ACE-Step payload", () => {
    expect(parseSong(songPayload())).toEqual(songPayload());
  });

  it("rejects an unknown engine instead of treating it as staged", () => {
    expect(() => parseSong({ ...songPayload(), engine: "musicgen" })).toThrow("Invalid engine");
  });

  it("rejects a missing engine", () => {
    const payload = { ...songPayload() } as Record<string, unknown>;
    delete payload.engine;
    expect(() => parseSong(payload)).toThrow("Invalid engine");
  });

  it("rejects a non-finite duration", () => {
    expect(() => parseSong({ ...songPayload(), duration_seconds: Number.NaN })).toThrow(
      "Invalid duration",
    );
  });
});

describe("API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("joins FastAPI validation messages from a 422 response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            detail: [
              { msg: "String should have at least 3 characters" },
              { msg: "duration_seconds must be a finite number" },
            ],
          },
          422,
        ),
      ),
    );

    await expect(createSong({ prompt: "x", duration_seconds: 30 })).rejects.toEqual(
      expect.objectContaining({
        name: "ApiError",
        status: 422,
        message: "String should have at least 3 characters duration_seconds must be a finite number",
      }),
    );
  });

  it("uses a string error detail from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ detail: "Song not found" }, 404)),
    );

    await expect(listSongs()).rejects.toBeInstanceOf(ApiError);
    await expect(listSongs()).rejects.toMatchObject({
      status: 404,
      message: "Song not found",
    });
  });

  it("treats a 204 delete as success", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteSong("11111111-1111-1111-1111-111111111111")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/songs/11111111-1111-1111-1111-111111111111",
      { method: "DELETE" },
    );
  });

  it("rejects a list payload that is not an array", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ songs: [] })));
    await expect(listSongs()).rejects.toThrow("Expected a list of songs");
  });

  it("loads the application version from /api/version", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ name: "Songly", version: "0.0.1" }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getVersion()).resolves.toEqual({ name: "Songly", version: "0.0.1" });
    expect(fetchMock).toHaveBeenCalledWith("/api/version", undefined);
  });

  it("rejects a version payload with an empty version string", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ name: "Songly", version: "" })));
    await expect(getVersion()).rejects.toThrow("Invalid version");
  });

  it("loads library stats from /api/stats", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ song_count: 2, completed_count: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getStats()).resolves.toEqual({ song_count: 2, completed_count: 1 });
    expect(fetchMock).toHaveBeenCalledWith("/api/stats", undefined);
  });

  it("rejects a stats payload with a negative count", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ song_count: -1, completed_count: 0 })));
    await expect(getStats()).rejects.toThrow("Invalid song_count");
  });
});
