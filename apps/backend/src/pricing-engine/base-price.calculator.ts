import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { MONEY_DECIMAL_PLACES } from "../common/dto/money";
import { AppLoggerService } from "../logger/app-logger.service";
import {
  PricingCalculationContext,
  PricingRouteIdentity,
} from "./pricing-calculation-context";
import {
  PricingCalculationStep,
  PricingComponentCode,
  PricingLine,
} from "./pricing-line";
import { overStLine, overStSurchargeLine } from "./combination-over-st";

/** pricing_rules.md numbers the Base Route Price first in the sequence. */
export const BASE_PRICE_CALCULATION_ORDER = 1;

/**
 * Commercial rounding, applied once per line.
 *
 * A configured route price is stored with two decimals already, and
 * `trip_pricing_item.amount` is NUMERIC(12,2). Rounding here rather than
 * leaving it to the database keeps the amount the Engine produced identical to
 * the amount that gets stored, whatever the configuration holds.
 *
 * Half-up is the convention an invoice reader expects; no source document
 * specifies a rule, so this is a decision rather than a transcription.
 */
const MONEY_ROUNDING = Prisma.Decimal.ROUND_HALF_UP;

/**
 * Calculates the Base Price — step 1 of the pricing sequence.
 *
 * Every Trip begins with exactly one Base Price: the price of the configured
 * route matched for it — an ordinary route, or its leg of a Combination.
 * Route-based pricing is the only pricing (owner, November 2026); there is no
 * distance-based price and no fallback to one.
 *
 * The calculator is pure: it reads the validated context and returns a line.
 * It performs no lookup, no validation and no write — the context is already
 * guaranteed complete by the time a step runs, which is what lets a step be a
 * formula and nothing else.
 *
 * All arithmetic is Decimal. Not one JavaScript number takes part.
 *
 * Amounts are never logged.
 */
@Injectable()
export class BasePriceCalculator implements PricingCalculationStep {
  constructor(private readonly logger: AppLoggerService) {
    this.logger.setContext(BasePriceCalculator.name);
  }

  calculate(context: PricingCalculationContext): PricingLine[] {
    this.logger.log("Base price calculation started", {
      tripId: context.tripId,
      routePricingId: context.baseSource.routePricingId,
    });

    const line = this.fromConfiguredRoute(context.baseSource, context.route);

    // The leg of a Combination on the later day adds Over ST's Tarief,
    // and the fixed Over ST surcharge once — see `combination-over-st.ts`.
    const overSt = [
      ...overStLine(
        PricingComponentCode.BASE_PRICE,
        context.overSt?.tarief,
        line.calculationOrder,
      ),
      ...overStSurchargeLine(
        context.overSt,
        context.rules.overStSurcharge,
        line.calculationOrder,
      ),
    ];

    this.logger.log("Base price calculation completed", {
      tripId: context.tripId,
      calculationOrder: line.calculationOrder,
      hasOverSt: overSt.length > 0,
    });

    return [line, ...overSt];
  }

  /**
   * The configured price of the route IS the base price.
   *
   * No arithmetic at all, so the configured amount reaches the breakdown
   * untouched. Quantity and unit price stay null — a flat route price is not
   * charged per unit of anything.
   *
   * The description names the road the Trip drives, as the Trip spells it. The
   * configuration that priced it may be spelled differently — a difference in
   * letter case, or a trusted typo — and the snapshot records which one it was
   * (`route_pricing_id`, `route_match`).
   */
  private fromConfiguredRoute(
    baseSource: PricingCalculationContext["baseSource"],
    route: PricingRouteIdentity,
  ): PricingLine {
    return {
      component: PricingComponentCode.BASE_PRICE,
      description: this.describeRoute(route),
      amount: this.toStorableAmount(new Prisma.Decimal(baseSource.basePrice)),
      calculationOrder: BASE_PRICE_CALCULATION_ORDER,
      quantity: null,
      unitPrice: null,
      customPropertyId: null,
    };
  }

  /**
   * Names the route on the breakdown line.
   *
   * `departure` is nullable because `trip.terminal` is, so the destination
   * alone is named rather than printing an empty half of the route.
   */
  private describeRoute(route: PricingRouteIdentity): string {
    return route.departure === null
      ? route.destination
      : `${route.departure} - ${route.destination}`;
  }

  /** Reduces an exact result to the precision the amount column can hold. */
  private toStorableAmount(amount: Prisma.Decimal): Prisma.Decimal {
    return amount.toDecimalPlaces(MONEY_DECIMAL_PLACES, MONEY_ROUNDING);
  }
}
