import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { AppLoggerService } from "../../logger/app-logger.service";
import { pricingRoadOf } from "../../pricing-engine/combination-over-st";
import { PricingComponentCode } from "../../pricing-engine/pricing-line";
import { RouteCostService } from "../../route-costs/route-cost.service";
import { matchRoad } from "../../route-pricing/route-matcher";
import { RoutePricingService } from "../../route-pricing/route-pricing.service";
import type { RoutePricingResponseDto } from "../../route-pricing/dto/route-pricing-response.dto";
import {
  EffectivePricingService,
  type CurrentTripPricing,
} from "../../trip-pricing/effective-pricing.service";
import { TripReadService, type TripReadView } from "../../trips/trip-read.service";
import {
  REVIEW_REASONS,
  TranoOnlyHandling,
  combinationDecision,
  reviewDecision,
  settlePair,
  type PairVerdict,
  type SingleRoutePrices,
  type TranoOnlyDecision,
} from "./trano-only-combination";

/** One Trip whose own line marks no Combination although the Trip is grouped. */
export interface TranoOnlyTrip {
  readonly tripId: string;
  readonly tripGroupId: string;
  readonly reliable: boolean;
}

/** One Trip of the invoice, as the group read it, and its pair's verdict. */
interface SettledTrip {
  readonly trip: TripReadView | null;
  readonly verdict: PairVerdict;
}

/** The invoice as the pair rule reads it, beyond the Trips it decides about. */
export interface TranoOnlyInvoice {
  readonly trips: readonly TranoOnlyTrip[];
  /** The stored pricing of every Trip charged on this invoice. */
  readonly pricingByTrip: ReadonlyMap<string, CurrentTripPricing>;
  /** Trips charged on a line of this invoice that the Excel marks as a Combination. */
  readonly excelCombinationTripIds: ReadonlySet<string>;
}

/**
 * Decides, for every Trip of the invoice that is a Combination only in Trano,
 * which path its lines take — see `trano-only-combination.ts`.
 *
 * ── READS, AND NOTHING ELSE ─────────────────────────────────────────────────
 * The group as pricing reads it (`TripReadService`), a partner's stored price
 * when the partner is not on this invoice (`EffectivePricingService`), the
 * ordinary route configurations and their route costs. Nothing is priced,
 * stored or changed: an ordinary route's Tarief, Toll and Tunnel are read from
 * the configuration exactly as the Engine reads them for an ungrouped Trip —
 * the one matched road, its base price, its active TOLL and TUNNEL costs.
 *
 * ── ONLY THIS INVOICE'S TRIPS ARE DECIDED ABOUT ─────────────────────────────
 * A partner from another week is read to choose the path, never decided about
 * itself: a decision exists only for a Trip charged on this document, so only
 * its lines can be written.
 *
 * One read per group concerned, one for the partners' prices, one for the
 * ordinary routes, one per ordinary road matched — never per invoice line.
 */
@Injectable()
export class TranoOnlyCombinationService {
  constructor(
    private readonly tripReads: TripReadService,
    private readonly effectivePricing: EffectivePricingService,
    private readonly routePricing: RoutePricingService,
    private readonly routeCosts: RouteCostService,
    private readonly logger: AppLoggerService,
  ) {
    this.logger.setContext(TranoOnlyCombinationService.name);
  }

  async decide(invoice: TranoOnlyInvoice): Promise<ReadonlyMap<string, TranoOnlyDecision>> {
    if (invoice.trips.length === 0) {
      return new Map();
    }

    const membersByGroup = await this.readGroups(invoice.trips);
    const verdicts = new Map(
      invoice.trips.map((each) => [each.tripId, this.settle(each, membersByGroup, invoice)] as const),
    );
    const partnerPricing = await this.readPartnerPricing(verdicts, invoice.pricingByTrip);
    const pricingOf = (tripId: string) => invoice.pricingByTrip.get(tripId) ?? partnerPricing.get(tripId) ?? null;
    const decisions = new Map<string, TranoOnlyDecision>();
    let ordinaryRoutes: RoutePricingResponseDto[] | null = null;

    for (const [tripId, { trip, verdict }] of verdicts) {
      if (verdict.kind === "REVIEW") {
        decisions.set(tripId, reviewDecision(verdict.reason));
      } else if (verdict.kind === "DIFFERENT_DAYS") {
        decisions.set(tripId, combinationDecision(pricingOf(tripId), pricingOf(verdict.partnerTripId), verdict.partnerTripId));
      } else {
        ordinaryRoutes ??= await this.routePricing.findAllOrdinary();
        decisions.set(tripId, await this.singleRouteDecision(trip!, verdict.partnerTripId, ordinaryRoutes));
      }
    }

    this.report(decisions);

    return decisions;
  }

  private settle(
    own: TranoOnlyTrip,
    membersByGroup: ReadonlyMap<string, readonly TripReadView[]>,
    invoice: TranoOnlyInvoice,
  ): SettledTrip {
    const members = membersByGroup.get(own.tripGroupId) ?? [];
    const trip = members.find((member) => member.id === own.tripId) ?? null;
    const verdict: PairVerdict =
      trip === null
        ? { kind: "REVIEW", reason: REVIEW_REASONS.NO_PARTNER }
        : settlePair(trip, members, {
            ownPriceReliable: own.reliable,
            isExcelCombination: (tripId) => invoice.excelCombinationTripIds.has(tripId),
          });

    return { trip, verdict };
  }

  /** The stored price of every partner on a different day that is not on this invoice. */
  private async readPartnerPricing(
    verdicts: ReadonlyMap<string, SettledTrip>,
    pricingByTrip: ReadonlyMap<string, CurrentTripPricing>,
  ): Promise<ReadonlyMap<string, CurrentTripPricing>> {
    const unread = [...verdicts.values()].flatMap(({ verdict }) =>
      verdict.kind === "DIFFERENT_DAYS" && !pricingByTrip.has(verdict.partnerTripId) ? [verdict.partnerTripId] : [],
    );

    return unread.length === 0 ? new Map() : this.effectivePricing.findForTrips([...new Set(unread)]);
  }

  /** This Trip's ordinary route; the partner's lines are not this document's to price. */
  private async singleRouteDecision(
    trip: TripReadView,
    partnerTripId: string,
    ordinaryRoutes: readonly RoutePricingResponseDto[],
  ): Promise<TranoOnlyDecision> {
    const prices = await this.singleRoutePrices(trip, ordinaryRoutes);

    return prices === null
      ? reviewDecision(REVIEW_REASONS.NO_SINGLE_ROUTE)
      : { handling: TranoOnlyHandling.SINGLE_ROUTE_PRICES, partnerTripId, prices };
  }

  /**
   * The ordinary route of one Trip, matched as the Engine matches an ungrouped
   * Trip (`selectOrdinaryRoute`): its road, every ordinary configuration, and
   * exactly one match — several are never chosen between.
   */
  private async singleRoutePrices(
    trip: TripReadView,
    ordinaryRoutes: readonly RoutePricingResponseDto[],
  ): Promise<SingleRoutePrices | null> {
    const road = pricingRoadOf(trip);
    const match = road === null ? null : matchRoad(road, ordinaryRoutes);
    const route = match?.matches.length === 1 ? match.matches[0] : null;

    if (route === null) {
      this.logger.warn("No single ordinary route for a Combination only in Trano", {
        tripId: trip.id,
        candidates: match?.matches.length ?? 0,
      });

      return null;
    }

    const costs = await this.routeCosts.findActiveForRoute(route.departure, route.destination);
    const costOf = (code: string) =>
      new Prisma.Decimal(costs.find((cost) => cost.pricingComponent.code === code)?.amount ?? 0);

    return {
      routePricingId: route.id,
      tarief: new Prisma.Decimal(route.basePrice),
      tol: costOf(PricingComponentCode.TOLL),
      tunnel: costOf(PricingComponentCode.TUNNEL),
    };
  }

  private async readGroups(trips: readonly TranoOnlyTrip[]): Promise<Map<string, TripReadView[]>> {
    const groupIds = [...new Set(trips.map((trip) => trip.tripGroupId))];
    const groups = await Promise.all(groupIds.map((groupId) => this.tripReads.findByGroupId(groupId)));

    return new Map(groupIds.map((groupId, index) => [groupId, groups[index]]));
  }

  /** Which path each Trip took; identifiers and reasons, never an amount. */
  private report(decisions: ReadonlyMap<string, TranoOnlyDecision>): void {
    for (const [tripId, decision] of decisions) {
      this.logger.log("Combination only in Trano: invoice handling decided", {
        tripId,
        handling: decision.handling,
        ...(decision.handling === TranoOnlyHandling.REVIEW
          ? { reason: decision.reason }
          : { partnerTripId: decision.partnerTripId }),
      });
    }
  }
}
