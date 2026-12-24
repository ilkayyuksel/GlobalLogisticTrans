"use client";

import { useCallback, useRef, useState } from "react";

import type { Trip } from "@/lib/api/types";

export interface CustomPropertiesEditor {
  /** The Trip whose Custom Properties are being edited, or null when closed. */
  readonly trip: Trip | null;
  readonly open: (trip: Trip) => void;
  readonly close: () => void;
  /** Reports one change the backend confirmed. */
  readonly recordChange: (tripId: string) => void;
}

/**
 * Which Trip's Custom Properties are open, and when that editing is DONE.
 *
 * Every change is saved on its own while the dialog stays open, in front of the
 * very row it changes. So `onEdited` waits for the dialog to close, and is
 * called once however many changes were made — and not at all when none was.
 *
 * A dialog can be closed while a save is still on its way. That change is
 * confirmed with nothing left in front of the row, so it is reported at once.
 */
export function useCustomPropertiesEditor(
  onEdited: (tripId: string) => void,
): CustomPropertiesEditor {
  const [trip, setTrip] = useState<Trip | null>(null);
  // Refs: a save confirmed after closing still holds the callbacks of the
  // render it started in, and must see what is open NOW.
  const openTripId = useRef<string | null>(null);
  const hasChanged = useRef(false);

  const open = useCallback((opened: Trip): void => {
    openTripId.current = opened.id;
    hasChanged.current = false;
    setTrip(opened);
  }, []);

  const close = useCallback((): void => {
    const editedTripId = hasChanged.current ? openTripId.current : null;

    openTripId.current = null;
    hasChanged.current = false;
    setTrip(null);

    if (editedTripId !== null) {
      onEdited(editedTripId);
    }
  }, [onEdited]);

  const recordChange = useCallback(
    (tripId: string): void => {
      if (openTripId.current === tripId) {
        hasChanged.current = true;
      } else {
        onEdited(tripId);
      }
    },
    [onEdited],
  );

  return { trip, open, close, recordChange };
}
