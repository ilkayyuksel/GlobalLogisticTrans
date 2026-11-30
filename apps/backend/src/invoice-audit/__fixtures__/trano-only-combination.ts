import type { Trip } from "@prisma/client";

import { toIsoDate } from "../../common/dates";
import type { AppLoggerService } from "../../logger/app-logger.service";
import type { RouteCostService } from "../../route-costs/route-cost.service";
import type { RoutePricingService } from "../../route-pricing/route-pricing.service";
import type { EffectivePricingService } from "../../trip-pricing/effective-pricing.service";
import type { TripReadService, TripReadView } from "../../trips/trip-read.service";
import { TranoOnlyCombinationService } from "../pricing/trano-only-combination.service";

/** An ordinary route configuration, as `findAllOrdinary` answers it. */
export interface OrdinaryRouteFixture {
  readonly id: string;
  readonly departure: string;
  readonly destination: string;
  readonly basePrice: string;
  /** Its active TOLL and TUNNEL costs, when it has them. */
  readonly toll?: string;
  readonly tunnel?: string;
}

/**
 * The reads a Combination only in Trano is decided on, doubled: the group as
 * pricing reads it, the ordinary routes and their costs. By default no group
 * holds anyone and no ordinary route exists — every such Trip is REVIEW.
 *
 * Each double records its calls and exposes nothing that writes: a read-only
 * collaborator is all the service is given.
 */
export interface CombinationReadsDouble {
  readonly findByGroupId: jest.Mock<Promise<TripReadView[]>, [string]>;
  readonly findAllOrdinary: jest.Mock<Promise<unknown[]>, []>;
  readonly findActiveForRoute: jest.Mock<Promise<unknown[]>, [string, string]>;
}

export function combinationReads(
  groupMembers: (groupId: string) => readonly Trip[] = () => [],
  ordinaryRoutes: () => readonly OrdinaryRouteFixture[] = () => [],
): CombinationReadsDouble {
  const routeOf = (departure: string, destination: string) =>
    ordinaryRoutes().find((route) => route.departure === departure && route.destination === destination);

  return {
    findByGroupId: jest.fn(async (groupId: string) => groupMembers(groupId).map(toTripReadView)),
    findAllOrdinary: jest.fn(async () =>
      ordinaryRoutes().map((route) => ({ ...route, routeName: `${route.departure} - ${route.destination}`, combinationGroupId: null })),
    ),
    findActiveForRoute: jest.fn(async (departure: string, destination: string) => {
      const route = routeOf(departure, destination);
      const cost = (code: string, amount: string | undefined) =>
        amount === undefined ? [] : [{ id: `${code}-${route!.id}`, pricingComponent: { code }, amount }];

      return route === undefined ? [] : [...cost("TOLL", route.toll), ...cost("TUNNEL", route.tunnel)];
    }),
  };
}

/** The service over the reads, and the same stored pricing the check itself reads. */
export function tranoOnlyCombinations(
  reads: CombinationReadsDouble,
  effectivePricing: EffectivePricingService,
  logger: AppLoggerService,
): TranoOnlyCombinationService {
  return new TranoOnlyCombinationService(
    { findByGroupId: reads.findByGroupId } as unknown as TripReadService,
    effectivePricing,
    { findAllOrdinary: reads.findAllOrdinary } as unknown as RoutePricingService,
    { findActiveForRoute: reads.findActiveForRoute } as unknown as RouteCostService,
    logger,
  );
}

/** A stored Trip as `TripReadService` reads it — the same conversions. */
export function toTripReadView(trip: Trip): TripReadView {
  return {
    id: trip.id,
    bookingNumber: trip.bookingNumber,
    status: trip.status,
    direction: trip.direction,
    terminal: trip.terminal,
    destinationCity: trip.destinationCity,
    planningDate: trip.planningDate === null ? null : toIsoDate(trip.planningDate),
    distanceKm: trip.distanceKm === null ? null : trip.distanceKm.toFixed(2),
    waitingTimeMinutes: trip.waitingTimeMinutes,
    tarNummer: trip.tarNummer,
    tripGroupId: trip.tripGroupId,
    pdfDocumentId: trip.pdfDocumentId,
    manualRoutePricingId: null,
  };
}
