import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Song } from "../api/types";
import { SongCard } from "./SongCard";

function song(overrides: Partial<Song> = {}): Song {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    prompt: "rain",
    duration_seconds: 30,
    status: "completed",
    error_message: null,
    lyrics: "soft rain",
    tempo_bpm: 92.4,
    step_timings: {},
    engine: "acestep",
    tracks: { instrumental: false, final: true },
    created_at: "2026-12-21T00:00:00Z",
    updated_at: "2026-12-21T00:00:00Z",
    ...overrides,
  };
}

function renderCard(item: Song, queryClient: QueryClient) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return render(<SongCard song={item} />, { wrapper });
}

describe("SongCard", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows lyrics, tempo, and the final mix for a completed song", () => {
    renderCard(
      song(),
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    expect(screen.getByText("rain")).toBeTruthy();
    expect(screen.getByText("30s · 92 BPM")).toBeTruthy();
    expect(screen.getByText("soft rain")).toBeTruthy();
    expect(screen.getByText("Final mix")).toBeTruthy();
    expect(screen.queryByText("Instrumental")).toBeNull();
    const player = document.querySelector("audio");
    expect(player?.getAttribute("src")).toBe(
      "/api/songs/11111111-1111-1111-1111-111111111111/audio?track=final",
    );
  });

  it("shows the failure sentence for a failed song", () => {
    renderCard(
      song({
        status: "failed",
        error_message: "Song generation failed",
        lyrics: null,
        tempo_bpm: null,
        tracks: { instrumental: false, final: false },
      }),
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    expect(screen.getByRole("alert").textContent).toBe("Song generation failed");
  });

  it("shows Queued while an ACE-Step song is waiting", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(JSON.stringify(song({ status: "queued", lyrics: null, tempo_bpm: null, tracks: { instrumental: false, final: false } })), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    renderCard(
      song({
        status: "queued",
        lyrics: null,
        tempo_bpm: null,
        tracks: { instrumental: false, final: false },
      }),
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    expect(screen.getByText("Queued")).toBeTruthy();
    expect(screen.queryByText("Generating")).toBeNull();
  });

  it("shows a polling error on an unfinished song", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(JSON.stringify({ detail: "Song not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    renderCard(
      song({
        status: "generating_music",
        lyrics: null,
        tempo_bpm: null,
        tracks: { instrumental: false, final: false },
      }),
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Song not found");
  });

  it("deletes a song after confirmation and drops it from the list cache", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const remaining = song({ id: "22222222-2222-2222-2222-222222222222", prompt: "wind" });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url === "/api/songs") {
        return new Response(JSON.stringify([remaining]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(["songs"], [song(), remaining]);
    renderCard(song(), queryClient);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(queryClient.getQueryData(["songs"])).toEqual([remaining]);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/songs/11111111-1111-1111-1111-111111111111",
      { method: "DELETE" },
    );
  });
});
