import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Song } from "./api/types";

function song(overrides: Partial<Song> = {}): Song {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    prompt: "rain",
    duration_seconds: 30,
    status: "completed",
    error_message: null,
    lyrics: null,
    tempo_bpm: null,
    step_timings: {},
    engine: "acestep",
    tracks: { instrumental: false, final: true },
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

function versionPayload() {
  return { name: "Songly", version: "0.0.1" };
}

function statsPayload(song_count = 0, completed_count = 0) {
  return { song_count, completed_count };
}

function renderApp() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return render(<App />, { wrapper });
}

describe("App", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows a loading state, then the song list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/version") {
          return jsonResponse(versionPayload());
        }
        if (url === "/api/stats") {
          return jsonResponse(statsPayload(1, 1));
        }
        if (url === "/api/songs") {
          return jsonResponse([song()]);
        }
        throw new Error(`Unexpected fetch ${url}`);
      }),
    );

    renderApp();
    expect(screen.getByText("Loading songs…")).toBeTruthy();
    expect(await screen.findByText("rain")).toBeTruthy();
  });

  it("shows the application version from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/version") {
          return jsonResponse(versionPayload());
        }
        if (url === "/api/stats") {
          return jsonResponse(statsPayload());
        }
        if (url === "/api/songs") {
          return jsonResponse([]);
        }
        throw new Error(`Unexpected fetch ${url}`);
      }),
    );

    renderApp();
    expect(await screen.findByText("Version 0.0.1")).toBeTruthy();
  });

  it("shows library counts from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/version") {
          return jsonResponse(versionPayload());
        }
        if (url === "/api/stats") {
          return jsonResponse(statsPayload(2, 1));
        }
        if (url === "/api/songs") {
          return jsonResponse([]);
        }
        throw new Error(`Unexpected fetch ${url}`);
      }),
    );

    renderApp();
    expect(await screen.findByText("2 songs · 1 completed")).toBeTruthy();
  });

  it("shows a list error and retries the request", async () => {
    let songsCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/version") {
        return jsonResponse(versionPayload());
      }
      if (url === "/api/stats") {
        return jsonResponse(statsPayload());
      }
      if (url === "/api/songs") {
        songsCalls += 1;
        if (songsCalls === 1) {
          return jsonResponse({ detail: "Service unavailable" }, 503);
        }
        return jsonResponse([]);
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    expect((await screen.findByRole("alert")).textContent).toBe("Service unavailable");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(screen.getByText("No songs yet.")).toBeTruthy();
    });
    expect(songsCalls).toBe(2);
  });

  it("updates header counts after a song is created", async () => {
    const created = song({
      prompt: "warm rain",
      status: "queued",
      tracks: { instrumental: false, final: false },
    });
    let songs: Song[] = [];
    let stats = statsPayload(0, 0);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/version") {
          return jsonResponse(versionPayload());
        }
        if (url === "/api/stats") {
          return jsonResponse(stats);
        }
        if (url === "/api/songs" && init?.method === "POST") {
          songs = [created];
          stats = statsPayload(1, 0);
          return jsonResponse(created, 202);
        }
        if (url === "/api/songs") {
          return jsonResponse(songs);
        }
        if (url === `/api/songs/${created.id}`) {
          return jsonResponse(created);
        }
        throw new Error(`Unexpected fetch ${url}`);
      }),
    );

    renderApp();
    expect(await screen.findByText("0 songs · 0 completed")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "warm rain" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));

    expect(await screen.findByText("1 song · 0 completed")).toBeTruthy();
    expect(await screen.findByText("warm rain")).toBeTruthy();
  });

  it("updates header counts after a song is deleted", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let songs: Song[] = [song()];
    let stats = statsPayload(1, 1);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/version") {
          return jsonResponse(versionPayload());
        }
        if (url === "/api/stats") {
          return jsonResponse(stats);
        }
        if (url === "/api/songs") {
          return jsonResponse(songs);
        }
        if (init?.method === "DELETE") {
          songs = [];
          stats = statsPayload(0, 0);
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected fetch ${url}`);
      }),
    );

    renderApp();
    expect(await screen.findByText("1 song · 1 completed")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("0 songs · 0 completed")).toBeTruthy();
    expect(screen.getByText("No songs yet.")).toBeTruthy();
  });

  it("updates header counts when polling observes completion", async () => {
    const queued = song({
      status: "queued",
      tracks: { instrumental: false, final: false },
    });
    const completed = song();
    let pollCalls = 0;
    let stats = statsPayload(1, 0);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/version") {
          return jsonResponse(versionPayload());
        }
        if (url === "/api/stats") {
          return jsonResponse(stats);
        }
        if (url === "/api/songs") {
          return jsonResponse([pollCalls > 1 ? completed : queued]);
        }
        if (url === `/api/songs/${queued.id}`) {
          pollCalls += 1;
          if (pollCalls === 1) {
            return jsonResponse(queued);
          }
          stats = statsPayload(1, 1);
          return jsonResponse(completed);
        }
        throw new Error(`Unexpected fetch ${url}`);
      }),
    );

    renderApp();
    expect(await screen.findByText("1 song · 0 completed")).toBeTruthy();
    expect(await screen.findByText("1 song · 1 completed", {}, { timeout: 4000 })).toBeTruthy();
  });

  it("updates header counts when polling observes failure", async () => {
    const queued = song({
      status: "queued",
      tracks: { instrumental: false, final: false },
    });
    const failed = song({
      status: "failed",
      error_message: "Song generation failed",
      tracks: { instrumental: false, final: false },
    });
    let pollCalls = 0;
    let statsCalls = 0;
    const stats = statsPayload(1, 0);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/version") {
          return jsonResponse(versionPayload());
        }
        if (url === "/api/stats") {
          statsCalls += 1;
          return jsonResponse(stats);
        }
        if (url === "/api/songs") {
          return jsonResponse([pollCalls > 1 ? failed : queued]);
        }
        if (url === `/api/songs/${queued.id}`) {
          pollCalls += 1;
          if (pollCalls === 1) {
            return jsonResponse(queued);
          }
          return jsonResponse(failed);
        }
        throw new Error(`Unexpected fetch ${url}`);
      }),
    );

    renderApp();
    expect(await screen.findByText("1 song · 0 completed")).toBeTruthy();
    expect(await screen.findByRole("alert", {}, { timeout: 4000 })).toBeTruthy();
    await waitFor(() => {
      expect(statsCalls).toBeGreaterThan(1);
    });
    expect(screen.getByText("1 song · 0 completed")).toBeTruthy();
  });
});
