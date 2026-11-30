import { Trip, TripStatus } from "@prisma/client";
import { normalizeContainerNumber } from "@tms/parser";

import { toIsoDate } from "../../common/dates";
import type { InvoiceSheetRow } from "../workbook/invoice-sheet";
import {
  InvoiceRowStatus,
  type BookingCorrection,
  type ContainerCorrection,
  type DateCorrection,
} from "./invoice-row-match";

/**
 * Which Trip one transport line is about — the hierarchy, strongest evidence
 * first:
 *
 *   1. date + booking + container — `decideByContainer`;
 *   2. any TWO of the three — `decideByTwoValues`: date + booking (the
 *      container was misprinted), date + container (the booking was), or
 *      booking + container (the date was), judged together.
 *
 * The correcting step answers MATCHED only for exactly one CLOSED Trip that
 * states the value it corrects to. Never a fuzzy number, never two values at
 * once: a line sharing only one value with every Trip is NOT_FOUND.
 */

/** What one line was decided to be, before it is told where it came from. */
export interface RowDecision {
  readonly status: InvoiceRowStatus;
  readonly trip: Trip | null;
  readonly candidates: readonly Trip[];
  readonly containerCorrection: ContainerCorrection | null;
  readonly bookingCorrection: BookingCorrection | null;
  readonly dateCorrection: DateCorrection | null;
}

/**
 * STEP 1 — the Trips on the line's date and booking that hold its container.
 *
 * Null when none does. A Trip of ANY status holding the exact container ends
 * the search here: one CLOSED is MATCHED, several CLOSED are AMBIGUOUS, only
 * unfinished ones are NOT_FINISHED — handing the line on could settle it
 * against a different, closed Trip on the same booking.
 *
 * ── THE PLANNING DATE OUTRANKS THE CONTAINER (owner, 30 November 2026) ──────
 * Priority: booking, then the Trip's CURRENT planning date, then the
 * container. A Trip on the line's date only through the day it was ORDERED for
 * does not end the search while another Trip under the same booking is
 * PLANNED on that date: the holders planned on it are preferred, and when none
 * of them is, the line is handed on (null) so the booking-and-date rule can
 * choose among all of them (`decideByOwnBooking`).
 */
export function decideByContainer(
  row: InvoiceSheetRow,
  onDate: readonly Trip[],
): RowDecision | null {
  const allHolding = onDate.filter(
    (trip) => normalizeContainerNumber(trip.containerNumber) === row.normalizedContainerNumber,
  );
  const plannedOnDate = onDate.some((trip) => isPlannedOn(trip, row.planningDate));
  const holdingPlanned = allHolding.filter((trip) => isPlannedOn(trip, row.planningDate));
  const holding = plannedOnDate ? holdingPlanned : allHolding;

  if (holding.length === 0) {
    return null;
  }

  const closed = holding.filter((trip) => trip.status === TripStatus.CLOSED);

  return decided(toStatus(closed.length, holding.length), closed.length === 1 ? closed[0] : null, holding);
}

/**
 * The Trips that share exactly TWO of a line's three values — the evidence for
 * a line with one value misprinted. A Trip sharing all three is an exact match
 * and is decided by `decideByContainer`; one sharing a single value is never a
 * candidate at all.
 */
export interface PartialCandidates {
  /** The line's date and booking, another container: the container is wrong. */
  readonly dateAndBooking: readonly Trip[];
  /** The line's date and container, another booking: the booking is wrong. */
  readonly dateAndContainer: readonly Trip[];
  /** The line's booking and container, on another day: the date is wrong. */
  readonly bookingAndContainer: readonly Trip[];
}

/**
 * STEP 2 — a line no Trip matches on all three values, judged on the Trips that
 * share two of them, all three ways at once.
 *
 * ── A TRIP ANOTHER LINE ALREADY IS, IS NOT A CANDIDATE ──────────────────────
 * `claimedExactly` holds the Trips other lines of the document match on all
 * three values. Such a Trip is accounted for, so it cannot explain THIS line —
 * which is how a line with a misprinted date finds its own Trip instead of the
 * one its booking shares a day with. When ONLY such Trips share two values, the
 * line is a CONFLICT: it may be that same transport invoiced twice, and a
 * person decides.
 *
 * ── ONE TRIP OR NONE ────────────────────────────────────────────────────────
 * Exactly one remaining Trip answers MATCHED (CLOSED) or NOT_FINISHED, with the
 * one value that differs corrected to the Trip's own — when the Trip has one.
 *
 * ── SEVERAL: THE BOOKING NUMBER DECIDES (owner, November 2026) ──────────────
 * Two or more remaining Trips are settled by the line's own booking number:
 * when exactly ONE of them holds it — compared exactly, as every booking in
 * this matching is — that Trip is the line's, and its container and date are
 * written over the line's where they differ (`toBookingDecidedCorrection`).
 * The container never outvotes the booking. Several Trips holding it: the one
 * PLANNED on the line's date is the line's — the date outvotes the container
 * too (owner, 30 November 2026). None, or several left: still AMBIGUOUS, and
 * nothing is chosen.
 */
export function decideByTwoValues(
  row: InvoiceSheetRow,
  partial: PartialCandidates,
  claimedExactly: ReadonlySet<string>,
): RowDecision {
  const all = uniqueTrips([
    ...partial.dateAndBooking,
    ...partial.dateAndContainer,
    ...partial.bookingAndContainer,
  ]);
  const free = all.filter((trip) => !claimedExactly.has(trip.id));

  if (free.length > 1) {
    return decideByOwnBooking(row, free);
  }

  if (free.length === 0) {
    return all.length > 0 ? decided(InvoiceRowStatus.CONFLICT, null, all) : notFound();
  }

  const only = free[0];

  if (only.status !== TripStatus.CLOSED) {
    return decided(InvoiceRowStatus.NOT_FINISHED, null, [only]);
  }

  return { ...decided(InvoiceRowStatus.MATCHED, only, [only]), ...toCorrection(row, only, partial) };
}

/**
 * Several Trips share two values: the line's Trip by booking, then current
 * planning date, then container (owner, 30 November 2026) — or none.
 */
function decideByOwnBooking(row: InvoiceSheetRow, candidates: readonly Trip[]): RowDecision {
  const trip = chooseByBookingDateContainer(row, candidates);

  if (trip === null) {
    return decided(InvoiceRowStatus.AMBIGUOUS, null, candidates);
  }


  if (trip.status !== TripStatus.CLOSED) {
    return decided(InvoiceRowStatus.NOT_FINISHED, null, [trip]);
  }

  return { ...decided(InvoiceRowStatus.MATCHED, trip, [trip]), ...toBookingDecidedCorrection(row, trip) };
}

/**
 * The one Trip the priority names, or null:
 *
 *   1. the exact booking — a container under another booking never chooses;
 *   2. the CURRENT planning date equal to the line's — one such Trip is it;
 *   3. the container — among those planned on the line's date when several
 *      are, otherwise among every Trip holding the booking;
 *   a single Trip holding the booking is it, as before. Anything left
 *   undecided is null: never a guess.
 */
function chooseByBookingDateContainer(row: InvoiceSheetRow, candidates: readonly Trip[]): Trip | null {
  const ownBooking = candidates.filter((trip) => row.bookingNumber !== "" && trip.bookingNumber === row.bookingNumber);
  const planned = ownBooking.filter((trip) => isPlannedOn(trip, row.planningDate));
  const holdsContainer = (trip: Trip) =>
    row.normalizedContainerNumber !== "" && normalizeContainerNumber(trip.containerNumber) === row.normalizedContainerNumber;
  const only = (trips: readonly Trip[]) => (trips.length === 1 ? trips[0] : null);

  if (planned.length === 1) {
    return planned[0];
  }

  if (planned.length > 1) {
    return only(planned.filter(holdsContainer));
  }

  return only(ownBooking.filter(holdsContainer)) ?? only(ownBooking);
}

/** The Trip's planning date is the line's — its planned day, not the day it was ordered for. */
function isPlannedOn(trip: Trip, invoiceDate: string): boolean {
  return trip.planningDate !== null && toIsoDate(trip.planningDate) === invoiceDate;
}

/**
 * The line's container and date, each corrected to the chosen Trip's where it
 * differs — the container it holds, and the planning date the candidates are
 * described by (`describeTrip`). The booking is the line's own and is never
 * touched; a value the Trip does not hold is left as written. Only the
 * workbook's cells change, never the Trip.
 */
function toBookingDecidedCorrection(
  row: InvoiceSheetRow,
  trip: Trip,
): Pick<RowDecision, "containerCorrection" | "bookingCorrection" | "dateCorrection"> {
  const container = trip.containerNumber?.trim() ? trip.containerNumber : null;
  const tripDate = trip.planningDate ? toIsoDate(trip.planningDate) : null;

  return {
    containerCorrection:
      container !== null && normalizeContainerNumber(container) !== row.normalizedContainerNumber
        ? { invoiceContainerNumber: row.containerNumber, tripContainerNumber: container }
        : null,
    bookingCorrection: null,
    dateCorrection:
      tripDate !== null && tripDate !== row.planningDate
        ? { invoicePlanningDate: row.planningDate, tripPlanningDate: tripDate }
        : null,
  };
}

/**
 * The one value of the line that the Trip shows to be wrong, corrected to the
 * Trip's.
 *
 * A Trip that holds NO such value — a Trip stored without a container is
 * ordinary — is still the line's Trip: two values name it, and only it. There
 * is then nothing to correct the line to, so it is matched and left as written.
 * (Until October 2026 such a line was reported as finding no Trip at all,
 * which contradicted the Trip plainly sharing its booking and date.)
 */
function toCorrection(
  row: InvoiceSheetRow,
  trip: Trip,
  partial: PartialCandidates,
): Pick<RowDecision, "containerCorrection" | "bookingCorrection" | "dateCorrection"> {
  const none = { containerCorrection: null, bookingCorrection: null, dateCorrection: null };

  if (partial.dateAndBooking.includes(trip)) {
    return trip.containerNumber?.trim()
      ? {
          ...none,
          containerCorrection: {
            invoiceContainerNumber: row.containerNumber,
            tripContainerNumber: trip.containerNumber,
          },
        }
      : none;
  }

  if (partial.dateAndContainer.includes(trip)) {
    return trip.bookingNumber?.trim()
      ? {
          ...none,
          bookingCorrection: { invoiceBookingNumber: row.bookingNumber, tripBookingNumber: trip.bookingNumber },
        }
      : none;
  }

  return trip.planningDate
    ? {
        ...none,
        dateCorrection: { invoicePlanningDate: row.planningDate, tripPlanningDate: toIsoDate(trip.planningDate) },
      }
    : none;
}

/** Each Trip once, in the order first given. */
function uniqueTrips(trips: readonly Trip[]): Trip[] {
  const seen = new Set<string>();

  return trips.filter((trip) => !seen.has(trip.id) && Boolean(seen.add(trip.id)));
}

/**
 * Whether the Trip is on the line's date: its planned day or the day it was
 * originally ordered for, exactly. Never a range.
 */
export function isOnInvoiceDate(trip: Trip, invoiceDate: string): boolean {
  return [trip.planningDate, trip.originalPlanningDate].some(
    (date) => date !== null && date !== undefined && toIsoDate(date) === invoiceDate,
  );
}

function toStatus(closedCount: number, candidateCount: number): InvoiceRowStatus {
  if (closedCount === 1) {
    return InvoiceRowStatus.MATCHED;
  }

  if (closedCount > 1) {
    return InvoiceRowStatus.AMBIGUOUS;
  }

  return candidateCount > 0 ? InvoiceRowStatus.NOT_FINISHED : InvoiceRowStatus.NOT_FOUND;
}

function decided(
  status: InvoiceRowStatus,
  trip: Trip | null,
  candidates: readonly Trip[],
): RowDecision {
  return { status, trip, candidates, containerCorrection: null, bookingCorrection: null, dateCorrection: null };
}

function notFound(): RowDecision {
  return decided(InvoiceRowStatus.NOT_FOUND, null, []);
}
