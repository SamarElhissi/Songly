import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SongList } from "./SongList";

describe("SongList", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows an empty state when there are no songs", () => {
    render(<SongList songs={[]} />);
    expect(screen.getByText("No songs yet.")).toBeTruthy();
  });
});
