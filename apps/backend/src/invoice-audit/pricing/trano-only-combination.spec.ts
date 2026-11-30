import { Prisma, TripDirection, TripStatus } from "@prisma/client";

import {
  EffectiveComponent,
  PricingAmountSource,
  type EffectiveAmount,
} from "../../trip-pricing/effective-pricing";
import type { CurrentTripPricing } from "../../trip-pricing/effective-pricing.service";
import type { TripReadView } from "../../trips/trip-read.service";
import { EXACT_COMBINATION_MATCH, reliablyPriced } from "../__fixtures__/invoice-pricing";
import {
  REVIEW_REASONS,
  TranoOnlyHandling,
  combinationDecision,
  settlePair,
  type PairFacts,
} from "./trano-only-combination";
import { withSingleRoutePrices } from "./trip-reconciliation";

/**
 * The pair rule of a Combination only in Trano, on its own: which Trips are
 * the pair (`pricingPartnerOf`, as pricing finds them), and which path their
 * planning dates choose — or why none may be chosen.
 */

function view(id: string, overrides: Partial<TripReadView> = {}): TripReadView {
  return {
    id,
    bookingNumber: id,
    status: TripStatus.CLOSED,
    direction: TripDirection.DELIVERY,
    terminal: "Quay 869",
    destinationCity: "GENT",
    planningDate: "2026-10-06",
    distanceKm: null,
    waitingTimeMinutes: null,
    tarNummer: null,
    tripGroupId: "group-1",
    pdfDocumentId: null,
    manualRoutePricingId: null,
    ...overrides,
  };
}

/** This Trip reliably priced, and nothing on the invoice marked as an Excel Combination. */
const FACTS: PairFacts = { ownPriceReliable: true, isExcelCombination: () => false };

describe("settlePair", () => {
  const out = view("out");
  const back = view("back", { direction: TripDirection.COLLECTION, planningDate: "2026-10-07" });

  it("different calendar dates: the Combination path", () => {
    expect(settlePair(out, [out, back], FACTS)).toEqual({ kind: "DIFFERENT_DAYS", partnerTripId: "back" });
  });

  it("the same calendar date: the ordinary-route path, from either side", () => {
    const sameDay = { ...back, planningDate: out.planningDate };

    expect(settlePair(out, [out, sameDay], FACTS)).toEqual({ kind: "SAME_DAY", partnerTripId: "back" });
    expect(settlePair(sameDay, [out, sameDay], FACTS)).toEqual({ kind: "SAME_DAY", partnerTripId: "out" });
  });

  /*
   * A Combination may span two invoice weeks (owner, November 2026): the
   * partner is read from Trano, and its absence from the invoice is no reason
   * to stop — the rule does not even know which Trips the invoice holds.
   */
  it("needs nothing of the partner but the group: a Friday/Monday pair settles from either week", () => {
    const friday = view("friday", { planningDate: "2026-11-13" });
    const monday = view("monday", { direction: TripDirection.COLLECTION, planningDate: "2026-11-16" });

    expect(settlePair(friday, [friday, monday], FACTS)).toEqual({ kind: "DIFFERENT_DAYS", partnerTripId: "monday" });
    expect(settlePair(monday, [friday, monday], FACTS)).toEqual({ kind: "DIFFERENT_DAYS", partnerTripId: "friday" });
  });

  it("a missing planning date chooses nothing", () => {
    const undated = { ...back, planningDate: null };

    expect(settlePair(out, [out, undated], FACTS)).toEqual({
      kind: "REVIEW",
      reason: REVIEW_REASONS.PLANNING_DATE_MISSING,
    });
  });

  it("a group of three with no genuine pair has no partner", () => {
    const third = view("third");

    expect(settlePair(out, [out, back, third], FACTS)).toEqual({
      kind: "REVIEW",
      reason: REVIEW_REASONS.NO_PARTNER,
    });
  });

  it("a partner this invoice charges as an Excel Combination is not this situation's pair", () => {
    expect(settlePair(out, [out, back], { ...FACTS, isExcelCombination: (tripId) => tripId === "back" })).toEqual({
      kind: "REVIEW",
      reason: REVIEW_REASONS.PARTNER_IS_EXCEL_COMBINATION,
    });
  });

  it("a cancelled partner leaves a group without a pair", () => {
    const cancelled = { ...back, status: TripStatus.CANCELLED };

    expect(settlePair(out, [out, cancelled], FACTS).kind).toBe("REVIEW");
  });

  it("an OPEN partner — not priced yet — is still the partner", () => {
    const open = { ...back, status: TripStatus.OPEN };

    expect(settlePair(out, [out, open], FACTS)).toEqual({ kind: "DIFFERENT_DAYS", partnerTripId: "back" });
  });

  it("this Trip's own price unreliable: nothing", () => {
    expect(settlePair(out, [out, back], { ...FACTS, ownPriceReliable: false })).toEqual({
      kind: "REVIEW",
      reason: REVIEW_REASONS.PRICE_UNRELIABLE,
    });
  });
});

describe("combinationDecision", () => {
  const priced = (combinationRouteGroupId: string | null): CurrentTripPricing => ({
    ...reliablyPriced({
      components: [],
      tarief: new Prisma.Decimal(180),
      brandstof: new Prisma.Decimal(27),
      backload: new Prisma.Decimal(50),
      tol: new Prisma.Decimal(0),
      tunnel: new Prisma.Decimal(0),
      others: new Prisma.Decimal(0),
      ek: new Prisma.Decimal(0),
      totaal: new Prisma.Decimal(257),
    }),
    routeMatch: { ...EXACT_COMBINATION_MATCH, combinationRouteGroupId },
  });

  it("both on the same Combination: its prices", () => {
    expect(combinationDecision(priced("c-1"), priced("c-1"), "back")).toEqual({
      handling: TranoOnlyHandling.COMBINATION_PRICES,
      partnerTripId: "back",
    });
  });

  it.each([
    ["two Combinations", "c-1", "c-2"],
    ["no Combination at all", null, null],
  ])("%s: a person checks it", (_name, own, partner) => {
    expect(combinationDecision(priced(own), priced(partner), "back")).toEqual({
      handling: TranoOnlyHandling.REVIEW,
      reason: REVIEW_REASONS.NOT_ONE_COMBINATION,
    });
  });

  /* A partner in a later week may still be OPEN: no price of its own yet, nothing contradicted. */
  it("a partner with no price yet: this Trip's own Combination prices", () => {
    expect(combinationDecision(priced("c-1"), null, "back")).toEqual({
      handling: TranoOnlyHandling.COMBINATION_PRICES,
      partnerTripId: "back",
    });
  });

  it("this Trip on no Combination: a person checks it, whatever the partner", () => {
    expect(combinationDecision(priced(null), null, "back").handling).toBe(TranoOnlyHandling.REVIEW);
  });
});

describe("withSingleRoutePrices", () => {
  const engine = (componentCode: string, amount: number): EffectiveAmount => ({
    componentCode,
    engineAmount: new Prisma.Decimal(amount),
    effectiveAmount: new Prisma.Decimal(amount),
    correctableAmount: new Prisma.Decimal(amount),
    source: PricingAmountSource.ENGINE,
  });
  const stored = {
    ...reliablyPriced({
      // The Engine's own lines, as every stored Combination snapshot carries them.
      components: [engine(EffectiveComponent.BASE_PRICE, 180), engine(EffectiveComponent.FUEL_SURCHARGE, 27)],
      tarief: new Prisma.Decimal(180),
      brandstof: new Prisma.Decimal(27),
      backload: new Prisma.Decimal(50),
      tol: new Prisma.Decimal(12),
      tunnel: new Prisma.Decimal(8),
      others: new Prisma.Decimal(25),
      ek: new Prisma.Decimal(40),
      totaal: new Prisma.Decimal(342),
    }),
  };
  const ordinary = {
    routePricingId: "route-out",
    tarief: new Prisma.Decimal(260),
    tol: new Prisma.Decimal(20),
    tunnel: new Prisma.Decimal(9),
  };

  it("takes Tarief, Toll and Tunnel from the ordinary route, Fuel by the stored percentage, the rest as stored", () => {
    const priced = withSingleRoutePrices(stored, ordinary, new Prisma.Decimal(15))!;

    expect(
      [priced.tarief, priced.brandstof, priced.tol, priced.tunnel, priced.backload, priced.others, priced.ek].map(String),
    ).toEqual(["260", "39", "20", "9", "50", "25", "40"]);
    expect(priced.totaal.toString()).toBe("443");
    expect(priced.routeMatch).toBe(stored.routeMatch);
  });

  /*
   * A valid override is the Trip's effective price (owner, November 2026):
   * the component an operator overrode keeps that figure; the others still
   * come from the ordinary route.
   */
  describe("with an operator's override on the Trip", () => {
    const override = (componentCode: string, engineAmount: number, amount: number): EffectiveAmount => ({
      componentCode,
      engineAmount: new Prisma.Decimal(engineAmount),
      effectiveAmount: new Prisma.Decimal(amount),
      correctableAmount: new Prisma.Decimal(amount),
      source: PricingAmountSource.OVERRIDE,
    });
    const overridden = (tarief: number, extra: EffectiveAmount[] = [], amounts: Partial<Record<"tol" | "tunnel", number>> = {}) => ({
      ...stored,
      components: [override(EffectiveComponent.BASE_PRICE, 180, tarief), engine(EffectiveComponent.FUEL_SURCHARGE, 27), ...extra],
      tarief: new Prisma.Decimal(tarief),
      // The Fuel the effective pricing states on the overridden Tarief: 15 %.
      brandstof: new Prisma.Decimal(tarief).times(0.15),
      tol: new Prisma.Decimal(amounts.tol ?? 12),
      tunnel: new Prisma.Decimal(amounts.tunnel ?? 8),
    });

    it.each([
      ["higher than the ordinary route", 300, "45"],
      ["lower than the ordinary route", 150, "22.5"],
    ])("a Tarief override %s is the Tarief, and its Fuel follows it", (_name, tarief, fuel) => {
      const priced = withSingleRoutePrices(overridden(tarief), ordinary, new Prisma.Decimal(15))!;

      expect([priced.tarief, priced.brandstof, priced.tol, priced.tunnel].map(String)).toEqual([String(tarief), fuel, "20", "9"]);
    });

    it("a Toll or Tunnel override is kept; the other components still come from the route", () => {
      const priced = withSingleRoutePrices(
        {
          ...stored,
          components: [...stored.components, override(EffectiveComponent.TOLL, 12, 35), override(EffectiveComponent.TUNNEL, 8, 4)],
          tol: new Prisma.Decimal(35),
          tunnel: new Prisma.Decimal(4),
        },
        ordinary,
        new Prisma.Decimal(15),
      )!;

      expect([priced.tarief, priced.brandstof, priced.tol, priced.tunnel].map(String)).toEqual(["260", "39", "35", "4"]);
    });
  });

  it("leaves the stored pricing object itself untouched", () => {
    withSingleRoutePrices(stored, ordinary, new Prisma.Decimal(15));

    expect(stored.tarief.toString()).toBe("180");
  });

  it("no stored price: none", () => {
    expect(withSingleRoutePrices(null, ordinary, new Prisma.Decimal(15))).toBeNull();
  });
});
