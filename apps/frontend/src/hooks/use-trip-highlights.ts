"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { AsyncState } from "@/hooks/use-async";
import { takeChangedTrips } from "@/lib/ritten/changed-trips";
import { isTripRowShown, revealTripRow } from "@/lib/ritten/trip-row";

/** How long a changed row stays marked. `globals.css` fades over the same time. */
export const HIGHLIGHT_DURATION_MS = 4000;

/**
 * Per marked Trip, how often it was marked without a pause. The number is what
 * restarts the animation when a Trip changes again while still fading.
 */
export type TripHighlightRuns = ReadonlyMap<string, number>;

export interface TripHighlights {
  readonly runs: TripHighlightRuns;
  /** For a change already on screen: the row was patched from the answer. */
  readonly mark: (tripIds: readonly string[]) => void;
  /**
   * For a change the list is being refetched for: marks once the new rows are
   * drawn, and brings `revealTripId` into view at its new position.
   */
  readonly markAfterReload: (tripIds: readonly string[], revealTripId?: string) => void;
  /** For a Trip that may not be in the list now: marks when it first is. */
  readonly markWhenShown: (tripId: string) => void;
}

/**
 * The orange wash over a row that was just changed.
 *
 * ── ONLY A CONFIRMED CHANGE STARTS IT ───────────────────────────────────────
 * Nothing is derived from the data: comparing two versions of the list would
 * also light up on a refresh. A row is marked because the page, holding the
 * backend's confirmation, said so — by Trip id, so sorting and filtering cannot
 * move the mark to another Trip.
 *
 * ── WHY IT WAITS FOR THE REFETCH ────────────────────────────────────────────
 * Assigning a truck moves the row to that truck's group, as a new element.
 * Marked or scrolled to before that, the operator would be led to the place the
 * row is about to leave. New data with no load pending is that moment: this
 * effect runs after the render that drew the result. The data counts beside the
 * loading flag because a fast answer can land in the same render that started
 * loading, and the flag then never appears to change.
 */
export function useTripHighlights({
  data,
  isLoading,
}: Pick<AsyncState<unknown>, "data" | "isLoading">): TripHighlights {
  const [runs, setRuns] = useState<TripHighlightRuns>(new Map());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const afterReload = useRef(new Set<string>());
  /** One at most: the last one asked for, so rows never scroll in turn. */
  const revealAfterReload = useRef<string | null>(null);
  const whenShown = useRef(new Set<string>());

  const mark = useCallback((tripIds: readonly string[]): void => {
    if (tripIds.length === 0) {
      return;
    }

    setRuns((current) => {
      const next = new Map(current);
      tripIds.forEach((id) => next.set(id, (current.get(id) ?? 0) + 1));

      return next;
    });

    for (const id of tripIds) {
      clearTimeout(timers.current.get(id));
      timers.current.set(
        id,
        setTimeout(() => {
          timers.current.delete(id);
          setRuns((current) => {
            const next = new Map(current);
            next.delete(id);

            return next;
          });
        }, HIGHLIGHT_DURATION_MS),
      );
    }
  }, []);

  const markAfterReload = useCallback(
    (tripIds: readonly string[], revealTripId?: string): void => {
      tripIds.forEach((id) => afterReload.current.add(id));
      revealAfterReload.current = revealTripId ?? revealAfterReload.current;
    },
    [],
  );

  const markWhenShown = useCallback((tripId: string): void => {
    whenShown.current.add(tripId);
  }, []);

  useEffect(() => {
    takeChangedTrips().forEach((id) => whenShown.current.add(id));

    const running = timers.current;

    return () => {
      running.forEach((timer) => clearTimeout(timer));
      running.clear();
    };
  }, []);

  useEffect(() => {
    if (isLoading) {
      return;
    }

    const nowShown = [...whenShown.current].filter(isTripRowShown);
    nowShown.forEach((id) => whenShown.current.delete(id));
    mark([...new Set([...afterReload.current, ...nowShown])]);
    afterReload.current.clear();

    if (revealAfterReload.current !== null) {
      revealTripRow(revealAfterReload.current);
      revealAfterReload.current = null;
    }
  }, [data, isLoading, mark]);

  return { runs, mark, markAfterReload, markWhenShown };
}
