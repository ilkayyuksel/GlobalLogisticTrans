import { ApiProperty } from "@nestjs/swagger";
import { Trip, TripStatus } from "@prisma/client";

import { toIsoDate } from "../../common/dates";
import { toTripRoute } from "../../trips/trip-route";
import { InvoiceRowStatus, type InvoiceRowMatch } from "../matching/invoice-row-matching.service";
import { InvoiceLineMark, InvoicePricingStatus, type InvoiceRowPricing } from "../pricing/invoice-reconciliation";
import type { RemarkChange } from "../remarks/remark-plan";
import { MONEY_DECIMAL_PLACES } from "../workbook/invoice-amounts";
import {
  InvoiceBookingCorrectionDto,
  InvoiceCombinationDto,
  InvoiceContainerCorrectionDto,
  InvoiceCostConfirmationDto,
  InvoiceDateCorrectionDto,
  InvoicePriceReliabilityDto,
  InvoicePricingDifferenceDto,
  InvoiceRemarksDto,
  toDifferenceDto,
  toPriceReliabilityDto,
} from "./invoice-row-details.dto";
import {
  InvoicePriceComparisonDto,
  fillsTransportPrices,
  toPriceComparisons,
} from "./invoice-price-comparison.dto";
import { InvoiceTripTotalDto, toTripTotalDto } from "./invoice-trip-total.dto";

/** What this system holds for the Trip an invoice line was matched to. */
export class InvoiceAuditTripDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty({ enum: TripStatus })
  status!: TripStatus;

  @ApiProperty({ type: String, nullable: true, format: "date" })
  planningDate!: string | null;

  @ApiProperty({ type: String, nullable: true })
  bookingNumber!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "As this system stores it, which may be spelled without spaces.",
  })
  containerNumber!: string | null;
}

/**
 * One line of the invoice, with what became of it.
 *
 * ── THE ROW NUMBER IS THE ROW'S OWN ─────────────────────────────────────────
 * It is the line's number in the workbook, not its position in this list. The
 * corrected document is produced by writing into those exact rows, and the
 * screen shows it so an operator can find the line in their own file.
 */
export class InvoiceAuditRowDto {
  @ApiProperty({ example: 7, description: "The row's number in the worksheet." })
  rowNumber!: number;

  @ApiProperty({ enum: InvoiceRowStatus })
  status!: InvoiceRowStatus;

  @ApiProperty({ format: "date", description: "The Planning date the line states." })
  planningDate!: string;

  @ApiProperty({ example: "ANRDUB2725107" })
  bookingNumber!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: "Quay 869 → ZEMST",
    description:
      "The route of the Trip the line is matched to as a TRANSPORT — on an EC line, the Trip its own values identify, never its confirmation's — as `toTripRoute` derives it. Null without a transport match.",
  })
  route!: string | null;

  @ApiProperty({
    example: "EUCU 4581604",
    description: "Exactly as the sheet spells it.",
  })
  containerNumber!: string;

  @ApiProperty({
    example: "EUCU4581604",
    description: "The same container, as the match compared it.",
  })
  normalizedContainerNumber!: string;

  @ApiProperty({ type: InvoiceAuditTripDto, nullable: true })
  trip!: InvoiceAuditTripDto | null;

  @ApiProperty({
    type: InvoiceAuditTripDto,
    nullable: true,
    description:
      "On an EC line: the Trip its own date, booking and container identify — apart from `trip`, the Trip its confirmation belongs to and its EK is checked against. Null elsewhere, and when its values identify no single Trip.",
  })
  transportTrip!: InvoiceAuditTripDto | null;

  @ApiProperty({
    type: [InvoiceAuditTripDto],
    description:
      "Every Trip sharing this line's three values, whatever its status. Empty for a line nothing matches; several for an ambiguous one; the unfinished Trip for a line that found one.",
  })
  candidates!: InvoiceAuditTripDto[];

  @ApiProperty({
    type: [Number],
    description:
      "Other rows of this same document stating the same three values. A weekly invoice prints one line per Cost Confirmation, so a shared key is ordinary and is never merged away.",
  })
  sharedKeyRowNumbers!: number[];

  @ApiProperty({
    enum: InvoicePricingStatus,
    description:
      "What the pricing check concluded. Only a line matched to exactly one CLOSED Trip is ever compared.",
  })
  pricingStatus!: InvoicePricingStatus;

  @ApiProperty({ type: [InvoicePricingDifferenceDto] })
  differences!: InvoicePricingDifferenceDto[];

  @ApiProperty({
    type: [InvoicePriceComparisonDto],
    description:
      "Every compared component, Excel beside Trano, in the invoice's column order — the differences and the components that agree. Empty when the line was not compared.",
  })
  comparisons!: InvoicePriceComparisonDto[];

  @ApiProperty({
    type: InvoiceTripTotalDto,
    nullable: true,
    description:
      "Only for a normal Trip's line stating no Tarief and no Fuel: the components Trano's total is added from, shown for information. Only the EK is compared with that total and written. Null otherwise.",
  })
  tripTotal!: InvoiceTripTotalDto | null;

  @ApiProperty({
    description:
      "The line states no transport price, so Trano's — from its stored price, when relied on — are filled in rather than compared.",
  })
  transportPricesFilled!: boolean;

  @ApiProperty({
    type: InvoicePriceReliabilityDto,
    nullable: true,
    description:
      "Whether the matched Trip's stored price could be relied on. Null for a line that was not compared.",
  })
  priceReliability!: InvoicePriceReliabilityDto | null;

  @ApiProperty({
    type: InvoiceContainerCorrectionDto,
    nullable: true,
    description:
      "Null for every line whose container was right. Set only on a MATCHED line found by its date and booking because its container matched no Trip.",
  })
  containerCorrection!: InvoiceContainerCorrectionDto | null;

  @ApiProperty({
    type: InvoiceBookingCorrectionDto,
    nullable: true,
    description:
      "Set only on a MATCHED line no Trip shared its booking with on that day, whose container on that day belongs to exactly one Trip.",
  })
  bookingCorrection!: InvoiceBookingCorrectionDto | null;

  @ApiProperty({
    type: InvoiceDateCorrectionDto,
    nullable: true,
    description:
      "Set only on a MATCHED line whose booking and container are exactly one Trip's, on another day than the line states.",
  })
  dateCorrection!: InvoiceDateCorrectionDto | null;

  @ApiProperty({ type: InvoiceCostConfirmationDto, nullable: true })
  costConfirmation!: InvoiceCostConfirmationDto | null;

  @ApiProperty({ type: InvoiceCombinationDto, nullable: true })
  combination!: InvoiceCombinationDto | null;

  @ApiProperty({
    enum: Object.values(InvoiceLineMark),
    isArray: true,
    description:
      "Why a line compared as usual is still marked yellow: no Tarief and no Fuel stated (PRICES_MISSING), the Excel marks a Combination the Trip is not (COMBINATION_ONLY_IN_EXCEL), or the Trip is a Combination the Excel does not mark — on different planning dates its Combination prices applied (COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES), on the same date its ordinary route's prices applied, Backload and Others kept (COMBINATION_ONLY_IN_TRANO_SINGLE_ROUTE_PRICES), or the pair not certain: compared and shown, nothing written (COMBINATION_ONLY_IN_TRANO). Empty when none.",
  })
  marks!: InvoiceLineMark[];

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "Why a Combination only in Trano is left for a person to check (COMBINATION_ONLY_IN_TRANO): no unambiguous partner, the partner not on this invoice, a planning date missing, an unreliable price, no single ordinary route. Null otherwise.",
  })
  combinationReviewReason!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "Why the line could not be resolved: a conflict, an unknown confirmation — and, for a line that found no Trip or several, which pairs of values were tried or which Trips it could be. Null for a resolved line.",
  })
  matchProblem!: string | null;

  @ApiProperty({
    type: InvoiceRemarksDto,
    nullable: true,
    description: "What this check adds to the line's Remarks, and what it could not write.",
  })
  remarks!: InvoiceRemarksDto | null;
}

export function toInvoiceAuditRowDto(
  match: InvoiceRowMatch,
  pricing: InvoiceRowPricing | undefined,
  remarks?: RemarkChange,
): InvoiceAuditRowDto {
  const comparisons = toPriceComparisons(pricing);

  return {
    rowNumber: match.row.rowNumber,
    status: match.status,
    planningDate: match.row.planningDate,
    bookingNumber: match.row.bookingNumber,
    route: toRouteLabel(transportTripOf(match)),
    containerNumber: match.row.containerNumber,
    normalizedContainerNumber: match.row.normalizedContainerNumber,
    trip: match.trip ? toInvoiceAuditTripDto(match.trip) : null,
    transportTrip: match.transportTrip ? toInvoiceAuditTripDto(match.transportTrip) : null,
    candidates: match.candidates.map(toInvoiceAuditTripDto),
    sharedKeyRowNumbers: [...match.sharedKeyRowNumbers],
    pricingStatus: pricing?.status ?? InvoicePricingStatus.NOT_COMPARED,
    differences: (pricing?.differences ?? []).map(toDifferenceDto),
    comparisons,
    tripTotal: toTripTotalDto(pricing),
    // A line stating no Tarief and no Fuel is not filled from Trano any more.
    transportPricesFilled:
      fillsTransportPrices(comparisons) && !(pricing?.marks ?? []).includes(InvoiceLineMark.PRICES_MISSING),
    priceReliability: pricing?.reliability
      ? toPriceReliabilityDto(pricing.reliability)
      : null,
    containerCorrection: match.containerCorrection
      ? { ...match.containerCorrection }
      : null,
    bookingCorrection: match.bookingCorrection ? { ...match.bookingCorrection } : null,
    dateCorrection: match.dateCorrection ? { ...match.dateCorrection } : null,
    costConfirmation: match.costConfirmation
      ? {
          ccNumber: match.costConfirmation.ccNumber,
          amount: match.costConfirmation.amount.toFixed(MONEY_DECIMAL_PLACES),
        }
      : null,
    combination: match.combination ? { ...match.combination } : null,
    marks: [...(pricing?.marks ?? [])],
    combinationReviewReason: pricing?.combinationReviewReason ?? null,
    matchProblem: match.problem,
    remarks: remarks
      ? {
          before: remarks.before,
          after: remarks.after,
          added: [...remarks.added],
          notes: [...remarks.notes],
        }
      : null,
  };
}

/** The statuses that are a transport match of the line's own Trip. */
const TRANSPORT_MATCHES: readonly InvoiceRowStatus[] = [InvoiceRowStatus.MATCHED, InvoiceRowStatus.ADDED_MISSING];

/**
 * The Trip the line is a transport of: its match, for a transport line; for an
 * EC line, the Trip its own values identify — its `trip` is its confirmation's.
 */
function transportTripOf(match: InvoiceRowMatch): Trip | null {
  if (match.row.costLine !== null) {
    return match.transportTrip ?? null;
  }

  return TRANSPORT_MATCHES.includes(match.status) ? match.trip : null;
}

/**
 * `Quay 869 → ZEMST`, or null when the Trip states no complete route. A shown
 * label only: a Trip read without its route columns has none, and never fails
 * the check.
 */
function toRouteLabel(trip: Trip | null): string | null {
  const route =
    trip === null
      ? null
      : toTripRoute({
          direction: trip.direction ?? null,
          terminal: trip.terminal ?? null,
          destinationCity: trip.destinationCity ?? null,
        });

  return route === null || route.from === "" || route.to === "" ? null : `${route.from} → ${route.to}`;
}

export function toInvoiceAuditTripDto(trip: Trip): InvoiceAuditTripDto {
  return {
    id: trip.id,
    status: trip.status,
    planningDate: trip.planningDate ? toIsoDate(trip.planningDate) : null,
    bookingNumber: trip.bookingNumber,
    containerNumber: trip.containerNumber,
  };
}
