import { Injectable } from "@nestjs/common";
import { Prisma, Trip, TripStatus } from "@prisma/client";

import { changedFieldNames } from "../common/changed-fields";
import { toIsoDate, toUtcDate } from "../common/dates";
import { DomainEventBus } from "../common/events/domain-event-bus";
import { buildPaginationMeta } from "../common/dto/pagination-meta.dto";
import { toUtcTime } from "../common/time-of-day";
import { violatesUniqueConstraint } from "../common/unique-violation";
import { DriverService } from "../drivers/driver.service";
import { AppLoggerService } from "../logger/app-logger.service";
import {
  PricingRecalculationOutcome,
  PricingRecalculationService,
} from "../pricing-engine/pricing-recalculation.service";
import { VehicleService } from "../vehicles/vehicle.service";
import { AutomaticFlatPropertyService } from "./automatic-flat.service";
import { ChangeTripPaymentDto } from "./dto/change-trip-payment.dto";
import { ChangeTripStatusDto } from "./dto/change-trip-status.dto";
import { CopyTripDto } from "./dto/copy-trip.dto";
import { CreateTripDto } from "./dto/create-trip.dto";
import { ListTripsQueryDto } from "./dto/list-trips-query.dto";
import {
  PaginatedTripsDto,
  TripResponseDto,
  toTripResponse,
} from "./dto/trip-response.dto";
import { UpdateTripDto } from "./dto/update-trip.dto";
import { TripClosedEvent } from "./events/trip-closed.event";
import { toContainerIdentity } from "./document-trip-matching";
import { toWaitingTimeWrite } from "./waiting-window";
import { ImportTripsCommand } from "./import-trips.command";
import { changesPricingInput } from "./billable-fields";
import {
  movesPlanningDate,
  movesRoad,
  repriceAfterCombinationInputChange,
} from "./planning-date-change";
import { repriceAfterPartnerStatusChange } from "./partner-status-change";
import { repriceAfterTarChargeReleased } from "./tar-charge-release";
import {
  AssignmentSubject,
  CopyToSameDateException,
  DeletedTripCannotBeCopiedException,
  DeletedTripCannotBeLooseException,
  IncompleteWaitingWindowException,
  DuplicateBookingNumberException,
  DuplicateTripOnCopyException,
  DuplicateTripOnEditException,
  GroupedTripCannotBeLooseException,
  InactiveAssignmentException,
  InvalidTripStatusTransitionException,
  TooFewTripsToGroupException,
  TripAlreadyGroupedException,
  TripNotDeletableException,
  TripNotDeletedException,
  TripNotFoundException,
  TripNotInGroupException,
  UnknownPdfDocumentException,
} from "./exceptions/trip.exceptions";
import {
  BOOKING_NUMBER_HOLDING_STATUSES,
  DELETABLE_FROM_STATUSES,
  RESTORED_STATUS,
  allowedTransitionsFrom,
  canTransition,
} from "./trip-status.rules";
import { TripPlanningDataService } from "./trip-planning-data.service";
import { TripDriverPinningService } from "./trip-driver-pinning.service";
import { TRIP_IDENTITY_CONSTRAINT, toCopiedTripData } from "./trip-copy";
import {
  CreateTripData,
  TripIdentity,
  TripRepository,
  TripWriteRepositories,
} from "./trip.repository";

/**
 * A group is a relationship, and one Trip is not a relationship.
 *
 * Only a lower bound: a manual group has no upper one, because an operator
 * deciding that five Trips belong together is not a mistake the system needs to
 * prevent.
 */
const MINIMUM_TRIPS_PER_GROUP = 2;

/** DELETED Trips must not appear in normal planning views. */
const HIDDEN_BY_DEFAULT_STATUSES: readonly TripStatus[] = [TripStatus.DELETED];

/**
 * Manual Trip management.
 *
 * This service owns the Trip lifecycle and the manual planning fields. It does
 * not price, parse, import or export: those belong to the Pricing Engine, the
 * Parser Service, the IMAP Service and the export module respectively.
 *
 * Business values — booking numbers, container numbers, destinations, notes,
 * distances and waiting times — are never written to the log. Only identifiers
 * and field names are, so a log line stays useful without carrying commercial
 * or personal data.
 */
/**
 * More than any real group holds, so the read is bounded without ever
 * truncating one. A Combination has two; a manual group, a few.
 */
const GROUP_MEMBER_LIMIT = 100;

@Injectable()
export class TripService {
  constructor(
    private readonly repository: TripRepository,
    private readonly vehicleService: VehicleService,
    private readonly driverService: DriverService,
    private readonly planningData: TripPlanningDataService,
    private readonly driverPinning: TripDriverPinningService,
    private readonly automaticFlat: AutomaticFlatPropertyService,
    private readonly recalculation: PricingRecalculationService,
    private readonly eventBus: DomainEventBus,
    private readonly logger: AppLoggerService,
  ) {
    this.logger.setContext(TripService.name);
  }

  /**
   * One Trip as a response, with its Vehicle and effective Driver resolved.
   *
   * Every path that returns a Trip goes through here or through `toResponses`,
   * so `effectiveDriver` always means "resolved and this is the answer" — never
   * "nobody looked". A client cannot tell those apart, so they must not both be
   * possible.
   */
  private async toResponse(trip: Trip): Promise<TripResponseDto> {
    return toTripResponse(trip, await this.planningData.resolveOne(trip));
  }

  /**
   * A page of Trips, resolved together.
   *
   * The batch is the point: resolving a page costs a fixed handful of queries
   * rather than one per Trip.
   */
  private async toResponses(trips: readonly Trip[]): Promise<TripResponseDto[]> {
    const planning = await this.planningData.resolveMany(trips);

    return trips.map((trip) =>
      toTripResponse(
        trip,
        planning.get(trip.id) ?? {
          vehicle: null,
          effectiveDriver: null,
          customProperties: [],
          latestUpdate: null,
          costConfirmation: null,
          costConfirmations: [],
          costConfirmationTotal: null,
          pricing: null,
        },
      ),
    );
  }

  /**
   * Several Trips by id, as the API describes them, in one batch.
   *
   * For a reader that needs the Trip exactly as a client receives it — its
   * Custom Properties, its latest Cost Confirmation, its waiting window as
   * clock text — without going through a page of the list. An unknown id is
   * simply absent from the answer; a known one is returned whatever its status,
   * because the caller names Trips it already holds.
   */
  async findManyByIds(ids: readonly string[]): Promise<TripResponseDto[]> {
    if (ids.length === 0) {
      return [];
    }

    return this.toResponses(await this.repository.findManyByIds(ids));
  }

  async findAll(query: ListTripsQueryDto): Promise<PaginatedTripsDto> {
    const { items, totalItems } = await this.repository.findPage({
      status: query.status,
      excludeStatuses: HIDDEN_BY_DEFAULT_STATUSES,
      /*
       * Passed straight through, `undefined` included: absent means "Alle" and
       * must stay absent all the way to the query. The database narrows the
       * result set, so paging and the counts stay correct — filtering a page
       * after it was fetched would page over the wrong set.
       */
      isPaid: query.isPaid,
      needsRouteAttention: query.routeAttention,
      planningDate: query.planningDate
        ? toUtcDate(query.planningDate)
        : undefined,
      planningDateFrom: query.planningDateFrom
        ? toUtcDate(query.planningDateFrom)
        : undefined,
      planningDateTo: query.planningDateTo
        ? toUtcDate(query.planningDateTo)
        : undefined,
      bookingNumber: query.bookingNumber,
      containerNumber: query.containerNumber,
      driverId: query.driverId,
      vehicleId: query.vehicleId,
      tripGroupId: query.tripGroupId,
      tripIds: query.tripIds,
      customPropertyId: query.customPropertyId,
      // Absent means the default reading order; the repository owns what that
      // is, so an unsorted request and a sorted one take the same path.
      sort: query.sortBy
        ? {
            field: query.sortBy,
            direction: query.sortDirection ?? "asc",
          }
        : undefined,
      terminal: query.terminal,
      destinationCity: query.destinationCity,
      destinationCountry: query.destinationCountry,
      search: query.search,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });

    return {
      items: await this.toResponses(items),
      meta: buildPaginationMeta(totalItems, query.page, query.pageSize),
    };
  }

  async findById(id: string): Promise<TripResponseDto> {
    return this.toResponse(await this.requireTrip(id));
  }

  /**
   * Every Trip in one group.
   *
   * Internal and deliberately narrow: there is no route and no DTO, because
   * this answers one question the Pricing Engine has to ask — which Trips share
   * this Trip's group, so it can tell a real Combination from a manual group.
   *
   * Unpaginated on purpose. A group holds two Trips in the case that matters
   * and a handful at most in any other; paging it would be machinery for a size
   * that does not occur.
   */
  async findByGroupId(
    tripGroupId: string,
  ): Promise<{ items: TripResponseDto[] }> {
    const { items } = await this.repository.findPage({
      tripGroupId,
      skip: 0,
      take: GROUP_MEMBER_LIMIT,
    });

    return { items: await this.toResponses(items) };
  }

  /**
   * The terminals a filter may offer.
   *
   * The values Trips actually carry, not master data — there is none, and the
   * terminal is the string the transport order printed.
   */
  findTerminals(): Promise<string[]> {
    return this.repository.findDistinctTerminals(HIDDEN_BY_DEFAULT_STATUSES);
  }

  /**
   * Creates a Trip by hand.
   *
   * ── A MANUAL TRIP MAY BE ALMOST EMPTY ───────────────────────────────────────
   * A Trip used to be, by construction, the product of a parsed transport
   * order. One entered by hand is not: a phone call announces a job and the
   * booking number, container, destination and date follow later. So the PDF,
   * the booking number, the container type, the destination and both dates may
   * all be absent, and absence is stored as null — never as an invented
   * placeholder, which would be a value the business would then have to
   * recognise and strip everywhere.
   *
   * What has NOT been relaxed is the checking of values that ARE given: a
   * supplied PDF must exist, a supplied Vehicle must be active, and a supplied
   * booking number must be free. Optional means "may be absent", not
   * "unvalidated".
   * ────────────────────────────────────────────────────────────────────────────
   *
   * Everything that can be checked without writing is checked first, so a
   * rejected request never leaves a partially valid row behind. The booking
   * check then runs inside the transaction that performs the insert, keeping
   * the window in which a concurrent write could slip between them as small as
   * the database allows.
   */
  async create(dto: CreateTripDto): Promise<TripResponseDto> {
    const pdfDocumentId = dto.pdfDocumentId ?? null;
    const bookingNumber = dto.bookingNumber ?? null;

    if (pdfDocumentId !== null) {
      await this.assertPdfDocumentExists(pdfDocumentId);
    }

    await this.assertAssignable("vehicle", dto.vehicleId);
    await this.assertAssignable("driver", dto.driverId);

    const planningDate = toNullableDate(dto.planningDate);
    const startTime = toNullableTime(dto.startTime);
    const endTime = toNullableTime(dto.endTime);

    /*
     * The original planning date records what was planned BEFORE anyone moved
     * the Trip. For a Trip created now, that is the date it is being created
     * with — so it defaults to the planning date rather than being asked for
     * twice, and stays null when there is no date at all.
     */
    const originalPlanningDate =
      dto.originalPlanningDate === undefined || dto.originalPlanningDate === null
        ? planningDate
        : toUtcDate(dto.originalPlanningDate);
    const vehicleId = dto.vehicleId ?? null;
    // Planned with a truck and a day: it keeps that truck's driver for good.
    const driverId =
      dto.driverId ??
      (await this.driverPinning.driverToPin(null, {
        vehicleId,
        planningDate,
        driverId: null,
      })) ??
      null;

    const created = await this.repository.runTripWriteTransaction(
      async (repositories) => {
        if (bookingNumber !== null) {
          await this.assertIdentityFree(repositories.trips, {
            bookingNumber,
            // Canonical before it is stored: an operator types `EUCU 145129/5`
            // off a document and the Trip holds `EUCU1451295`, which is what
            // every later document is matched against.
            containerNumber: toContainerIdentity(dto.containerNumber),
            // The date this Trip is being created with. The same booking and
            // container on another date is another transport, not a duplicate.
            originalPlanningDate,
          });
        }

        return this.writeNewTrip(repositories, {
          pdfDocumentId,
          bookingNumber,
          containerNumber: dto.containerNumber ?? null,
          containerType: dto.containerType ?? null,
          terminal: dto.terminal ?? null,
          destinationCity: dto.destinationCity ?? null,
          destinationCountry: dto.destinationCountry ?? null,
          originalPlanningDate,
          planningDate,
          startTime,
          endTime,
          executionDatetime: toNullableDateTime(dto.executionDatetime),
          vehicleId,
          driverId,
          /*
           * The two times win when they are given: the duration is derived
           * from them so the three columns cannot disagree. A Trip created
           * with only a duration keeps it, and keeps no times — which is
           * exactly what an entry made before the window existed looks like.
           */
          ...toWaitingTimeOnCreate(dto),
          distanceKm: dto.distanceKm ?? null,
          tarNummer: dto.tarNummer ?? null,
          internalNotes: dto.internalNotes ?? null,
          // The operator's own classification. Absent means an ordinary Trip;
          // nothing infers it from a missing PDF or an empty booking number.
          isLooseTrip: dto.isLooseTrip ?? false,
        });
      },
    );

    this.logger.log("Trip created", {
      tripId: created.id,
      status: created.status,
      pdfDocumentId: created.pdfDocumentId,
    });

    return this.toResponse(created);
  }

  /**
   * Copies a Trip to another day — "Kopieer naar andere dag".
   *
   * The new Trip is the same transport order, planned again: see
   * `toCopiedTripData` for what travels and what does not. The source is only
   * read. It is written exactly as every other new Trip is, so it starts OPEN,
   * gets the Flat its container type requires, and is priced by the ordinary
   * rule — when it closes, on its own planning date.
   *
   * ── NEVER TWO OF THE SAME ─────────────────────────────────────────────────
   * The checks an edit answers to (`assertNotDuplicateAfterEdit`), inside the
   * writing transaction. Two copies requested at the same moment both pass
   * them; `trip_identity_key` then refuses the second, which is reported as the
   * same refusal. That index also covers a Trip with no booking number.
   */
  async copy(id: string, dto: CopyTripDto): Promise<TripResponseDto> {
    const source = await this.requireTrip(id);
    const planningDate = toUtcDate(dto.planningDate);

    if (source.status === TripStatus.DELETED) {
      throw new DeletedTripCannotBeCopiedException();
    }

    if (source.planningDate?.getTime() === planningDate.getTime()) {
      throw new CopyToSameDateException();
    }

    const copy = await this.writeCopy(source, planningDate);

    this.logger.log("Trip copied to another date", {
      tripId: copy.id,
      sourceTripId: source.id,
      pdfDocumentId: copy.pdfDocumentId,
    });

    return this.toResponse(copy);
  }

  private async writeCopy(source: Trip, planningDate: Date): Promise<Trip> {
    try {
      return await this.repository.runTripWriteTransaction(async (repositories) => {
        await this.assertCopyIsNotDuplicate(repositories.trips, source, planningDate);

        return this.writeNewTrip(repositories, toCopiedTripData(source, planningDate));
      });
    } catch (error: unknown) {
      if (violatesUniqueConstraint(error, TRIP_IDENTITY_CONSTRAINT)) {
        this.logger.warn("Rejected a simultaneous duplicate copy", { sourceTripId: source.id });

        throw new DuplicateTripOnCopyException(
          source.bookingNumber,
          source.containerNumber,
          toIsoDate(planningDate),
        );
      }

      throw error;
    }
  }

  /**
   * No other Trip may hold this booking and container on the chosen day, nor
   * have been ordered for it — the source included, when it was moved away from
   * that day.
   */
  private async assertCopyIsNotDuplicate(
    repository: TripRepository,
    source: Trip,
    planningDate: Date,
  ): Promise<void> {
    const { bookingNumber, containerNumber } = source;

    if (bookingNumber === null) {
      return;
    }

    const holder =
      (await repository.findByBookingOnPlanningDate({
        bookingNumber,
        containerNumber,
        planningDate,
        statuses: BOOKING_NUMBER_HOLDING_STATUSES,
        excludeTripId: source.id,
      })) ??
      (await repository.findByIdentity({
        identity: { bookingNumber, containerNumber, originalPlanningDate: planningDate },
        statuses: BOOKING_NUMBER_HOLDING_STATUSES,
      }));

    if (!holder) {
      return;
    }

    this.logger.warn("Rejected a copy that would duplicate a Trip", {
      sourceTripId: source.id,
      conflictingTripId: holder.id,
    });

    const isOnThatDay = holder.planningDate?.getTime() === planningDate.getTime();

    throw new DuplicateTripOnCopyException(
      bookingNumber,
      containerNumber,
      toIsoDate(planningDate),
      isOnThatDay || holder.planningDate === null ? null : toIsoDate(holder.planningDate),
    );
  }

  /**
   * Writes one new Trip, with the Custom Property its container type obliges.
   *
   * The one place a Trip row is created — by hand, from a document or as a
   * copy. The container type decides the Flat, not where the Trip came from,
   * and both land in the caller's transaction: a Trip cannot exist without the
   * property its type requires.
   */
  private async writeNewTrip(
    { trips, customProperties }: TripWriteRepositories,
    data: CreateTripData,
  ): Promise<Trip> {
    const trip = await trips.create(data);

    await this.automaticFlat.applyToNewTrip(customProperties, trip.id, trip.containerType);

    return trip;
  }

  /**
   * Updates the manual planning fields.
   *
   * Assignment eligibility is re-checked only when the Vehicle or Driver
   * actually changes: the rule applies to new assignments, and a Trip that
   * already carries a since-deactivated Vehicle must stay editable.
   *
   * The address — terminal and destination — is accepted on every Trip, imported
   * or not, by decision of the business; see `UpdateTripDto`.
   */
  async update(id: string, dto: UpdateTripDto): Promise<TripResponseDto> {
    const existing = await this.requireTrip(id);

    this.assertWaitingWindowIsComplete(dto);
    await this.assertNotDuplicateAfterEdit(existing, dto);

    if (dto.vehicleId !== undefined && dto.vehicleId !== existing.vehicleId) {
      await this.assertAssignable("vehicle", dto.vehicleId);
    }

    if (dto.driverId !== undefined && dto.driverId !== existing.driverId) {
      await this.assertAssignable("driver", dto.driverId);
    }

    /*
     * ── A TAR-NUMMER BELONGS TO ONE TRIP ──────────────────────────────────
     * It is written to the edited Trip and to nothing else. There is no group
     * transaction here any more: editing or clearing the number on one leg
     * leaves every other leg exactly as it was, whatever group, Combination,
     * container, booking or date they happen to share.
     *
     * This REPLACES an earlier rule under which a group carried one shared
     * number and the other members followed. Values that rule already copied
     * are left alone — they are stored data now, and rewriting history would
     * be a second automatic decision about numbers an operator can see.
     */
    const updated = await this.writeUpdate(existing, dto);

    // A new road is a new question for the automatic matcher: a route chosen
    // by hand for the old one no longer applies (owner, October 2026).
    if (movesRoad(existing, updated)) {
      await this.repository.clearRouteSelections([id]);
    }

    this.logger.log("Trip updated", {
      tripId: id,
      changedFields: changedFieldNames(dto),
    });

    const response = await this.respondToUpdate(existing, updated, dto);

    // After this Trip was repriced: a TAR-nummer or day it let go may now
    // belong to another Trip — see `tar-charge-release.ts`.
    await repriceAfterTarChargeReleased(id, existing, updated, this.recalculation, this.logger);

    return response;
  }

  /**
   * The updated Trip, priced again when the update touched a pricing input.
   *
   * ── WHICH FIELDS COUNT ───────────────────────────────────────────────────
   * The ones on this endpoint that the Pricing Engine bills from and that an
   * operator edits AFTER the work is finished: the waiting-time window and the
   * TAR-nummer. `changesPricingInput` names them once, and explains why the
   * TAR-nummer had to join the list.
   *
   * Every other field here is either not a pricing input at all — a container
   * number, a vehicle, a note — or belongs to a Trip that is still being
   * planned, where the price is produced when it closes.
   *
   * The recalculation is the SAME one closing performs: both reach the one
   * Engine entry point that calculates and stores a snapshot, so a Trip edited
   * while CLOSED and a Trip reopened and closed again are priced by one rule,
   * same-day TAR rule included, and cannot disagree. This service still knows
   * only the recalculation entry point, never the Engine itself.
   *
   * ── AND THE PLANNING DATE ───────────────────────────────────────────────
   * A date is a pricing input only for a Combination, where it decides which
   * leg owes Over ST — possibly the OTHER Trip. So it is not one of the
   * fields above: `repriceAfterCombinationInputChange` asks the pricing domain
   * which CLOSED Trips the move affects and reprices exactly those, once each.
   *
   * ── AND THE ROAD ────────────────────────────────────────────────────────
   * Terminal and destination are this Trip's own pricing inputs, but for a leg
   * of a Combination they also decide which configured pair its PARTNER is
   * priced on. So a real change of the road reprices the partner too, through
   * the same call — and this Trip once, not twice.
   *
   * ── AND WHY THE STATUS IS NEVER TOUCHED ─────────────────────────────────
   * A CLOSED Trip stays CLOSED. The price of a finished job may change; whether
   * it is finished is changed only through the status endpoint.
   */
  private async respondToUpdate(
    existing: Trip,
    updated: Trip,
    dto: UpdateTripDto,
  ): Promise<TripResponseDto> {
    const changed = {
      planningDate: movesPlanningDate(existing, updated),
      road: movesRoad(existing, updated),
    };
    const pairOutcomes =
      changed.planningDate || changed.road
        ? await repriceAfterCombinationInputChange(
            updated.id,
            changed,
            this.recalculation,
            (tripId) => this.repository.findById(tripId),
            this.logger,
          )
        : new Map<string, PricingRecalculationOutcome>();
    const response = await this.toResponse(updated);
    const ownOutcome = pairOutcomes.get(updated.id);

    // Priced already by the date or road change: once is the same snapshot.
    if (!changesPricingInput(dto) || ownOutcome !== undefined) {
      return this.withOutcome(response, ownOutcome);
    }

    /*
     * The recalculated answer REPLACES what the response already carried. On
     * failure that means null rather than the figures the read produced: those
     * describe the window before this edit, and presenting them as current
     * would be a stale amount nothing on the screen could reveal. The write
     * itself is kept either way.
     */
    return this.withOutcome(
      response,
      await this.recalculation.recalculate(updated.id),
    );
  }

  /**
   * Moves a Trip through the business lifecycle.
   *
   * Reopening a cancelled Trip can resurrect a clash: another Trip may have
   * taken the booking number or the Vehicle slot while this one was cancelled,
   * so both are re-checked rather than assumed still free.
   */
  /**
   * The Trip holding a booking number, or null.
   *
   * Exact match among the statuses that hold a booking number — the same rule
   * a revision and a cancellation use. Null is an ordinary answer: a document
   * may name a booking this system has never seen, and inventing the Trip it
   * refers to is exactly what must not happen.
   */
  /**
   * Every Trip holding a booking number, whatever their containers.
   *
   * NOT an identity lookup, and the only caller is the one that cannot do
   * better: a Cost Confirmation prints its container reference in a different
   * format from a transport order, and sometimes not at all, so it has the
   * booking number and nothing else to go on.
   *
   * It returns the LIST rather than the first match on purpose. One booking can
   * now carry several Trips, and a confirmation that picked one of them would
   * put money on a transport nobody checked. The caller refuses instead — see
   * `CostConfirmationAmbiguousException`.
   */
  /**
   * Every Trip holding a booking number EXACTLY, whatever their containers.
   *
   * Phase 1 of Cost Confirmation matching. It applies no date and no container
   * rule: those belong to `CostConfirmationMatchingService`, which owns the
   * whole rule and would be split in two if this narrowed anything itself.
   */
  async findByExactBookingNumber(bookingNumber: string): Promise<Trip[]> {
    return this.repository.findManyByBookingNumber({
      bookingNumber,
      statuses: BOOKING_NUMBER_HOLDING_STATUSES,
    });
  }

  /**
   * Every Trip whose booking number has the same DIGITS as the one given.
   *
   * Phase 2 of Cost Confirmation matching, reached only when the exact lookup
   * above yielded no eligible Trip at all. A confirmation is produced by
   * another system, which prints `ANRDUB2793554` as `DUB2793554` or `2793554`;
   * the digits are what the two systems agree on, and they are compared by
   * exact equality.
   */
  async findByBookingDigits(digits: string): Promise<Trip[]> {
    return this.repository.findManyByBookingDigits({
      digits,
      statuses: BOOKING_NUMBER_HOLDING_STATUSES,
    });
  }

  async changeStatus(
    id: string,
    dto: ChangeTripStatusDto,
  ): Promise<TripResponseDto> {
    const trip = await this.requireTrip(id);

    if (trip.status === dto.status) {
      return this.toResponse(trip);
    }

    this.assertTransitionAllowed(trip.status, dto.status);

    const changed = await this.repository.runInTransaction(
      async (repository) => {
        if (dto.status === TripStatus.OPEN) {
          await this.assertReclaimable(repository, trip);
        }

        return repository.setStatus(id, dto.status);
      },
    );

    this.logger.log("Trip status changed", {
      tripId: id,
      fromStatus: trip.status,
      toStatus: changed.status,
    });

    await this.announceIfClosed(changed);
    await this.repricePartnersAfterStatusChange(changed, trip.status);

    return this.toResponse(changed);
  }

  /**
   * Marks a Trip BETAALD or NIET BETAALD.
   *
   * ── WHAT IT DELIBERATELY DOES NOT DO ──────────────────────────────────────
   * It does not touch the status, and it cannot: `setPaid` writes one column,
   * so there is no transition to allow or refuse and no state machine to
   * consult. Payment is independent of the lifecycle — a Trip is paid or unpaid
   * whether it is OPEN, CLOSED or CANCELLED — and marking one paid must never
   * close it, just as marking one unpaid must never reopen it.
   *
   * It also touches no pricing. What a Trip is WORTH and whether it has been
   * PAID are different questions with different owners; no snapshot, override
   * or recalculation is involved here.
   *
   * ── IDEMPOTENT ────────────────────────────────────────────────────────────
   * Asking for the state a Trip already has writes nothing and answers with the
   * Trip, exactly as `changeStatus` does. A double click is not an error.
   *
   * The Trip's existence is verified first, so an unknown id is the same 404 it
   * is everywhere else.
   */
  async changePayment(
    id: string,
    dto: ChangeTripPaymentDto,
  ): Promise<TripResponseDto> {
    const trip = await this.requireTrip(id);

    if (trip.isPaid === dto.isPaid) {
      return this.toResponse(trip);
    }

    const updated = await this.repository.setPaid(id, dto.isPaid);

    // The state is an identifier-level fact, not a business value: what was
    // paid is money and stays out of the log, whether it was paid does not.
    this.logger.log("Trip payment state changed", {
      tripId: id,
      isPaid: updated.isPaid,
      // Logged to make the independence auditable rather than merely claimed.
      tripStatus: updated.status,
    });

    return this.toResponse(updated);
  }

  /**
   * Marks several Trips CLOSED in one operation.
   *
   * ── THE SAME RULE, APPLIED TO EACH ────────────────────────────────────────
   * There is no second lifecycle here. Every Trip is checked with
   * `assertTransitionAllowed`, the same state machine the single-Trip endpoint
   * uses, and a Trip already CLOSED is left alone exactly as `changeStatus`
   * leaves it — asking for the status something already has is not a change.
   *
   * ── ALL OR NOTHING ────────────────────────────────────────────────────────
   * Every Trip is validated BEFORE anything is written, and the writes share one
   * transaction. So a selection containing one cancelled Trip closes none of
   * them and says which one was in the way, rather than closing four and
   * leaving the operator to work out what happened to the fifth.
   *
   * That is the convention this codebase already has for a multi-Trip
   * operation: grouping is one transaction, "either every Trip joins or none
   * does", for the same reason.
   *
   * ── PRICING IS NOT PART OF IT ─────────────────────────────────────────────
   * Closing announces itself once per Trip after the commit, and pricing
   * happens on that announcement — outside this transaction, as it already does
   * for a single Trip. A Trip whose route is not configured still closes: the
   * absence of a price is a configuration fact to look at later, never a reason
   * to refuse an operator's completion.
   * ──────────────────────────────────────────────────────────────────────────
   */
  async completeMany(tripIds: readonly string[]): Promise<TripResponseDto[]> {
    const trips = await this.repository.findManyByIds(tripIds);

    this.assertAllTripsExist(tripIds, trips);

    // Checked in full first: a refusal must leave every Trip untouched.
    const toClose = trips.filter((trip) => trip.status !== TripStatus.CLOSED);

    for (const trip of toClose) {
      this.assertTransitionAllowed(trip.status, TripStatus.CLOSED);
    }

    const closed = await this.repository.runInTransaction(
      async (repository) => {
        const written: Trip[] = [];

        for (const trip of toClose) {
          written.push(await repository.setStatus(trip.id, TripStatus.CLOSED));
        }

        return written;
      },
    );

    this.logger.log("Trips completed", {
      tripIds: trips.map((trip) => trip.id),
      closedCount: closed.length,
      alreadyClosedCount: trips.length - closed.length,
    });

    /*
     * After the commit, one announcement per Trip that actually moved — the
     * same event a single completion publishes, so pricing behaves identically
     * however the Trip was closed.
     */
    const closedIds = closed.map((trip) => trip.id);

    for (const trip of closed) {
      await this.announceIfClosed(trip, closedIds);
    }

    // Every requested Trip, in the order the caller asked for them, whether it
    // moved now or was already closed.
    const byId = new Map(
      [...trips, ...closed].map((trip) => [trip.id, trip] as const),
    );

    return this.toResponses(
      tripIds.map((id) => byId.get(id) as Trip),
    );
  }

  /**
   * Marks several Trips as LOSRIT in one request.
   *
   * ── A CLASSIFICATION, NOT A TRANSITION ────────────────────────────────────
   * This writes ONE column. It touches no status, no planning date, no booking
   * number, no container, no vehicle, no driver, no custom property, no group
   * and no document — and it publishes nothing, so no pricing runs. A LOSRIT is
   * what the operator calls the Trip; it is not something that happens to it.
   *
   * ── WHY A GROUPED TRIP IS REFUSED ─────────────────────────────────────────
   * A losrit is a loose trip, and a leg of a Combination is by definition not
   * loose. The database does not forbid the combination — the two columns are
   * independent, and a Trip that was already a LOSRIT before it joined a group
   * keeps its classification — so this is a rule of the operation rather than
   * an invariant of the data.
   *
   * ── ALL OR NOTHING ────────────────────────────────────────────────────────
   * Every Trip is checked before any is written. A selection of one ungrouped
   * and one grouped Trip changes NEITHER: applying it to the half that
   * qualifies would leave the operator with a partly-done action they did not
   * ask for and cannot see the shape of.
   *
   * A Trip that is already a LOSRIT is left alone rather than refused, so the
   * action is idempotent and a mixed selection needs no thought from the
   * operator.
   */
  /**
   * Marks several Trips NOT PAID — the bulk form of `changePayment(false)`.
   *
   * ── THE SAME RULE, APPLIED TO EACH ────────────────────────────────────────
   * Payment is independent of the lifecycle, so any status may be marked; only
   * `isPaid` is written, through `setPaid`, exactly as the single-Trip change.
   * No pricing is read or recalculated, and the invoice check's own payment
   * rules are untouched: this is an operator's explicit correction.
   *
   * ── ALL OR NOTHING ────────────────────────────────────────────────────────
   * Every id must name a Trip before anything is written, and the writes share
   * one transaction — an id that is wrong never leaves half a selection
   * changed. A Trip already unpaid is left as it is, not written again.
   */
  async markManyUnpaid(tripIds: readonly string[]): Promise<TripResponseDto[]> {
    const trips = await this.repository.findManyByIds(tripIds);

    this.assertAllTripsExist(tripIds, trips);

    const toUnpay = trips.filter((trip) => trip.isPaid);
    const written = await this.repository.runInTransaction(async (repository) => {
      const updated: Trip[] = [];

      for (const trip of toUnpay) {
        updated.push(await repository.setPaid(trip.id, false));
      }

      return updated;
    });

    // Identifiers and counts only, never money.
    this.logger.log("Trips marked as not paid", {
      tripIds: trips.map((trip) => trip.id),
      unpaidCount: written.length,
      alreadyUnpaidCount: trips.length - written.length,
    });

    const byId = new Map([...trips, ...written].map((trip) => [trip.id, trip] as const));

    return this.toResponses(tripIds.map((id) => byId.get(id) as Trip));
  }

  async markManyLoose(tripIds: readonly string[]): Promise<TripResponseDto[]> {
    const trips = await this.repository.findManyByIds(tripIds);

    this.assertAllTripsExist(tripIds, trips);

    for (const trip of trips) {
      if (trip.status === TripStatus.DELETED) {
        throw new DeletedTripCannotBeLooseException(trip.id);
      }

      if (trip.tripGroupId !== null) {
        throw new GroupedTripCannotBeLooseException(trip.id, trip.tripGroupId);
      }
    }

    // Already classified: nothing to write, and nothing to report as changed.
    const toMark = trips.filter((trip) => !trip.isLooseTrip);

    const marked = await this.repository.runInTransaction(
      async (repository) => {
        const written: Trip[] = [];

        for (const trip of toMark) {
          written.push(await repository.update(trip.id, { isLooseTrip: true }));
        }

        return written;
      },
    );

    this.logger.log("Trips marked as loose", {
      tripIds: trips.map((trip) => trip.id),
      markedCount: marked.length,
      alreadyLooseCount: trips.length - marked.length,
    });

    // Every requested Trip, in the order the caller asked for them, whether it
    // was written now or already carried the classification.
    const byId = new Map(
      [...trips, ...marked].map((trip) => [trip.id, trip] as const),
    );

    return this.toResponses(tripIds.map((id) => byId.get(id) as Trip));
  }

  /**
   * Publishes the fact that a Trip has closed, once it truly has.
   *
   * Deliberately AFTER the transaction has committed and after the status log.
   * A subscriber reads the Trip for itself, and inside the transaction it would
   * still see the previous status — so it would price a Trip the database does
   * not yet consider closed, or price nothing at all if the commit then failed.
   *
   * Equally deliberately, the pricing calculation is NOT part of the status
   * transaction. Pricing reads Settings, route configuration and properties and
   * writes a snapshot of its own; holding the Trip row for all of that would
   * turn a short status update into a long lock.
   *
   * The status is checked rather than the transition, because CLOSED is
   * reachable only from OPEN and only through this method — trip-status.rules
   * is the single source of that truth, and restating "from OPEN" here would
   * duplicate the matrix.
   *
   * TripService knows nothing about what happens next. It announces a fact; the
   * Pricing Engine subscribes on its own side, which is what keeps the Trip
   * module free of any dependency on pricing.
   */
  private async announceIfClosed(
    trip: Trip,
    closedTogetherWith: readonly string[] = [],
  ): Promise<void> {
    if (trip.status !== TripStatus.CLOSED) {
      return;
    }

    await this.eventBus.publish(new TripClosedEvent(trip.id, closedTogetherWith));
  }

  /**
   * Creates the Trips of one imported transport order, atomically.
   *
   * Internal: there is no DTO and no route. An import is not a request a user
   * composes — it is the consequence of a document — and exposing it would mean
   * exposing `tripGroupId` and `parserMetadata`, which are the two fields the
   * public contract deliberately withholds because only the parser may set
   * them.
   *
   * ONE transaction covers the PdfDocument, the optional TripGroup and every
   * Trip. A Combination that created one Trip and then failed would leave a
   * group misrepresenting a two-leg order as a one-leg one, so nothing is
   * written unless all of it can be.
   *
   * Every existing rule still applies: the booking number must be free, and it
   * is checked inside the transaction, so re-importing the same document fails
   * rather than silently duplicating a Trip.
   *
   * Trips are created OPEN, like every other Trip. Pricing is not this
   * operation's concern and is never triggered here.
   */
  async importTrips(command: ImportTripsCommand): Promise<TripResponseDto[]> {
    const created = await this.repository.runTripWriteTransaction(
      async (repositories) => {
        const { trips, pdfDocuments } = repositories;
        /*
         * A document already stored is used as it is. Only a brand-new one is
         * written here, inside the transaction, so that a failed import leaves
         * neither Trips nor a row describing a document nobody has.
         */
        const pdfDocumentId =
          command.document.kind === "stored"
            ? command.document.id
            : (await pdfDocuments.create(command.document.data)).id;

        const tripGroup = command.asCombination
          ? await trips.createTripGroup()
          : null;

        const written: Trip[] = [];

        for (const trip of command.trips) {
          await this.assertIdentityFree(trips, {
            bookingNumber: trip.bookingNumber,
            containerNumber: trip.containerNumber,
            // The document's own transport date, which is what this Trip is
            // about to store as its original planning date.
            originalPlanningDate: toUtcDate(trip.planningDate),
          });

          const stored = await this.writeNewTrip(repositories, {
            pdfDocumentId,
            tripGroupId: tripGroup ? tripGroup.id : null,
            bookingNumber: trip.bookingNumber,
            containerNumber: trip.containerNumber,
            containerType: trip.containerType,
            terminal: trip.terminal,
            destinationCity: trip.destinationCity,
            destinationCountry: trip.destinationCountry,
            originalPlanningDate: toUtcDate(trip.planningDate),
            planningDate: toUtcDate(trip.planningDate),
            startTime: trip.startTime ? toUtcTime(trip.startTime) : null,
            endTime: trip.endTime ? toUtcTime(trip.endTime) : null,
            direction: trip.direction,
            parserMetadata: trip.parserMetadata,
          });

          written.push(stored);
        }

        return written;
      },
    );

    this.logger.log("Transport order imported", {
      tripIds: created.map((trip) => trip.id),
      tripGroupId: created[0]?.tripGroupId ?? null,
      pdfDocumentId: created[0]?.pdfDocumentId ?? null,
      tripCount: created.length,
    });

    return this.toResponses(created);
  }

  /**
   * Puts several Trips into one group, by hand.
   *
   * ── NO SHAPE RULES, BUT A PRICE ─────────────────────────────────────────────
   * An imported Combination comes from one PDF: two legs of one transport, one
   * collection and one delivery. A manual group is an operator saying "these
   * belong together", and the system holds no opinion about how many Trips that
   * is beyond two, which directions they carry, which days they fall on or which
   * statuses they hold. It does carry a price: every member is charged its own
   * Combination Surcharge exactly as a leg of an imported Combination is, and a
   * member that is already CLOSED is repriced as soon as it joins.
   *
   * Both kinds are the same row, because the schema has one: `trip_group` has
   * no columns beyond its identity, and adding a type would be inventing a
   * distinction nothing yet reads.
   * ────────────────────────────────────────────────────────────────────────────
   *
   * The whole operation is one transaction: the group and every assignment
   * commit together, so a rejected Trip leaves no empty group behind.
   */
  async createGroup(tripIds: readonly string[]): Promise<TripResponseDto[]> {
    if (tripIds.length < MINIMUM_TRIPS_PER_GROUP) {
      throw new TooFewTripsToGroupException(MINIMUM_TRIPS_PER_GROUP);
    }

    const { ungrouped, grouped } = await this.repository.runInTransaction(
      async (repository) => {
        const trips = await repository.findManyByIds(tripIds);

        this.assertAllTripsExist(tripIds, trips);
        this.assertNoneAlreadyGrouped(trips);

        const group = await repository.createTripGroup();

        await repository.assignToGroup(tripIds, group.id);

        /*
         * Grouping writes `tripGroupId` and nothing else. A TAR-nummer is not
         * copied onto the joining Trips — each keeps its own, stated or empty,
         * exactly as it was before the group existed.
         */

        // Re-read inside the transaction: the rows now carry the group, and the
        // response must show what was actually written rather than what was
        // asked for.
        return {
          ungrouped: trips,
          grouped: await repository.findManyByIds(tripIds),
        };
      },
    );

    this.logger.log("Trips grouped", {
      tripGroupId: grouped[0]?.tripGroupId ?? null,
      tripIds: grouped.map((trip) => trip.id),
      tripCount: grouped.length,
    });

    // After the commit, so the recalculation reads the group that now exists.
    const outcomes = await this.repriceRegroupedTrips(ungrouped, grouped);
    const responses = await this.toResponses(grouped);

    return responses.map((response) =>
      this.withOutcome(response, outcomes.get(response.id)),
    );
  }

  /**
   * Takes one Trip out of its group, leaving the group and the others alone.
   *
   * A group may be left with a single member, and that is deliberate: deleting
   * it automatically would be a second, hidden decision about data the operator
   * can still see and act on. An empty group is simply unreferenced.
   */
  async removeFromGroup(id: string): Promise<TripResponseDto> {
    const trip = await this.requireTrip(id);

    if (!trip.tripGroupId) {
      throw new TripNotInGroupException(id);
    }

    const tripGroupId = trip.tripGroupId;

    const { members, updated } = await this.repository.runInTransaction(
      async (repository) => ({
        // The whole group as it stood, read with the write, so the comparison
        // below describes exactly this change and no other.
        members: await repository.findManyByGroupId(tripGroupId),
        updated: await repository.update(id, { tripGroupId: null }),
      }),
    );

    this.logger.log("Trip removed from its group", {
      tripId: id,
      previousTripGroupId: tripGroupId,
    });

    const before = members.some((member) => member.id === id)
      ? members
      : [...members, trip];
    const after = before.map((member) => (member.id === id ? updated : member));

    // After the commit, so the recalculation reads the group without this Trip.
    const outcomes = await this.repriceRegroupedTrips(before, after);

    return this.withOutcome(await this.toResponse(updated), outcomes.get(id));
  }

  /**
   * Reprices the CLOSED Trips whose pricing a regrouping changed.
   *
   * ── WHY GROUPING IS A PRICING INPUT ─────────────────────────────────────
   * Group membership decides the Backload of every member, and the members
   * together decide which leg of a genuine Combination owes TAR. Grouping and
   * ungrouping write only `tripGroupId`, so without this a Trip closed BEFORE
   * it joined a group kept a price with no Backload, and a Trip taken OUT of
   * one kept its €50 — each until some unrelated edit happened to reprice it.
   *
   * ── WHICH TRIPS ─────────────────────────────────────────────────────────
   * The ones the pricing domain names, from its own rules and nothing here:
   * every Trip whose group changed — each member that joins, the member taken
   * out — and any Trip whose TAR leg changed with it. A member left behind
   * keeps its group and its Backload. Of those, only the CLOSED ones — an OPEN
   * Trip is priced when it closes, from whatever group it is in by then.
   *
   * ── WHEN ────────────────────────────────────────────────────────────────
   * After the group transaction has committed, never inside it: the Engine
   * reads the Trip and its group for itself, and from inside the transaction
   * it would still see the old membership. One call per Trip, because the
   * Engine prices one Trip at a time and a Combination has two legs.
   *
   * It never throws. The regrouping has happened, and a Trip that cannot be
   * priced answers with a reason code — the same contract as every other
   * recalculation.
   */
  private async repriceRegroupedTrips(
    before: readonly Trip[],
    after: readonly Trip[],
  ): Promise<Map<string, PricingRecalculationOutcome>> {
    const reclassified = new Set(
      this.recalculation.tripsAffectedByRegrouping(before, after),
    );
    // Each with its partner leg, and a pair named twice priced once.
    const outcomes = await this.recalculation.recalculateAll(
      after
        .filter((trip) => reclassified.has(trip.id) && trip.status === TripStatus.CLOSED)
        .map((trip) => trip.id),
    );

    if (reclassified.size > 0) {
      this.logger.log("Regrouping changed the pricing of Trips", {
        reclassifiedTripIds: [...reclassified],
        repricedTripIds: [...outcomes.keys()],
      });
    }

    return outcomes;
  }

  /**
   * A response carrying a recalculation's answer instead of what was read.
   *
   * On failure that means null and a reason rather than the figures the read
   * produced, which would describe the Trip before the change.
   */
  private withOutcome(
    response: TripResponseDto,
    outcome: PricingRecalculationOutcome | undefined,
  ): TripResponseDto {
    return outcome === undefined
      ? response
      : { ...response, pricing: outcome.pricing, reasonCode: outcome.reasonCode };
  }

  private assertAllTripsExist(
    requestedIds: readonly string[],
    found: readonly Trip[],
  ): void {
    const foundIds = new Set(found.map((trip) => trip.id));
    const missing = requestedIds.find((id) => !foundIds.has(id));

    if (missing) {
      throw new TripNotFoundException(missing);
    }
  }

  /**
   * Grouping never moves a Trip out of an existing group.
   *
   * Doing so silently would change the meaning of the group it left — a
   * Combination missing a leg is no longer a Combination. Unlinking is a
   * separate, deliberate action.
   */
  private assertNoneAlreadyGrouped(trips: readonly Trip[]): void {
    const grouped = trips.find((trip) => trip.tripGroupId !== null);

    if (grouped) {
      throw new TripAlreadyGroupedException(
        grouped.id,
        grouped.tripGroupId as string,
      );
    }
  }

  /**
   * Soft delete. The row is never removed, so history, exports and pricing keep
   * resolving it — including the pricing snapshot of a Trip deleted from
   * CLOSED, which is left exactly as it was.
   *
   * Which statuses may be deleted from is `DELETABLE_FROM_STATUSES`, and the
   * cost of allowing more than one is stated there: restore returns every Trip
   * to OPEN, because the status it held before deletion is recorded nowhere.
   * A Trip deleted from CLOSED therefore comes back OPEN, and closing it again
   * is one step.
   */
  async softDelete(id: string): Promise<TripResponseDto> {
    const trip = await this.requireTrip(id);

    if (trip.status === TripStatus.DELETED) {
      return this.toResponse(trip);
    }

    if (!DELETABLE_FROM_STATUSES.includes(trip.status)) {
      throw new TripNotDeletableException(
        id,
        trip.status,
        DELETABLE_FROM_STATUSES,
      );
    }

    const deleted = await this.repository.setStatus(id, TripStatus.DELETED);

    this.logger.log("Trip deleted", { tripId: id, fromStatus: trip.status });

    await this.repricePartnersAfterStatusChange(deleted, trip.status);

    return this.toResponse(deleted);
  }

  /**
   * Brings a deleted Trip back to OPEN.
   *
   * A deleted Trip releases its booking number and its Vehicle slot, so both
   * may have been taken in the meantime and are re-checked before the Trip
   * reclaims them.
   */
  async restore(id: string): Promise<TripResponseDto> {
    const trip = await this.requireTrip(id);

    if (trip.status !== TripStatus.DELETED) {
      throw new TripNotDeletedException(id, trip.status);
    }

    const restored = await this.repository.runInTransaction(
      async (repository) => {
        await this.assertReclaimable(repository, trip);

        return repository.setStatus(id, RESTORED_STATUS);
      },
    );

    this.logger.log("Trip restored", {
      tripId: id,
      toStatus: restored.status,
    });

    await this.repricePartnersAfterStatusChange(restored, trip.status);

    return this.toResponse(restored);
  }

  /**
   * A Trip cancelled, deleted, reopened or restored may leave or rejoin a
   * pricing pair; its CLOSED partners are repriced — see
   * `repriceAfterPartnerStatusChange`.
   */
  private async repricePartnersAfterStatusChange(
    changed: Trip,
    previousStatus: TripStatus,
  ): Promise<void> {
    await repriceAfterPartnerStatusChange(
      changed,
      previousStatus,
      this.recalculation,
      (tripGroupId) => this.repository.findManyByGroupId(tripGroupId),
      this.logger,
    );
    // Cancelled or deleted, it no longer holds its TAR: see `tar-charge-release.ts`.
    await repriceAfterTarChargeReleased(
      changed.id,
      { ...changed, status: previousStatus },
      changed,
      this.recalculation,
      this.logger,
    );
  }

  private async requireTrip(id: string): Promise<Trip> {
    const trip = await this.repository.findById(id);

    if (!trip) {
      throw new TripNotFoundException(id);
    }

    return trip;
  }

  private async assertPdfDocumentExists(pdfDocumentId: string): Promise<void> {
    if (!(await this.repository.pdfDocumentExists(pdfDocumentId))) {
      throw new UnknownPdfDocumentException(pdfDocumentId);
    }
  }

  /**
   * A Trip may only be assigned to an active Vehicle or Driver.
   *
   * Existence is delegated to the owning service, which reuses its lookup and
   * its 404 instead of duplicating either here. Null means "unassign", which is
   * always allowed.
   */
  private async assertAssignable(
    subject: AssignmentSubject,
    subjectId: string | null | undefined,
  ): Promise<void> {
    if (!subjectId) {
      return;
    }

    const assignee =
      subject === "vehicle"
        ? await this.vehicleService.findById(subjectId)
        : await this.driverService.findById(subjectId);

    if (!assignee.isActive) {
      this.logger.warn("Rejected assignment of an inactive subject", {
        subject,
        subjectId,
      });

      throw new InactiveAssignmentException(subject, subjectId);
    }
  }

  /**
   * A booking number identifies one Trip, and each Trip carries its own.
   *
   * This includes the two Trips of a Combination: the real documents give the
   * outbound and return legs DIFFERENT booking numbers, and they are linked to
   * each other through their shared TripGroup, never through their booking
   * number. So uniqueness applies to every Trip independently, with no
   * exception carved out for a Combination.
   *
   * The database index is deliberately non-unique all the same, because a
   * DELETED Trip does not hold its booking number: soft delete is the
   * documented remedy for a Trip created in error, and it would be no remedy if
   * the booking could never be re-entered. `trip_identity_key` expresses the
   * same rule in the database — partial, and `NULLS NOT DISTINCT` so an absent
   * container number counts as a value — but the check stays here so a clash is
   * a domain refusal rather than a constraint violation surfacing as a 500.
   */
  /**
   * Refuses an edit that would make this Trip a duplicate (owner, 19 October
   * 2026). Asked only when the booking, the container or the planning date
   * changes, and only of a Trip that has a booking number:
   *
   *   * the identity — booking, container, ORIGINAL date — must stay free, as
   *     `trip_identity_key` demands; checked here so a clash is a domain
   *     refusal rather than a constraint violation;
   *   * and no other Trip may hold the same booking and container on the
   *     planning day the edit leaves this Trip on.
   *
   * An absent container is a value in both checks, never a reason to skip.
   * The Trip itself is excluded, and DELETED Trips hold nothing.
   */
  private async assertNotDuplicateAfterEdit(existing: Trip, dto: UpdateTripDto): Promise<void> {
    const bookingNumber = dto.bookingNumber ?? existing.bookingNumber;
    const containerNumber =
      dto.containerNumber === undefined ? existing.containerNumber : toContainerIdentity(dto.containerNumber);
    const planningDate = dto.planningDate === undefined ? existing.planningDate : toUtcDate(dto.planningDate);
    const changesUniqueness =
      bookingNumber !== existing.bookingNumber ||
      containerNumber !== existing.containerNumber ||
      planningDate?.getTime() !== existing.planningDate?.getTime();

    if (!changesUniqueness || bookingNumber === null) {
      return;
    }

    const holder =
      (await this.repository.findByIdentity({
        identity: { bookingNumber, containerNumber, originalPlanningDate: existing.originalPlanningDate },
        statuses: BOOKING_NUMBER_HOLDING_STATUSES,
        excludeTripId: existing.id,
      })) ??
      (await this.repository.findByBookingOnPlanningDate({
        bookingNumber,
        containerNumber,
        planningDate,
        statuses: BOOKING_NUMBER_HOLDING_STATUSES,
        excludeTripId: existing.id,
      }));

    if (holder) {
      this.logger.warn("Rejected an edit that would duplicate a Trip", {
        tripId: existing.id,
        conflictingTripId: holder.id,
      });

      throw new DuplicateTripOnEditException(bookingNumber, containerNumber);
    }
  }

  private async assertIdentityFree(
    repository: TripRepository,
    identity: TripIdentity,
    excludeTripId?: string,
  ): Promise<void> {
    const holder = await repository.findByIdentity({
      identity,
      statuses: BOOKING_NUMBER_HOLDING_STATUSES,
      excludeTripId,
    });

    if (holder) {
      this.logger.warn("Rejected duplicate Trip identity", {
        tripId: excludeTripId,
        conflictingTripId: holder.id,
      });

      throw new DuplicateBookingNumberException(
        identity.bookingNumber,
        holder.id,
        identity.containerNumber,
      );
    }
  }

  /*
   * ── THERE IS DELIBERATELY NO VEHICLE-OVERLAP RULE ─────────────────────────
   * A Vehicle used to be refused when another Trip already occupied its
   * planned interval. That rule is gone, by an explicit decision of the
   * business: real planning legitimately overlaps — a truck is re-planned
   * mid-shift, two legs are entered before their times are settled, an
   * administrator is correcting history — and a refusal at the moment of
   * saving forced the planner to fight the system rather than plan with it.
   *
   * Deciding whether an overlap is intentional is the planner's job, not this
   * service's. Nothing else about assignment was relaxed: the Vehicle must
   * exist and be active, and every other Trip rule still applies.
   * ──────────────────────────────────────────────────────────────────────────
   */

  /**
   * Re-acquires the identity a Trip gave up.
   *
   * Only the identity: a Vehicle is no longer exclusive to one interval, so a
   * restored Trip cannot be refused on the grounds that its truck has since
   * been planned elsewhere.
   *
   * The whole identity, not the booking number alone — another Trip may have
   * been created for the SAME booking with a different container while this one
   * was deleted, and that one is not in the way.
   */
  private async assertReclaimable(
    repository: TripRepository,
    trip: Trip,
  ): Promise<void> {
    // A Trip with no booking number has no identity to re-acquire. Uniqueness
    // applies to the booking numbers that exist, and absence is not a value
    // that can collide.
    if (trip.bookingNumber === null) {
      return;
    }

    await this.assertIdentityFree(
      repository,
      {
        bookingNumber: trip.bookingNumber,
        containerNumber: trip.containerNumber,
        // The identity this Trip is reclaiming is the whole one it already
        // holds, date included — it is being restored, not re-dated.
        originalPlanningDate: trip.originalPlanningDate,
      },
      trip.id,
    );
  }

  /**
   * A waiting-time window is both times or neither.
   *
   * It cannot be a DTO decorator: `@IsOptional()` skips every validator on a
   * property that was not sent, which is precisely the case here — a start on
   * its own, with the end absent. So the rule lives where it can see both.
   *
   * The next-day flag belongs to the window and is accepted only beside two
   * times: on its own, or beside a removal, there is nothing for it to mean.
   */
  private assertWaitingWindowIsComplete(dto: UpdateTripDto): void {
    const sent = [dto.waitingTimeStart, dto.waitingTimeEnd].filter(
      (value) => value !== undefined,
    );

    if (sent.length === 0) {
      if (dto.waitingTimeEndsNextDay !== undefined) {
        throw new IncompleteWaitingWindowException();
      }

      return;
    }

    const isComplete =
      sent.length === 2 &&
      (sent.every((value) => value === null) ||
        sent.every((value) => value !== null));

    if (!isComplete) {
      throw new IncompleteWaitingWindowException();
    }
  }

  private assertTransitionAllowed(from: TripStatus, to: TripStatus): void {
    if (!canTransition(from, to)) {
      this.logger.warn("Rejected invalid Trip status transition", {
        fromStatus: from,
        toStatus: to,
      });

      throw new InvalidTripStatusTransitionException(
        from,
        to,
        allowedTransitionsFrom(from),
      );
    }
  }

  /**
   * Maps the DTO onto Prisma's update input.
   *
   * Fields the caller omitted stay `undefined`, which Prisma reads as "leave
   * alone", while an explicit null clears the column — exactly PATCH semantics.
   */
  /**
   * The update, plus the driver the Trip keeps when its vehicle or date moves.
   *
   * An explicit driver in the request — a choice or a clear — always wins and
   * nothing is pinned. Otherwise a Trip storing no driver keeps the one it
   * showed until now (`TripDriverPinningService`), stored by compare-and-set
   * in the same transaction so a concurrent choice is never replaced.
   */
  private async writeUpdate(existing: Trip, dto: UpdateTripDto): Promise<Trip> {
    if (this.changesTruckOnly(existing, dto)) {
      return this.writeTruckChange(existing, dto);
    }

    const pinnedDriverId =
      dto.driverId === undefined
        ? await this.driverPinning.driverToPin(existing, {
            vehicleId: dto.vehicleId === undefined ? existing.vehicleId : dto.vehicleId,
            planningDate:
              dto.planningDate === undefined
                ? existing.planningDate
                : toUtcDate(dto.planningDate),
            driverId: existing.driverId,
          })
        : undefined;

    if (pinnedDriverId === undefined) {
      return this.repository.update(existing.id, this.toUpdateData(dto));
    }

    return this.repository.runTripWriteTransaction(async ({ trips }) => {
      const updated = await trips.update(existing.id, this.toUpdateData(dto));

      if (!(await trips.pinDriver(existing.id, pinnedDriverId))) {
        return updated;
      }

      this.logger.log("Driver kept through a vehicle or date change", {
        tripId: existing.id,
        driverId: pinnedDriverId,
      });

      return { ...updated, driverId: pinnedDriverId };
    });
  }

  /**
   * Whether this update is an explicit change of the Trip's truck that names
   * no driver of its own. A driver sent along — chosen or cleared — wins, as
   * on every update.
   */
  private changesTruckOnly(existing: Trip, dto: UpdateTripDto): boolean {
    return (
      dto.vehicleId !== undefined &&
      dto.vehicleId !== existing.vehicleId &&
      dto.driverId === undefined
    );
  }

  /**
   * ── ANOTHER TRUCK, CHOSEN ON THE TRIP (owner's rule, 14 October 2026) ─────
   * The driver is RE-DETERMINED: whoever is assigned to the new truck on the
   * Trip's planning date (the new date, when the same request moves it), or
   * nobody — never the old truck's driver merely because it was stored.
   *
   * Narrow on purpose. Only this explicit action re-determines; a date change,
   * a document, and a change of the truck's assignment on the fleet page all
   * keep the Trip's driver (`TripDriverPinningService`).
   *
   * The driver is looked up BEFORE anything is written, and the truck and the
   * driver go in ONE statement: a failed lookup writes nothing, so the Trip can
   * never hold the new truck with the old truck's driver.
   */
  private async writeTruckChange(existing: Trip, dto: UpdateTripDto): Promise<Trip> {
    const planningDate =
      dto.planningDate === undefined ? existing.planningDate : toUtcDate(dto.planningDate);
    const driverId = await this.driverPinning.driverOn(dto.vehicleId ?? null, planningDate);

    const updated = await this.repository.update(existing.id, {
      ...this.toUpdateData(dto),
      driverId,
    });

    this.logger.log("Driver re-determined by a change of truck", {
      tripId: existing.id,
      fromVehicleId: existing.vehicleId,
      toVehicleId: updated.vehicleId,
      fromDriverId: existing.driverId,
      toDriverId: driverId,
    });

    return updated;
  }

  private toUpdateData(dto: UpdateTripDto): Prisma.TripUncheckedUpdateInput {
    return {
      bookingNumber: dto.bookingNumber,
      containerNumber:
        dto.containerNumber === undefined
          ? undefined
          : toContainerIdentity(dto.containerNumber),
      planningDate:
        dto.planningDate === undefined
          ? undefined
          : toUtcDate(dto.planningDate),
      vehicleId: dto.vehicleId,
      driverId: dto.driverId,
      distanceKm: dto.distanceKm,
      executionDatetime:
        dto.executionDatetime === undefined
          ? undefined
          : toNullableDateTime(dto.executionDatetime),
      /*
       * Passed straight through, `undefined` included: an omitted field leaves
       * the column alone, an explicit null clears it, and the DTO has already
       * turned whitespace-only into null.
       */
      tarNummer: dto.tarNummer,
      internalNotes: dto.internalNotes,
      /*
       * Both times, or both cleared, or neither mentioned — and the duration
       * follows from them. `waitingTimeMinutes` is not accepted from a caller
       * at all, which is what keeps the money and its evidence in step.
       */
      ...toWaitingTimeWrite(
        dto.waitingTimeStart === undefined
          ? undefined
          : toNullableTime(dto.waitingTimeStart),
        dto.waitingTimeEnd === undefined
          ? undefined
          : toNullableTime(dto.waitingTimeEnd),
        dto.waitingTimeEndsNextDay,
      ),
      terminal: dto.terminal,
      destinationCity: dto.destinationCity,
      destinationCountry: dto.destinationCountry,
      startTime:
        dto.startTime === undefined ? undefined : toNullableTime(dto.startTime),
      endTime:
        dto.endTime === undefined ? undefined : toNullableTime(dto.endTime),
      isLooseTrip: dto.isLooseTrip,
    };
  }
}

/**
 * The waiting-time columns for a Trip being created.
 *
 * The window wins when both times are given, because the duration then follows
 * from them. With no window the supplied duration is stored on its own — which
 * is how a Trip imported from a document, or entered before the two times were
 * recorded, legitimately looks.
 */
function toWaitingTimeOnCreate(dto: CreateTripDto): {
  waitingTimeStart: Date | null;
  waitingTimeEnd: Date | null;
  waitingTimeEndsNextDay: boolean;
  waitingTimeMinutes: number | null;
} {
  const window = toWaitingTimeWrite(
    dto.waitingTimeStart === undefined
      ? undefined
      : toNullableTime(dto.waitingTimeStart),
    dto.waitingTimeEnd === undefined
      ? undefined
      : toNullableTime(dto.waitingTimeEnd),
    dto.waitingTimeEndsNextDay,
  );

  return {
    waitingTimeStart: window.waitingTimeStart ?? null,
    waitingTimeEnd: window.waitingTimeEnd ?? null,
    waitingTimeEndsNextDay: window.waitingTimeEndsNextDay ?? false,
    waitingTimeMinutes:
      window.waitingTimeMinutes ?? dto.waitingTimeMinutes ?? null,
  };
}

function toNullableDate(value: string | null | undefined): Date | null {
  return value ? toUtcDate(value) : null;
}

function toNullableTime(value: string | null | undefined): Date | null {
  return value ? toUtcTime(value) : null;
}

function toNullableDateTime(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}
