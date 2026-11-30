import { Prisma, TripStatus } from "@prisma/client";

import { AppLoggerService } from "../logger/app-logger.service";
import {
  BASE_PRICE_CALCULATION_ORDER,
  BasePriceCalculator,
} from "./base-price.calculator";
import {
  PricingBaseSource,
  PricingCalculationContext,
  PricingRouteIdentity,
} from "./pricing-calculation-context";
import { PricingComponentCode } from "./pricing-line";

const TRIP_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

function buildContext(
  baseSource: PricingBaseSource,
  route: PricingRouteIdentity = {
    departure: "Antwerp",
    destination: "Rotterdam",
  },
): PricingCalculationContext {
  return {
    tripId: TRIP_ID,
    bookingNumber: "BK-2026-0042",
    tripStatus: TripStatus.CLOSED,
    planningDate: "2026-08-17",
    isCombination: false,
    waitingTimeMinutes: 0,
    route,
    routeMatch: { routePricingId: "route-1", method: "EXACT", combinationRouteGroupId: null, combinationMatch: null, selection: "AUTOMATIC", legs: [] },
    baseSource,
    rules: {
      fuelPercentage: "15",
      combinationSurcharge: "75",
      overStSurcharge: "70.00",
      automaticCustomPropertyId: "property-tar",
      waitingTimeFreeMinutes: 60,
      waitingTimeThresholdMinutes: 0,
      waitingTimeBlockMinutes: 30,
    waitingTimeBlockPrice: "25.00",
    ruleVersion: "2026.1",
    },
    assignedCustomProperties: [],
    routeCosts: [],
    overSt: null,
    costConfirmation: null,
    existingSnapshot: null,
    preparedAt: new Date("2026-08-17T09:00:00.000Z"),
  };
}

function routeSource(basePrice: string): PricingBaseSource {
  return {
    routePricingId: "route-1",
    basePrice,
  };
}

describe("BasePriceCalculator", () => {
  let logger: { setContext: jest.Mock; log: jest.Mock; warn: jest.Mock };
  let calculator: BasePriceCalculator;

  beforeEach(() => {
    logger = { setContext: jest.fn(), log: jest.fn(), warn: jest.fn() };
    calculator = new BasePriceCalculator(logger as unknown as AppLoggerService);
  });

  describe("route-based pricing", () => {
    it("uses the configured route price as the base price", () => {
      const [line] = calculator.calculate(buildContext(routeSource("380.00")));

      expect(line.amount.toFixed(2)).toBe("380.00");
    });

    it("classifies the line with the catalog's BASE_PRICE code", () => {
      const [line] = calculator.calculate(buildContext(routeSource("380.00")));

      expect(line.component).toBe(PricingComponentCode.BASE_PRICE);
    });

    it("names the route in the description", () => {
      const [line] = calculator.calculate(buildContext(routeSource("380.00")));

      expect(line.description).toBe("Antwerp - Rotterdam");
    });

    it("leaves quantity and unit price null, because the price is flat", () => {
      const [line] = calculator.calculate(buildContext(routeSource("380.00")));

      expect(line.quantity).toBeNull();
      expect(line.unitPrice).toBeNull();
    });

    it("passes the configured amount through untouched", () => {
      // No arithmetic at all: the configured price reaches the breakdown as-is.
      const [line] = calculator.calculate(buildContext(routeSource("1234.56")));

      expect(line.amount.toFixed(2)).toBe("1234.56");
    });
  });

  /*
   * ── ROUTE-BASED ONLY (owner, November 2026) ─────────────────────────────
   * There is no distance-based Base Price any more, and no fallback to one:
   * the configured route price is the only source, and an unconfigured route
   * is a price of zero.
   */
  describe("no distance, ever", () => {
    it("has no other source than the configured route", () => {
      const source = BasePriceCalculator.prototype.constructor.toString();

      expect(source).not.toMatch(/distance|ratePerKm|perKm/i);
    });

    it("prices an unconfigured route at zero, not on an estimate", () => {
      const [line] = calculator.calculate(buildContext({ routePricingId: null, basePrice: "0.00" }));

      expect(line.amount.toFixed(2)).toBe("0.00");
      expect(line.quantity).toBeNull();
      expect(line.unitPrice).toBeNull();
    });
  });

  describe("decimal precision", () => {
    it("never converts through a float", () => {
      const [line] = calculator.calculate(buildContext(routeSource("0.07")));

      expect(Prisma.Decimal.isDecimal(line.amount)).toBe(true);
      expect(typeof line.amount).not.toBe("number");
      expect(line.amount.toFixed(2)).toBe("0.07");
    });

    it("keeps a classic float trap exact", () => {
      const [line] = calculator.calculate(buildContext(routeSource("3.30")));

      expect(line.amount.toFixed(2)).toBe("3.30");
    });

    it("rounds a configuration with more than two decimals half-up to the storable precision", () => {
      const [line] = calculator.calculate(buildContext(routeSource("245.125")));

      expect(line.amount.toFixed(2)).toBe("245.13");
    });
  });

  describe("zero values", () => {
    it("accepts a configured route price of zero", () => {
      const [line] = calculator.calculate(buildContext(routeSource("0.00")));

      expect(line.amount.toFixed(2)).toBe("0.00");
    });

    it("still produces a line for a zero amount", () => {
      // A zero base price is a calculated result, not a missing one.
      const lines = calculator.calculate(buildContext(routeSource("0.00")));

      expect(lines).toHaveLength(1);
    });
  });

  describe("large values", () => {
    it("keeps a large route price exact", () => {
      const [line] = calculator.calculate(
        buildContext(routeSource("9999999999.99")),
      );

      expect(line.amount.toFixed(2)).toBe("9999999999.99");
    });
  });

  describe("the produced line", () => {
    it("is exactly one line", () => {
      expect(calculator.calculate(buildContext(routeSource("380.00")))).toHaveLength(
        1,
      );
    });

    it("carries the calculation order pricing_rules.md gives the base price", () => {
      const [line] = calculator.calculate(buildContext(routeSource("380.00")));

      expect(line.calculationOrder).toBe(BASE_PRICE_CALCULATION_ORDER);
      expect(BASE_PRICE_CALCULATION_ORDER).toBe(1);
    });

    it("produces no other component", () => {
      const lines = calculator.calculate(buildContext(routeSource("245.13")));

      expect(lines.map((line) => line.component)).toEqual([
        PricingComponentCode.BASE_PRICE,
      ]);
    });
  });

  describe("logging", () => {
    it("logs the start, with the configuration, and the completion", () => {
      calculator.calculate(buildContext(routeSource("380.00")));

      expect(logger.log).toHaveBeenNthCalledWith(
        1,
        "Base price calculation started",
        { tripId: TRIP_ID, routePricingId: "route-1" },
      );
      expect(logger.log).toHaveBeenNthCalledWith(
        2,
        "Base price calculation completed",
        {
          tripId: TRIP_ID,
          calculationOrder: BASE_PRICE_CALCULATION_ORDER,
          hasOverSt: false,
        },
      );
    });

    it("never logs an amount", () => {
      calculator.calculate(buildContext(routeSource("245.13")));

      expect(JSON.stringify(logger.log.mock.calls)).not.toContain("245.13");
    });
  });

  it("performs no lookup, no validation and no write", () => {
    // The context is already complete when a step runs; a step is a formula.
    const source = BasePriceCalculator.prototype.constructor.toString();

    expect(source).not.toContain("await");
    expect(source).not.toContain("Service");
    expect(source).not.toContain("throw");
  });

  it("calculates no other pricing component", () => {
    const source = BasePriceCalculator.prototype.constructor.toString();

    expect(source).not.toContain("fuelPercentage");
    expect(source).not.toContain("combinationSurcharge");
    expect(source).not.toContain("waitingTime");
    // The read, not the field: every line now sets customPropertyId, and only
    // the Custom Property step reads the assignments.
    expect(source).not.toContain("assignedCustomProperties");
  });
});
