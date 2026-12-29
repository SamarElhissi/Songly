import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Song } from "./api/types";

function song(): Song {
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
});
