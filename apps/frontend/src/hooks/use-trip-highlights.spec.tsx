import { act, renderHook } from "@testing-library/react";

import { rememberChangedTrip } from "@/lib/ritten/changed-trips";
import { tripRowId } from "@/lib/ritten/trip-row";
import * as tripRow from "@/lib/ritten/trip-row";
import { HIGHLIGHT_DURATION_MS, useTripHighlights } from "./use-trip-highlights";

jest.mock("@/lib/ritten/trip-row", () => {
  const actual = jest.requireActual("@/lib/ritten/trip-row");

  return { ...actual, revealTripRow: jest.fn() };
});

const reveal = tripRow.revealTripRow as jest.Mock;

interface ListState {
  loading: boolean;
  data?: unknown;
}

function start(isLoading = false) {
  const initialProps: ListState = { loading: isLoading };

  return renderHook(
    ({ loading, data = null }: ListState) => useTripHighlights({ data, isLoading: loading }),
    { initialProps },
  );
}

function drawRow(tripId: string): void {
  const row = document.createElement("div");
  row.id = tripRowId(tripId);
  document.body.append(row);
}

describe("useTripHighlights", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    reveal.mockClear();
    document.body.innerHTML = "";
  });

  afterEach(() => jest.useRealTimers());

  it("marks a Trip for four seconds, and no other", () => {
    const { result } = start();

    act(() => result.current.mark(["a"]));
    expect([...result.current.runs.keys()]).toEqual(["a"]);

    act(() => void jest.advanceTimersByTime(HIGHLIGHT_DURATION_MS - 1));
    expect(result.current.runs.has("a")).toBe(true);

    act(() => void jest.advanceTimersByTime(1));
    expect(result.current.runs.size).toBe(0);
  });

  it("starts over when the same Trip changes again while marked", () => {
    const { result } = start();

    act(() => result.current.mark(["a"]));
    act(() => void jest.advanceTimersByTime(3000));
    const first = result.current.runs.get("a");
    act(() => result.current.mark(["a"]));

    // Another run is another animation name, which is what restarts it.
    expect(result.current.runs.get("a")).not.toBe(first);

    act(() => void jest.advanceTimersByTime(3000));
    expect(result.current.runs.has("a")).toBe(true);
    act(() => void jest.advanceTimersByTime(1000));
    expect(result.current.runs.has("a")).toBe(false);
  });

  it("waits for the refetched list before marking and revealing", () => {
    const { result, rerender } = start();

    act(() => result.current.markAfterReload(["a"], "a"));
    rerender({ loading: true });
    expect(result.current.runs.size).toBe(0);
    expect(reveal).not.toHaveBeenCalled();

    rerender({ loading: false });
    expect(result.current.runs.has("a")).toBe(true);
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledWith("a");
  });

  it("notices an answer so fast that the loading flag never appeared to change", () => {
    const { result, rerender } = start();

    act(() => result.current.markAfterReload(["a"], "a"));
    rerender({ loading: false, data: { items: [] } });

    expect(result.current.runs.has("a")).toBe(true);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a refresh nobody's change caused", () => {
    const { result, rerender } = start();

    act(() => result.current.markAfterReload(["a"], "a"));
    rerender({ loading: true });
    rerender({ loading: false });
    act(() => void jest.advanceTimersByTime(HIGHLIGHT_DURATION_MS));
    reveal.mockClear();

    rerender({ loading: true });
    rerender({ loading: false });

    expect(result.current.runs.size).toBe(0);
    expect(reveal).not.toHaveBeenCalled();
  });

  it("marks every changed Trip but scrolls once, to the last", () => {
    const { result, rerender } = start();

    act(() => {
      result.current.markAfterReload(["a"], "a");
      result.current.markAfterReload(["b"], "b");
      result.current.markAfterReload(["c"]);
    });
    rerender({ loading: true });
    rerender({ loading: false });

    expect([...result.current.runs.keys()]).toEqual(["a", "b", "c"]);
    expect(reveal.mock.calls).toEqual([["b"]]);
  });

  it("keeps a mark for a Trip on another day until its row is drawn, once", () => {
    const { result, rerender } = start();
    const reload = () => {
      rerender({ loading: true });
      rerender({ loading: false });
    };

    act(() => result.current.markWhenShown("copy"));
    reload();
    expect(result.current.runs.size).toBe(0);

    drawRow("copy");
    reload();
    expect(result.current.runs.has("copy")).toBe(true);

    act(() => void jest.advanceTimersByTime(HIGHLIGHT_DURATION_MS));
    reload();
    expect(result.current.runs.size).toBe(0);
    expect(reveal).not.toHaveBeenCalled();
  });

  it("marks a Trip changed on its detail page when the list comes back", () => {
    rememberChangedTrip("a");
    drawRow("a");
    const { result, rerender } = start(true);

    rerender({ loading: false });

    expect(result.current.runs.has("a")).toBe(true);
  });
});
