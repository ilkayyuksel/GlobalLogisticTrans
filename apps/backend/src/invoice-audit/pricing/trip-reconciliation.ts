import { Prisma } from "@prisma/client";

import {
  EffectiveComponent,
  EkSource,
  PricingAmountSource,
  ekSourceOf,
  fuelOnTarief,
} from "../../trip-pricing/effective-pricing";
import type { CurrentTripPricing } from "../../trip-pricing/effective-pricing.service";
import {
  CombinationVerdict,
  type InvoiceRowMatch,
} from "../matching/invoice-row-match";
import { carriesCombinationSurcharge } from "../../pricing-engine/combination-leg";
import {
  InvoiceLineMark,
  InvoicePricingStatus,
  reconcileCostLine,
  reconcileLine,
  withMark,
  type InvoiceRowPricing,
  type LineContext,
} from "./invoice-reconciliation";
import type { InvoiceColumn } from "../workbook/invoice-columns";
import { asComparisonOnly } from "./comparison-only";
import {
  REVIEW_REASONS,
  TranoOnlyHandling,
  type SingleRoutePrices,
  type TranoOnlyDecision,
} from "./trano-only-combination";
import type { PriceReliability } from "./price-reliability";

/**
 * Every row one Trip is charged on, compared at once.
 *
 * ── ONE TRANSPORT, CORRECTED COMPLETELY OR NOT AT ALL ───────────────────────
 * A price nobody can stand behind, or a Combination nobody can confirm, leaves
 * EVERY row of the Trip unwritten: its own line and its Cost Confirmation lines
 * alike.
 *
 * ── A COST CONFIRMATION IS CHARGED ONCE ─────────────────────────────────────
 * A Cost Confirmation line is compared with its own confirmation. What those
 * lines charge is then taken OFF the EK the Trip's own line is compared with —
 * otherwise the line would be raised to the full EK and the confirmation would
 * be on the invoice twice. When the Trip's EK is its charged waiting time,
 * no confirmation is owed separately (`resolveEk`): each is compared with zero.
 */
export interface TripRowsInput {
  /** Every row of the invoice resolved to this Trip, in document order. */
  readonly rows: readonly InvoiceRowMatch[];
  readonly pricing: CurrentTripPricing | null;
  readonly reliability: PriceReliability;
  readonly tariefColumnLetter: string;
  readonly fuelRate: Prisma.Decimal | null;
  /** The stored pricing of the Trip on another row of the invoice. */
  readonly pricingOfRow: (rowNumber: number) => CurrentTripPricing | null;
  /**
   * For a Combination only in Trano: the path its pair takes
   * (`trano-only-combination.ts`). Absent or null: REVIEW, nothing written.
   */
  readonly tranoOnly?: TranoOnlyDecision | null;
}

export function reconcileTripRows(input: TripRowsInput): InvoiceRowPricing[] {
  const mismatch = combinationMismatchOf(input.rows);

  if (mismatch === InvoiceLineMark.COMBINATION_ONLY_IN_TRANO) {
    return reconcileTranoOnly(input, input.tranoOnly ?? null);
  }

  const outcomes = reconcileTrip(input, mismatch);

  // Every row the transport is charged on is marked, its EC lines included.
  return mismatch === null ? outcomes : outcomes.map((outcome) => withMark(outcome, mismatch));
}

/** What the ordinary route leaves as the invoice states it (owner, November 2026). */
const KEPT_ON_SINGLE_ROUTE: readonly InvoiceColumn[] = ["backload", "others"];

/**
 * A Combination only in Trano, by the path its pair takes. Every row the
 * transport is charged on — its EC lines included — carries the path's mark,
 * which the final writer enforces again (`plannedWrites`).
 */
function reconcileTranoOnly(input: TripRowsInput, decision: TranoOnlyDecision | null): InvoiceRowPricing[] {
  const mismatch = InvoiceLineMark.COMBINATION_ONLY_IN_TRANO;
  const marked = (outcomes: readonly InvoiceRowPricing[], mark: InvoiceLineMark) =>
    outcomes.map((outcome) => withMark(outcome, mark));

  if (decision?.handling === TranoOnlyHandling.COMBINATION_PRICES) {
    return marked(reconcileTrip(input, mismatch), InvoiceLineMark.COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES);
  }

  if (decision?.handling === TranoOnlyHandling.SINGLE_ROUTE_PRICES) {
    const singleRoute = { ...input, pricing: withSingleRoutePrices(input.pricing, decision.prices, input.fuelRate) };

    return marked(
      reconcileTrip(singleRoute, mismatch, { shownOnlyColumns: KEPT_ON_SINGLE_ROUTE }),
      InvoiceLineMark.COMBINATION_ONLY_IN_TRANO_SINGLE_ROUTE_PRICES,
    );
  }

  // Shown, never written: every row of the Trip, its EC lines' EK included.
  return marked(reconcileTrip(input, mismatch, { comparisonOnly: true }).map(asComparisonOnly), mismatch).map(
    (outcome) => ({ ...outcome, combinationReviewReason: decision?.reason ?? REVIEW_REASONS.NO_PARTNER }),
  );
}

/**
 * The stored pricing with the Trip's ORDINARY route in place of its
 * Combination leg — the Trip's own effective price on that route:
 *
 *   Tarief, Toll, Tunnel  the route configuration's figure — or, when an
 *                         operator overrode that component on the Trip, the
 *                         override (owner, November 2026: a valid override is
 *                         the Trip's effective price and is never ignored);
 *   Fuel                  the stored percentage on that Tarief, by the one
 *                         central rule (`fuelOnTarief`) — nothing calculated here;
 *   Backload, Others, EK  the stored ones.
 *
 * Only ever a value for this comparison; nothing is stored. It is the Trano
 * side of the comparison and nothing more: the raise-only rule decides what is
 * written, so an override — above or below the route — never lowers an Excel
 * amount (owner, 30 November 2026).
 */
export function withSingleRoutePrices(
  pricing: CurrentTripPricing | null,
  prices: SingleRoutePrices,
  fuelRate: Prisma.Decimal | null,
): CurrentTripPricing | null {
  if (pricing === null) {
    return null;
  }

  const overridden = (componentCode: string) =>
    pricing.components.some(
      (component) => component.componentCode === componentCode && component.source === PricingAmountSource.OVERRIDE,
    );
  const tarief = overridden(EffectiveComponent.BASE_PRICE) ? pricing.tarief : prices.tarief;
  const tol = overridden(EffectiveComponent.TOLL) ? pricing.tol : prices.tol;
  const tunnel = overridden(EffectiveComponent.TUNNEL) ? pricing.tunnel : prices.tunnel;
  const brandstof = fuelOnTarief(pricing, tarief, fuelRate);

  return {
    ...pricing,
    tarief,
    brandstof,
    tol,
    tunnel,
    totaal: [brandstof, pricing.backload, tol, tunnel, pricing.others, pricing.ek].reduce(
      (total, amount) => total.plus(amount),
      tarief,
    ),
  };
}

/**
 * Whether the Excel and this system disagree about the transport being a
 * Combination (owner, November 2026), or null when they agree.
 *
 *   Excel: one of its own lines carries the COMBINATION marking the Excel pairs
 *          by (`excel-combination-pairs.ts`) — a pair, or a line under review;
 *   Trano: the Trip belongs to a group, which is what carries the Combination
 *          Backload (`carriesCombinationSurcharge`).
 *
 * Only Excel        → COMBINATION_ONLY_IN_EXCEL: marked, nothing else changes —
 *                     a GEEN COMBI is still written and its Backload removed.
 * Only this system  → COMBINATION_ONLY_IN_TRANO: the pair's planning dates decide
 *                     (`reconcileTranoOnly`): the Combination prices, the
 *                     ordinary route's, or — not certain — nothing written.
 *                     GEEN COMBI cannot arise: it needs the Excel's marking.
 */
export function combinationMismatchOf(rows: readonly InvoiceRowMatch[]): InvoiceLineMark | null {
  const transportRows = rows.filter((match) => match.row.costLine === null);
  const trip = transportRows.find((match) => match.trip !== null)?.trip ?? null;

  if (trip === null || transportRows.length === 0) {
    return null;
  }

  const inExcel = transportRows.some((match) => match.combination !== null);
  const inTrano = carriesCombinationSurcharge({ tripGroupId: trip.tripGroupId ?? null });

  if (inExcel === inTrano) {
    return null;
  }

  return inExcel ? InvoiceLineMark.COMBINATION_ONLY_IN_EXCEL : InvoiceLineMark.COMBINATION_ONLY_IN_TRANO;
}

function reconcileTrip(
  input: TripRowsInput,
  mismatch: InvoiceLineMark | null,
  lineOptions: Pick<LineContext, "comparisonOnly" | "shownOnlyColumns"> = {},
): InvoiceRowPricing[] {
  const { rows, pricing, reliability } = input;

  if (!reliability.reliable || pricing === null) {
    return withStatus(rows, InvoicePricingStatus.PRICE_UNRELIABLE, reliability);
  }

  if (!isCombinationConfirmed(rows, pricing, input.pricingOfRow)) {
    return withStatus(rows, InvoicePricingStatus.COMBINATION_REVIEW, reliability);
  }

  const costRows = rows.filter((match) => match.row.costLine !== null);
  const transportRows = rows.filter((match) => match.row.costLine === null);
  const owedFor = (match: InvoiceRowMatch) => owedOnCostLine(pricing, match);
  const covered = costRows.reduce((total, match) => total.plus(owedFor(match)), new Prisma.Decimal(0));

  const outcomes: InvoiceRowPricing[] = costRows.map((match) =>
    reconcileCostLine(match.row, owedFor(match)),
  );

  if (transportRows.length > 0) {
    const remainingEk = Prisma.Decimal.max(pricing.ek.minus(covered), 0);

    outcomes.push(
      ...reconcileLine(
        transportRows.map((match) => match.row),
        { ...pricing, ek: remainingEk },
        {
          tariefColumnLetter: input.tariefColumnLetter,
          fuelRate: input.fuelRate,
          backloadRemovalAllowed: transportRows.some(
            (match) => match.combination?.verdict === CombinationVerdict.GEEN_COMBI,
          ),
          ...lineOptions,
          ekIsTripTotalWhenPricesMissing: isNormalTransportLine(transportRows, mismatch),
        },
      ),
    );
  }

  return outcomes.map((outcome) => ({ ...outcome, reliability }));
}

/**
 * A Combination on neither side — both agree, and no line of the Excel marks
 * one — charged on a transport line of its own. An EK line standing in as the
 * transport's line (`ekLineAsTransport`) never states a Tarief or Fuel and
 * keeps the EK rules it has (owner, November 2026).
 */
function isNormalTransportLine(transportRows: readonly InvoiceRowMatch[], mismatch: InvoiceLineMark | null): boolean {
  return (
    mismatch === null &&
    transportRows.every((match) => match.combination === null && match.row.ekLineAsTransport !== true)
  );
}

/**
 * Whether every Combination the Excel marks on this Trip is confirmed: none
 * under review, and a recognised pair priced on ONE Combination — both halves
 * carrying the same `combinationRouteGroupId`.
 */
function isCombinationConfirmed(
  rows: readonly InvoiceRowMatch[],
  pricing: CurrentTripPricing,
  pricingOfRow: (rowNumber: number) => CurrentTripPricing | null,
): boolean {
  return rows.every((match) => {
    const combination = match.combination;

    if (combination === null || combination.verdict === CombinationVerdict.GEEN_COMBI) {
      return true;
    }

    if (combination.verdict === CombinationVerdict.REVIEW || combination.partnerRowNumber === null) {
      return false;
    }

    const own = pricing.routeMatch.combinationRouteGroupId;
    const partner = pricingOfRow(combination.partnerRowNumber)?.routeMatch.combinationRouteGroupId;

    return own !== null && own === partner;
  });
}

/**
 * What a Cost Confirmation line is owed: its own confirmation — or nothing when
 * the Trip's EK is its waiting time (one EK source, see `resolveEk`).
 */
export function owedOnCostLine(pricing: CurrentTripPricing, match: InvoiceRowMatch): Prisma.Decimal {
  return areConfirmationsSuperseded(pricing) || match.costConfirmation === null
    ? new Prisma.Decimal(0)
    : match.costConfirmation.amount;
}

/**
 * The Trip's EK is its waiting time rather than its confirmations, as the
 * stored snapshot says — the higher of the two (`ekSourceOf`, owner, November
 * 2026). The Engine stores the confirmation line at €0 when the waiting time
 * is as high or higher; a snapshot from an earlier rule may carry both in
 * full, and the same comparison decides it. No confirmation line at all: the
 * waiting time is the EK when it charges anything.
 */
function areConfirmationsSuperseded(pricing: CurrentTripPricing): boolean {
  const amountOf = (componentCode: string) =>
    pricing.components.find((component) => component.componentCode === componentCode)
      ?.effectiveAmount ?? null;
  const waitingTime = amountOf(EffectiveComponent.WAITING_TIME) ?? new Prisma.Decimal(0);
  const confirmations = amountOf(EffectiveComponent.COST_CONFIRMATION);

  if (confirmations === null) {
    return waitingTime.greaterThan(0);
  }

  return confirmations.isZero() || ekSourceOf(waitingTime, confirmations) === EkSource.WAITING_TIME;
}

function withStatus(
  rows: readonly InvoiceRowMatch[],
  status: InvoicePricingStatus,
  reliability: PriceReliability,
): InvoiceRowPricing[] {
  return rows.map((match) => ({
    rowNumber: match.row.rowNumber,
    status,
    differences: [],
    reliability,
  }));
}
