import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { CostConfirmationDto } from "../../cost-confirmations/dto/cost-confirmation-response.dto";
import { EffectivePricingDto } from "../../trip-pricing/dto/effective-pricing.dto";
import { EffectiveComponent, EkSource, ekSourceOf } from "../../trip-pricing/effective-pricing";
import { toTripRoute } from "../trip-route";
import { Prisma, Trip, TripDirection, TripStatus } from "@prisma/client";

import { toIsoDate } from "../../common/dates";
import { PaginationMetaDto } from "../../common/dto/pagination-meta.dto";
import { toClockTime } from "../../common/time-of-day";
import { DISTANCE_DECIMAL_PLACES } from "./create-trip.dto";

/**
 * Public shape of a Trip.
 *
 * Temporal columns are rendered in the form they were stored in rather than as
 * full timestamps: DATE columns as "YYYY-MM-DD" and TIME columns as "HH:MM:SS".
 * Serialising them as Date would attach a timezone the column never had, and a
 * client east or west of UTC would then read back a different day or hour.
 *
 * `distanceKm` is serialised as a fixed-precision string, not a JSON number.
 * The column is NUMERIC(8,2); rendering it as a float would reintroduce the
 * binary rounding the decimal type exists to avoid. It is recorded for
 * information only: no price is ever derived from it (route-based pricing
 * only, owner, November 2026).
 *
 * `parserMetadata` is deliberately not exposed. It is diagnostics-only, no
 * business decision may read from it, and this phase has no parser to fill it.
 */
/**
 * Just enough of a Vehicle to put it on a screen.
 *
 * A summary rather than the whole Vehicle: a planning view needs to identify
 * the truck and colour its row, and embedding brand, model, year and notes in
 * every Trip of every page would multiply the payload for data nobody reads
 * there. The full record stays one request away at /vehicles/{id}.
 */
export class TripVehicleSummaryDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty({ example: "1-ABC-123" })
  licensePlate!: string;

  /** The Vehicle's own colour, so a board can keep one truck visually stable. */
  @ApiProperty({ example: "#2563EB" })
  displayColor!: string;

  @ApiProperty({
    description:
      "False when the Vehicle has since been deactivated. The Trip keeps it.",
  })
  isActive!: boolean;
}

/** How a Trip's driver was arrived at. */
export enum EffectiveDriverSource {
  /** trip.driver_id — an explicit override for this Trip alone. */
  Override = "OVERRIDE",
  /** The VehicleAssignment covering the Trip's planning date. */
  VehicleAssignment = "VEHICLE_ASSIGNMENT",
}

/**
 * The driver actually responsible for a Trip.
 *
 * Resolved by the Backend, because the rule is a business rule: a Trip's
 * `driverId` is only an OVERRIDE, and when it is absent the driver comes from
 * the VehicleAssignment in effect on the Trip's planning date. A client that
 * worked this out for itself would be running that rule in a second place, and
 * would get it wrong the moment assignments have gaps or boundaries.
 *
 * `source` is included because the distinction is operationally meaningful: an
 * override was chosen deliberately for this Trip, an assignment is the standing
 * arrangement, and a planner treats the two differently.
 */
export class EffectiveDriverDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty({ example: "Jan Peeters" })
  name!: string;

  @ApiProperty({
    description:
      "False when the Driver has since been deactivated. Deactivation does not rewrite who drove a past Trip.",
  })
  isActive!: boolean;

  @ApiProperty({ enum: EffectiveDriverSource })
  source!: EffectiveDriverSource;

  @ApiProperty({
    description:
      "Whether a phone number is recorded for this Driver. The number itself is deliberately absent: this exists so a client can explain why sending a transport order over WhatsApp is unavailable, not so it can dial.",
  })
  hasPhoneNumber!: boolean;
}

/**
 * A Custom Property as a Trip carries it.
 *
 * Name and active state only: a list needs to say "TAR, Flat" and to mark one
 * that has since been deactivated. The configured price is deliberately absent
 * — what a property contributed to THIS Trip is a line in its pricing snapshot,
 * and showing a configuration amount beside a Trip would invite reading it as
 * the charge.
 */
export class TripCustomPropertySummaryDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty({ example: "TAR" })
  name!: string;

  @ApiProperty({
    description:
      "False when the property was deactivated after it was assigned. The assignment stands.",
  })
  isActive!: boolean;
}

/**
 * The resolved companions of a Trip, supplied by the service.
 *
 * A required parameter of `toTripResponse` rather than an optional one on
 * purpose: if it could be omitted, a caller that forgot would return
 * `effectiveDriver: null`, which a client cannot tell apart from "this Trip
 * genuinely has no driver". Making it required turns that mistake into a
 * compile error.
 */
export interface TripPlanningData {
  vehicle: TripVehicleSummaryDto | null;
  effectiveDriver: EffectiveDriverDto | null;
  /** In the properties' configured display order. Empty when none are assigned. */
  customProperties: TripCustomPropertySummaryDto[];
  latestUpdate: LatestTripUpdateDto | null;
  /** The latest confirmation: `costConfirmations[0]`, or null. */
  costConfirmation: CostConfirmationDto | null;
  /** Every confirmation of the Trip, newest first. Empty when there is none. */
  costConfirmations: CostConfirmationDto[];
  /** Their sum, fixed-2, or null when there is none. */
  costConfirmationTotal: string | null;
  /**
   * What the Trip is worth, after any operator correction. Null when it has
   * never been priced.
   *
   * Resolved for EVERY Trip response for the same reason `effectiveDriver` is:
   * if it could be omitted, a path that forgot would answer `null`, and a
   * client cannot tell that apart from "this Trip has no pricing". Null means
   * the second, always.
   */
  pricing: EffectivePricingDto | null;
}

/**
 * What the most recent APPLIED update document did to this Trip.
 *
 * Derived, never stored: it is the newest `UPDATE_APPLIED` event, read from the
 * audit trail. A cancellation does not replace it and neither does the original
 * import, so a cancelled Trip still reports the last update it received before
 * it was cancelled.
 *
 * Null when no update has ever been applied. `changedFields` is EMPTY when an
 * update arrived and changed nothing, which is a different fact and stays
 * distinguishable.
 */
export class LatestTripUpdateDto {
  @ApiProperty({ format: "date-time" })
  occurredAt!: Date;

  @ApiProperty({
    type: [String],
    description:
      "The parser-controlled fields that update moved. Empty when it moved none.",
    example: ["containerNumber", "originalPlanningDate"],
  })
  changedFields!: string[];

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "The UPDATE document that caused it, for viewing or download.",
  })
  pdfDocumentId!: string | null;
}

/**
 * Where a Trip starts and where it ends.
 *
 * Structured rather than a formatted string, deliberately: future pricing rules
 * must be able to ask "what is the origin?" and "what is the destination?"
 * without parsing an arrow out of a label. The direction that produced this
 * order is on the Trip itself, as `direction`.
 */
export class TripRouteDto {
  @ApiProperty({ example: "Quay 869" })
  from!: string;

  @ApiProperty({ example: "Antwerp" })
  to!: string;
}

export class TripResponseDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description:
      "The PDF this Trip originates from, and immutable when there is one. Null for a Trip created by hand, which has no source document.",
  })
  pdfDocumentId!: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description:
      "Set when the Trip is part of a Combination. Grouping is not managed through this phase.",
  })
  tripGroupId!: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  vehicleId!: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description:
      "Driver override. Null means the Driver is resolved through the Vehicle's assignment.",
  })
  driverId!: string | null;

  @ApiProperty({
    type: [TripCustomPropertySummaryDto],
    description:
      "The Custom Properties assigned to this Trip, embedded so a list needs no request per row.",
  })
  customProperties!: TripCustomPropertySummaryDto[];

  @ApiProperty({ enum: TripStatus })
  status!: TripStatus;

  @ApiProperty({
    description:
      "LOSRIT: a loose trip, as classified by the operator. INDEPENDENT of status — a LOSRIT is OPEN, CLOSED or CANCELLED like any other Trip — and informational only: it changes no lifecycle rule, no pricing and no document handling.",
    example: false,
  })
  isLooseTrip!: boolean;

  @ApiProperty({
    description:
      "BETAALD when true, NIET BETAALD when false. INDEPENDENT of status — a Trip is paid or unpaid whether it is OPEN, CLOSED or CANCELLED — and it changes no lifecycle rule, no pricing and no document handling. Travels on every Trip, so a list costs no extra request to show it.",
  })
  isPaid!: boolean;

  @ApiPropertyOptional({
    enum: TripDirection,
    nullable: true,
    description:
      "Which half of the transport this Trip is, as the transport order stated it: COLLECTION fetches a container, DELIVERY brings one. Null on a Trip created by hand, and on Trips imported before this was recorded.",
  })
  direction!: TripDirection | null;

  @ApiPropertyOptional({
    nullable: true,
    example: "BK-2026-0042",
    description:
      "From the transport order. Null on a manual Trip whose booking number is not known yet.",
  })
  bookingNumber!: string | null;

  @ApiPropertyOptional({ nullable: true, example: "MSKU1234567" })
  containerNumber!: string | null;

  @ApiPropertyOptional({ nullable: true, example: "45PH" })
  containerType!: string | null;

  @ApiPropertyOptional({ nullable: true, example: "Antwerp Gateway" })
  terminal!: string | null;

  @ApiPropertyOptional({ nullable: true, example: "Bousbecque" })
  destinationCity!: string | null;

  @ApiPropertyOptional({ nullable: true, example: "France" })
  destinationCountry!: string | null;

  @ApiPropertyOptional({
    type: String,
    format: "date",
    nullable: true,
    description:
      "Immutable date extracted at import. Null on a manual Trip, which was never imported.",
    example: "2026-08-17",
  })
  originalPlanningDate!: string | null;

  @ApiPropertyOptional({
    type: String,
    format: "date",
    nullable: true,
    example: "2026-08-18",
    description:
      "The day this Trip is planned for. Null when it has not been scheduled yet, which also means no driver can be resolved for it.",
  })
  planningDate!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: "08:00:00" })
  startTime!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: "12:30:00" })
  endTime!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  executionDatetime!: Date | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "08:00:00",
    description:
      "When the waiting started. Null on a Trip whose waiting time was entered before the two times were recorded — the duration is then all there is, and no times are invented for it.",
  })
  waitingTimeStart!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "10:15:00",
  })
  waitingTimeEnd!: string | null;

  @ApiProperty({
    example: false,
    description:
      "Whether waitingTimeEnd is on the day after waitingTimeStart. False when no window was recorded.",
  })
  waitingTimeEndsNextDay!: boolean;

  @ApiPropertyOptional({
    nullable: true,
    example: 135,
    description:
      "The duration pricing bills from. Derived from the two times whenever they are present, so the three can never disagree.",
  })
  waitingTimeMinutes!: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "Kilometres, always with two decimals.",
    example: "132.50",
  })
  distanceKm!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "TAR-nummer: free text, optional, NOT unique. Null when the Trip carries none — which is also what a whitespace-only value is stored as.",
    example: "TAR-2026-0042",
  })
  tarNummer!: string | null;

  @ApiPropertyOptional({ nullable: true })
  internalNotes!: string | null;

  @ApiPropertyOptional({
    type: TripVehicleSummaryDto,
    nullable: true,
    description:
      "The assigned Vehicle, summarised. Null when none is assigned. Embedded so a planning view does not need one request per Trip.",
  })
  vehicle!: TripVehicleSummaryDto | null;

  @ApiPropertyOptional({
    type: EffectiveDriverDto,
    nullable: true,
    description:
      "Who is actually driving: the override if one is set, otherwise the Driver from the VehicleAssignment covering planningDate. Null when neither exists.",
  })
  effectiveDriver!: EffectiveDriverDto | null;

  @ApiPropertyOptional({
    type: LatestTripUpdateDto,
    nullable: true,
    description:
      "The most recent applied UPDATE document, or null when there has been none. Derived from the audit trail; there is no UPDATED status.",
  })
  latestUpdate!: LatestTripUpdateDto | null;

  @ApiPropertyOptional({
    type: CostConfirmationDto,
    nullable: true,
    description:
      "The LATEST cost Eucon confirmed for this Trip, or null. Read-only, and never merged with the waiting time an operator entered: the minutes and the confirmed amount are different facts. Every confirmation is in costConfirmations.",
  })
  costConfirmation!: CostConfirmationDto | null;

  @ApiProperty({
    type: [CostConfirmationDto],
    description:
      "Every confirmation of this Trip, newest first; empty when there is none. Each number appears once.",
  })
  costConfirmations!: CostConfirmationDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "163.75",
    description:
      "The sum of costConfirmations as a fixed-2 string, or null when there is none. What the confirmations add up to — EK when they are higher than the manual waiting time (see waitingTimeSupersedesCostConfirmations).",
  })
  costConfirmationTotal!: string | null;

  @ApiProperty({
    description:
      "True when the Trip's current price takes its EK from the manual waiting time: its charge is above €0 and at least the sum of the confirmations. The confirmations are then kept but not counted in EK. False when the confirmations are higher, when there is no waiting-time charge, and when the Trip has no price.",
  })
  waitingTimeSupersedesCostConfirmations!: boolean;

  @ApiPropertyOptional({
    type: EffectivePricingDto,
    nullable: true,
    description:
      "The effective pricing of this Trip — the Pricing Engine's figures with any operator correction applied — or null when it has never been priced. It travels WITH the Trip so a list of any size costs no pricing request of its own, and it is authoritative: no client may recompute any of these amounts.",
  })
  pricing!: EffectivePricingDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "Why `pricing` is null after a write that RECALCULATED this Trip — a waiting-time change above all. A stable machine-readable code such as PRICING_MISSING_ROUTE_PRICING. Always null on a read: a Trip that has simply never been priced is not a failure, and nothing was attempted to report on.",
    example: null,
  })
  reasonCode!: string | null;

  @ApiPropertyOptional({
    type: TripRouteDto,
    nullable: true,
    description:
      "The canonical route: TERMINAL to CITY on a DELIVERY, CITY to TERMINAL on a COLLECTION, with the PSA terminal prefix removed. DERIVED from direction, terminal and destinationCity — it is stored nowhere and costs no query — and it is the one representation the list, the detail, the exports and future pricing all read. Null when the Trip has neither a terminal nor a destination city.",
  })
  route!: TripRouteDto | null;

  @ApiProperty({ format: "date-time" })
  createdAt!: Date;

  @ApiProperty({ format: "date-time" })
  updatedAt!: Date;
}

/** Concrete type rather than a generic, so the OpenAPI schema stays accurate. */
export class PaginatedTripsDto {
  @ApiProperty({ type: [TripResponseDto] })
  items!: TripResponseDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}

export function toTripResponse(
  trip: Trip,
  planning: TripPlanningData,
): TripResponseDto {
  return {
    id: trip.id,
    pdfDocumentId: trip.pdfDocumentId,
    tripGroupId: trip.tripGroupId,
    vehicleId: trip.vehicleId,
    driverId: trip.driverId,
    status: trip.status,
    isLooseTrip: trip.isLooseTrip,
    isPaid: trip.isPaid,
    direction: trip.direction,
    bookingNumber: trip.bookingNumber,
    containerNumber: trip.containerNumber,
    containerType: trip.containerType,
    terminal: trip.terminal,
    destinationCity: trip.destinationCity,
    destinationCountry: trip.destinationCountry,
    originalPlanningDate:
      trip.originalPlanningDate === null
        ? null
        : toIsoDate(trip.originalPlanningDate),
    planningDate:
      trip.planningDate === null ? null : toIsoDate(trip.planningDate),
    startTime: trip.startTime === null ? null : toClockTime(trip.startTime),
    endTime: trip.endTime === null ? null : toClockTime(trip.endTime),
    executionDatetime: trip.executionDatetime,
    waitingTimeStart:
      trip.waitingTimeStart === null ? null : toClockTime(trip.waitingTimeStart),
    waitingTimeEnd:
      trip.waitingTimeEnd === null ? null : toClockTime(trip.waitingTimeEnd),
    waitingTimeEndsNextDay: trip.waitingTimeEndsNextDay,
    waitingTimeMinutes: trip.waitingTimeMinutes,
    // Explicit null check, not truthiness: a distance of exactly 0 is a value,
    // not an absent one.
    distanceKm:
      trip.distanceKm === null
        ? null
        : trip.distanceKm.toFixed(DISTANCE_DECIMAL_PLACES),
    tarNummer: trip.tarNummer,
    internalNotes: trip.internalNotes,
    vehicle: planning.vehicle,
    effectiveDriver: planning.effectiveDriver,
    latestUpdate: planning.latestUpdate,
    costConfirmation: planning.costConfirmation,
    costConfirmations: planning.costConfirmations,
    costConfirmationTotal: planning.costConfirmationTotal,
    waitingTimeSupersedesCostConfirmations: isEkTheWaitingTime(planning.pricing),
    pricing: planning.pricing,
    /*
     * A READ never attempted a recalculation, so there is nothing to explain.
     * Only the update path — which does attempt one — replaces this, and only
     * when the attempt failed.
     */
    reasonCode: null,
    /*
     * Derived here rather than resolved with the rest of the planning data:
     * every fact it needs is already on the Trip, so it costs nothing and
     * cannot fall out of step with the fields it is made of.
     */
    route: toTripRoute(trip),
    customProperties: planning.customProperties,
    createdAt: trip.createdAt,
    updatedAt: trip.updatedAt,
  };
}

/**
 * Whether the Trip's EK is its manual waiting time rather than its Cost
 * Confirmations, read off the price it holds — the same comparison the Engine
 * priced it by (`ekSourceOf`), never a rule repeated here.
 */
function isEkTheWaitingTime(pricing: EffectivePricingDto | null | undefined): boolean {
  // Absent as well as null: a read that loaded no price states none.
  if (pricing === null || pricing === undefined) {
    return false;
  }

  const amountOf = (componentCode: string) =>
    new Prisma.Decimal(
      pricing.components.find((component) => component.componentCode === componentCode)?.effectiveAmount ?? 0,
    );
  const waitingTime = amountOf(EffectiveComponent.WAITING_TIME);

  return (
    waitingTime.greaterThan(0) &&
    ekSourceOf(waitingTime, amountOf(EffectiveComponent.COST_CONFIRMATION)) === EkSource.WAITING_TIME
  );
}
