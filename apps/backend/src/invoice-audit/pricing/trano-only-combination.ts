import { Prisma } from "@prisma/client";

import { pricingPartnerOf } from "../../pricing-engine/combination-leg";
import type { CurrentTripPricing } from "../../trip-pricing/effective-pricing.service";
import type { TripReadView } from "../../trips/trip-read.service";

/**
 * A Combination this system knows and the customer's invoice does not mark —
 * and what the check may do about it (owner, November 2026).
 *
 * ── THE PLANNING DATES DECIDE ───────────────────────────────────────────────
 * The two Trips of the pair are found exactly as pricing finds them
 * (`pricingPartnerOf`), and their `planningDate`s compared as the calendar
 * dates the Engine itself reads (`YYYY-MM-DD`, `TripReadView`):
 *
 *   different days → COMBINATION_PRICES: the Trip's stored Combination
 *                    snapshot is applied to its lines, compared and raised as
 *                    on any line, Backload and Others included;
 *   the same day   → SINGLE_ROUTE_PRICES: the Trip's ORDINARY route — its
 *                    Tarief, Toll and Tunnel, an operator's override on any
 *                    of them included — not the Combination's; Fuel by the
 *                    usual rule on that Tarief; Backload and Others left as
 *                    the invoice states them;
 *   anything not certain → REVIEW: nothing written, shown for comparison only.
 *
 * Each Trip on the invoice is decided for itself; its partner may be on
 * another week's invoice and is only read (`settlePair`).
 *
 * Only ever READ: no Trip, snapshot, group or route is changed by any of it.
 * Everything applied lands in the corrected workbook and nowhere else.
 */
export const TranoOnlyHandling = {
  COMBINATION_PRICES: "COMBINATION_PRICES",
  SINGLE_ROUTE_PRICES: "SINGLE_ROUTE_PRICES",
  REVIEW: "REVIEW",
} as const;

export type TranoOnlyHandling = (typeof TranoOnlyHandling)[keyof typeof TranoOnlyHandling];

/** A Trip's ordinary route, as the route configuration states it. */
export interface SingleRoutePrices {
  readonly routePricingId: string;
  readonly tarief: Prisma.Decimal;
  readonly tol: Prisma.Decimal;
  readonly tunnel: Prisma.Decimal;
}

export type TranoOnlyDecision =
  | { readonly handling: typeof TranoOnlyHandling.COMBINATION_PRICES; readonly partnerTripId: string }
  | {
      readonly handling: typeof TranoOnlyHandling.SINGLE_ROUTE_PRICES;
      readonly partnerTripId: string;
      readonly prices: SingleRoutePrices;
    }
  | { readonly handling: typeof TranoOnlyHandling.REVIEW; readonly reason: string };

/** The pair settled before any price is read: which path, or why none. */
export type PairVerdict =
  | { readonly kind: "DIFFERENT_DAYS"; readonly partnerTripId: string }
  | { readonly kind: "SAME_DAY"; readonly partnerTripId: string }
  | { readonly kind: "REVIEW"; readonly reason: string };

export const REVIEW_REASONS = {
  NO_PARTNER: "Trano vindt geen eenduidige combipartner voor deze rit.",
  PARTNER_IS_EXCEL_COMBINATION: "De combipartner staat op deze factuur als combi.",
  AMBIGUOUS_PAIR: "De combipairing is niet eenduidig.",
  PLANNING_DATE_MISSING: "Een planningDate van de combi ontbreekt.",
  PRICE_UNRELIABLE: "De opgeslagen prijs van deze rit is niet betrouwbaar.",
  NOT_ONE_COMBINATION: "De twee ritten zijn niet op dezelfde combinatie geprijsd.",
  NO_SINGLE_ROUTE: "Voor deze rit bestaat geen eenduidige gewone route.",
} as const;

/** What the pair rule reads about the invoice besides the group itself. */
export interface PairFacts {
  /** The Trip's own stored price could be relied on (`price-reliability.ts`). */
  readonly ownPriceReliable: boolean;
  /** Whether a Trip is charged on a line of THIS invoice marked as a Combination. */
  readonly isExcelCombination: (tripId: string) => boolean;
}

/**
 * Settles the pair of `trip`, or says why it cannot be relied on.
 *
 * ── THE PARTNER IS READ FROM TRANO, NOT LOOKED FOR ON THE INVOICE ───────────
 * A Combination may span two invoice weeks — Friday and Monday (owner,
 * November 2026). The partner is the one pricing itself uses
 * (`pricingPartnerOf`), found in the group with its planning date; it need not
 * be charged on this invoice, and its absence is never a reason to stop. Only
 * this Trip's own lines are ever written: the partner's are not on the
 * document, and its Trip is only read.
 *
 * What does stop it: no unambiguous partner, a pair that differs seen from the
 * other side, a planning date missing, this Trip's own price unreliable, or the
 * partner charged on THIS invoice as an Excel Combination after all.
 */
export function settlePair(
  trip: TripReadView,
  members: readonly TripReadView[],
  facts: PairFacts,
): PairVerdict {
  const pairing = pricingPartnerOf(trip, members);

  if (pairing.kind === "UNPAIRED") {
    return review(REVIEW_REASONS.NO_PARTNER);
  }

  const partner = pairing.partner;
  const back = pricingPartnerOf(partner, members);

  if (back.kind !== "PAIRED" || back.partner.id !== trip.id) {
    return review(REVIEW_REASONS.AMBIGUOUS_PAIR);
  }

  if (facts.isExcelCombination(partner.id)) {
    return review(REVIEW_REASONS.PARTNER_IS_EXCEL_COMBINATION);
  }

  if (trip.planningDate === null || partner.planningDate === null) {
    return review(REVIEW_REASONS.PLANNING_DATE_MISSING);
  }

  if (!facts.ownPriceReliable) {
    return review(REVIEW_REASONS.PRICE_UNRELIABLE);
  }

  return trip.planningDate === partner.planningDate
    ? { kind: "SAME_DAY", partnerTripId: partner.id }
    : { kind: "DIFFERENT_DAYS", partnerTripId: partner.id };
}

/**
 * Different days: this Trip's stored Combination prices are applied — when
 * its snapshot was priced on a configured Combination, and a partner that has
 * a price of its own names the SAME one. A partner with no price yet — still
 * OPEN when the earlier week is checked — contradicts nothing: this Trip's
 * snapshot was priced on the pair as it stands.
 */
export function combinationDecision(
  own: CurrentTripPricing | null,
  partner: CurrentTripPricing | null,
  partnerTripId: string,
): TranoOnlyDecision {
  const ownGroup = own?.routeMatch.combinationRouteGroupId ?? null;
  const partnerContradicts = partner !== null && partner.routeMatch.combinationRouteGroupId !== ownGroup;

  if (ownGroup === null || partnerContradicts) {
    return reviewDecision(REVIEW_REASONS.NOT_ONE_COMBINATION);
  }

  return { handling: TranoOnlyHandling.COMBINATION_PRICES, partnerTripId };
}

export function reviewDecision(reason: string): TranoOnlyDecision {
  return { handling: TranoOnlyHandling.REVIEW, reason };
}

function review(reason: string): PairVerdict {
  return { kind: "REVIEW", reason };
}
