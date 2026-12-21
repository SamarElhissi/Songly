import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Song } from "../api/types";
import { PromptForm } from "./PromptForm";

function song(overrides: Partial<Song> = {}): Song {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    prompt: "warm rain",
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

function renderForm(queryClient: QueryClient) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return render(<PromptForm />, { wrapper });
}

describe("PromptForm", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps Generate disabled until the prompt is long enough", () => {
    renderForm(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    const button = screen.getByRole("button", { name: "Generate" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "hi" } });
    expect(screen.getByText("2/500 · at least 3 characters")).toBeTruthy();
    expect(button.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "rain" } });
    expect(button.disabled).toBe(false);
  });

  it("submits a trimmed prompt and prepends the queued song", async () => {
    const created = song();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/songs" && init?.method === "POST") {
        return new Response(JSON.stringify(created), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/songs") {
        return new Response(JSON.stringify([created]), {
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
    queryClient.setQueryData(["songs"], []);
    renderForm(queryClient);

    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "  warm rain  " } });
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));

    await waitFor(() => {
      expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("");
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/songs",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ prompt: "warm rain", duration_seconds: 30 }),
      }),
    );
    expect(queryClient.getQueryData(["songs"])).toEqual([created]);
  });

  it("shows a create error from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(JSON.stringify({ detail: "duration_seconds must be a finite number" }), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    renderForm(
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
    );
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "rain song" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("duration_seconds must be a finite number");
  });
});
