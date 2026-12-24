/**
 * Trips changed on their detail page, for the Ritten list to mark on return.
 *
 * The two are separate routes and no component outlives the navigation, so the
 * ids wait here: in memory, handed over once. Only the page that got the
 * backend's confirmation may add one.
 */
const changedTripIds = new Set<string>();

export function rememberChangedTrip(tripId: string): void {
  changedTripIds.add(tripId);
}

/** The Trips changed since the last call, which forgets them. */
export function takeChangedTrips(): string[] {
  const taken = [...changedTripIds];
  changedTripIds.clear();

  return taken;
}
