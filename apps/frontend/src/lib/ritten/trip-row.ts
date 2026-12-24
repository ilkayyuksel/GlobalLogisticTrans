/**
 * Finding one Trip's row on the page, and bringing it into view.
 *
 * By Trip id, never by position: the row that has to be found is the one whose
 * position just changed.
 */

/** The DOM id of a Trip's row in the Ritten table. */
export function tripRowId(tripId: string): string {
  return `trip-row-${tripId}`;
}

export function isTripRowShown(tripId: string): boolean {
  return document.getElementById(tripRowId(tripId)) !== null;
}

/** Room left around a revealed row — enough to keep its truck's heading in view. */
const BREATHING_SPACE_PX = 40;

/**
 * Scrolls until the whole row is visible, and not at all when it already is.
 *
 * ── WHY THE WINDOW, AND WHY NOT scrollIntoView ──────────────────────────────
 * The Ritten list has no scroll box of its own: the page scrolls it (see
 * `RittenScrollRegion`). `scrollIntoView` would also scroll SIDEWAYS once the
 * price columns make the row wider than the screen, and knows nothing of the
 * day heading and column headers that stick to the top. So the distance is
 * measured here, down or up only.
 */
export function revealTripRow(tripId: string): void {
  const row = document.getElementById(tripRowId(tripId));

  if (!row) {
    return;
  }

  const { top, bottom } = row.getBoundingClientRect();
  const visibleTop = stickyHeaderHeight(row);
  // Not `innerHeight`: that includes the horizontal scrollbar.
  const visibleBottom = document.documentElement.clientHeight;

  if (top >= visibleTop && bottom <= visibleBottom) {
    return;
  }

  const distance =
    top < visibleTop
      ? top - visibleTop - BREATHING_SPACE_PX
      : bottom - visibleBottom + BREATHING_SPACE_PX;

  window.scrollBy({ top: distance, behavior: prefersReducedMotion() ? "instant" : "smooth" });
}

/** The day heading and, under it, the column headers: both stay on screen. */
function stickyHeaderHeight(row: HTMLElement): number {
  const dayHeading = row.closest("section")?.querySelector("header");
  const columnHeaders = row.closest("table")?.querySelector("thead");

  return [dayHeading, columnHeaders].reduce(
    (height, element) => height + (element?.getBoundingClientRect().height ?? 0),
    0,
  );
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
