import { Prisma, TripStatus, type Trip } from "@prisma/client";

import { EffectiveComponent, PricingAmountSource, type EffectiveAmount } from "../trip-pricing/effective-pricing";
import { aTrip, day, invoiceWorld, type CheckedInvoice, type InvoiceWorld } from "./__fixtures__/invoice-world";
import type { InvoiceFixtureLine } from "./__fixtures__/invoice-workbook";
import { isYellowFill } from "./workbook/cell-comparison";
import { CORRECTED_TEXT_ARGB } from "./workbook/cell-marking";

/**
 * A Combination in Trano that the EUCON invoice does not mark (owner,
 * November 2026), through the whole check — matched, priced, written and read
 * back from the corrected file's bytes.
 *
 *   different planningDates → the stored Combination prices, raised as ever,
 *                             Backload and Others included; `WEL COMBI`
 *   the same planningDate   → each Trip's ORDINARY route: Tarief, Toll and
 *                             Tunnel; Fuel on that Tarief; Backload and
 *                             Others kept; no `WEL COMBI`
 *   anything not certain    → nothing written, shown only
 *
 * The pair: `out` (DELIVERY, Quay 869 → GENT) and `back` (COLLECTION,
 * GENT → Quay 869), a group of exactly two, stored on one Combination.
 */

const TUESDAY = "2026-10-06";
const WEDNESDAY = "2026-10-07";
const COLUMN = { tarief: 12, fuel: 13, backload: 14, tolB: 16, tunnel: 18, others: 19, ek: 20, remarks: 21 } as const;
const PRICE_COLUMNS = [COLUMN.tarief, COLUMN.fuel, COLUMN.backload, COLUMN.tolB, COLUMN.tunnel, COLUMN.others, COLUMN.ek];
const LAST_COLUMN = 21;

/** The stored Combination snapshots: Fuel at 15 % of each leg's Tarief. */
const COMBINATION_OUT = { tarief: "180", brandstof: "27", backload: "50", tol: "12", tunnel: "8", others: "25", ek: "0" };
const COMBINATION_BACK = { tarief: "170", brandstof: "25.50", backload: "50", tol: "10", tunnel: "6", others: "0", ek: "0" };

/** The ordinary routes of the same two roads — what a same-day pair is priced on. */
const ORDINARY_OUT = { id: "route-out", departure: "Quay 869", destination: "GENT", basePrice: "260", toll: "20", tunnel: "9" };
const ORDINARY_BACK = { id: "route-back", departure: "GENT", destination: "Quay 869", basePrice: "250", toll: "18", tunnel: "7" };

/** The Engine's own lines, as a real snapshot stores them: Fuel follows the Tarief through them. */
function engineLines(snapshot: { tarief: string; brandstof: string }): EffectiveAmount[] {
  const line = (componentCode: string, amount: string): EffectiveAmount => {
    const value = new Prisma.Decimal(amount);

    return { componentCode, engineAmount: value, effectiveAmount: value, correctableAmount: value, source: PricingAmountSource.ENGINE };
  };

  return [line(EffectiveComponent.BASE_PRICE, snapshot.tarief), line(EffectiveComponent.FUEL_SURCHARGE, snapshot.brandstof)];
}

/** What a cell shows: its figure, or what its formula calculated. */
function shown(value: unknown): unknown {
  return value !== null && typeof value === "object" && "result" in value ? (value as { result: unknown }).result : value;
}

const isRed = (cell: { font?: { color?: { argb?: string } } }) => cell.font?.color?.argb === CORRECTED_TEXT_ARGB;

function leg(id: string, booking: string, container: string, date: string, direction: "DELIVERY" | "COLLECTION", overrides: Partial<Trip> = {}): Trip {
  return aTrip(id, booking, container, date, {
    tripGroupId: "group-1",
    direction,
    terminal: "Quay 869",
    destinationCity: "GENT",
    ...overrides,
  });
}

function line(booking: string, container: string, date: string, amounts: Partial<InvoiceFixtureLine> = {}): InvoiceFixtureLine {
  return {
    planningDate: day(date),
    bookingNumber: booking,
    containerNumber: `${container.slice(0, 4)} ${container.slice(4)}`,
    ...amounts,
  };
}

function expectWholeRowYellow(checked: CheckedInvoice, rowNumber: number): void {
  for (let column = 1; column <= LAST_COLUMN; column += 1) {
    expect(isYellowFill(checked.cell(rowNumber, column).style.fill)).toBe(true);
  }
}

const pricesAt = (checked: CheckedInvoice, rowNumber: number) =>
  PRICE_COLUMNS.map((column) => shown(checked.cell(rowNumber, column).value));

const comparisonsOf = (checked: CheckedInvoice, index: number) =>
  Object.fromEntries(
    checked.result.rows[index].comparisons.map((each) => [each.component, [each.excelValue, each.tranoValue, each.outcome, each.writtenValue]]),
  );

/** Every stored fact the check could touch, as plain data, to hold against itself afterwards. */
function storedState(world: InvoiceWorld): string {
  return JSON.stringify({
    // Every Trip field: planning dates, statuses, drivers, groups, paid flags.
    trips: world.trips,
    // The stored snapshots: their amounts, their lines, the Combination they name.
    amounts: [...world.amountsOf],
    lines: [...world.componentsOf],
    unpriced: [...world.unpriced],
    unreliable: [...world.unreliable],
    backload: [...world.backloadOf],
    ek: [...world.ekOf],
    combinations: [...world.combinationOf],
    fuelRates: [...world.fuelRateOf],
    routes: world.ordinaryRoutes,
    confirmations: world.confirmations,
    properties: [...world.propertiesOf],
  });
}

describe("a Combination in Trano that the EUCON invoice does not mark", () => {
  let world: InvoiceWorld;

  beforeEach(() => {
    world = invoiceWorld();
    world.amountsOf.set("out", COMBINATION_OUT);
    world.amountsOf.set("back", COMBINATION_BACK);
    world.componentsOf.set("out", engineLines(COMBINATION_OUT));
    world.componentsOf.set("back", engineLines(COMBINATION_BACK));
    world.fuelRateOf.set("out", "15");
    world.fuelRateOf.set("back", "15");
    world.ordinaryRoutes.push(ORDINARY_OUT, ORDINARY_BACK);
  });

  /*
   * ── A. DIFFERENT PLANNING DATES: THE COMBINATION PRICES ─────────────────
   */
  describe("A. on different planning dates", () => {
    beforeEach(() => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", WEDNESDAY, "COLLECTION"));
    });

    /** Out lower than Trano in every component; back already right. */
    const LOWER = { tarief: 170, fuel: 20, backload: null, tolB: 5, tunnel: null, others: 10, ek: null } as const;
    const lines = (out: Partial<InvoiceFixtureLine> = LOWER, back: Partial<InvoiceFixtureLine> = { tarief: 170, fuel: 25.5, backload: 50, tolB: 10, tunnel: 6 }) => [
      line("ANRDUB2810001", "EUCU1000001", TUESDAY, out),
      line("ANRDUB2810002", "EUCU1000002", WEDNESDAY, back),
    ];

    it("1. applies the Combination prices to both lines, and marks them for it", async () => {
      const checked = await world.check(lines());

      expect(checked.result.rows.map((row) => row.marks)).toEqual([
        ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"],
        ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"],
      ]);
      expect(checked.result.rows.map((row) => row.combinationReviewReason)).toEqual([null, null]);
    });

    it("2/4-8/37. raises every lower component to the Combination's, in red, in the file itself", async () => {
      const checked = await world.check(lines());

      // Tarief 180, Fuel 15 % of it, Backload 50, Tol 12, Tunnel 8, Others 25; EK 0 stays empty.
      expect(pricesAt(checked, 2)).toEqual([180, 27, 50, 12, 8, 25, null]);
      for (const column of [COLUMN.tarief, COLUMN.fuel, COLUMN.backload, COLUMN.tolB, COLUMN.tunnel, COLUMN.others]) {
        expect(isRed(checked.cell(2, column))).toBe(true);
      }
      expect(comparisonsOf(checked, 0)).toMatchObject({
        Tarief: ["170.00", "180.00", "RAISE", "180.00"],
        Fuel: ["20.00", "27.00", "RAISE", "27.00"],
        Backload: ["0.00", "50.00", "RAISE", "50.00"],
        Tol: ["5.00", "12.00", "RAISE", "12.00"],
        Tunnel: ["0.00", "8.00", "RAISE", "8.00"],
        Others: ["10.00", "25.00", "RAISE", "25.00"],
      });
      // The second leg already states its Combination prices: nothing to do.
      expect(pricesAt(checked, 3)).toEqual([170, 25.5, 50, 10, 6, null, null]);
      expect(checked.result.rows[1].pricingStatus).toBe("MATCHED_NO_CHANGES");
    });

    /*
     * Different days (owner, 30 November 2026): Tarief, Fuel, Toll and Tunnel
     * are REPLACED by the Combination's — lower ones too; Backload and Others
     * are still only raised.
     */
    it("11/13/15/16/18/20/38. replaces a higher Tarief, Fuel, Toll and Tunnel; keeps a higher Backload and Others", async () => {
      const checked = await world.check(lines({ tarief: 250, fuel: 50, backload: 60, tolB: 35, tunnel: 12, others: 30 }));

      // Tarief 180, Fuel 27 (15 % of 180), Toll 12, Tunnel 8 replaced; Backload 60 and Others 30 kept.
      expect(pricesAt(checked, 2)).toEqual([180, 27, 60, 12, 8, 30, null]);
      for (const column of [COLUMN.tarief, COLUMN.fuel, COLUMN.tolB, COLUMN.tunnel]) {
        expect(isRed(checked.cell(2, column))).toBe(true);
      }
      expect(isRed(checked.cell(2, COLUMN.backload))).toBe(false);
      expect(comparisonsOf(checked, 0)).toMatchObject({
        Tarief: ["250.00", "180.00", "REPLACE", "180.00"],
        Fuel: ["50.00", "27.00", "REPLACE", "27.00"],
        Tol: ["35.00", "12.00", "REPLACE", "12.00"],
        Tunnel: ["12.00", "8.00", "REPLACE", "8.00"],
        Backload: ["60.00", "50.00", "INVOICE_HIGHER", null],
        Others: ["30.00", "25.00", "INVOICE_HIGHER", null],
      });
      expect(checked.result.rows[0].pricingStatus).toBe("PRICING_CORRECTED");
    });

    it("a Fuel formula is rewritten to the Combination's percentage when the Tarief is replaced by a lower one", async () => {
      const checked = await world.check(lines({ tarief: 250, fuel: "formula" }));

      expect(checked.cell(2, COLUMN.tarief).value).toBe(180);
      expect(checked.cell(2, COLUMN.fuel).value).toMatchObject({ formula: "15%*L2", result: 27 });
    });

    it("39. a Fuel formula is rewritten to the Combination's percentage when the Tarief is raised", async () => {
      const checked = await world.check(lines({ tarief: 170, fuel: "formula" }));

      expect(checked.cell(2, COLUMN.tarief).value).toBe(180);
      expect(checked.cell(2, COLUMN.fuel).value).toMatchObject({ formula: "15%*L2", result: 27 });
    });

    it("9/42. EC lines keep the existing EK rule: the confirmation's EK raised on its own line", async () => {
      world.confirmations.push({ tripId: "out", ccNumber: "4220981", amount: new Prisma.Decimal(110) });
      world.amountsOf.set("out", { ...COMBINATION_OUT, ek: "110" });

      const checked = await world.check([
        ...lines(),
        { ...line("ANRDUB2810001", "EUCU1000001", TUESDAY), ek: 90, remarks: "EC 4220981", containerType: null, startPoint: null, endPoint: null },
      ]);

      expect(checked.result.rows[2].marks).toEqual(["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"]);
      expect(checked.cell(4, COLUMN.ek).value).toBe(110);
      expect(isRed(checked.cell(4, COLUMN.ek))).toBe(true);
      // The confirmation is charged on its own line, never twice on the transport's.
      expect(checked.cell(2, COLUMN.ek).value).toBeNull();
    });

    it("42. an EK split over two EC lines stays NOT_DISTRIBUTABLE; the transport's prices are still written", async () => {
      world.confirmations.push(
        { tripId: "out", ccNumber: "4220981", amount: new Prisma.Decimal(110) },
        { tripId: "out", ccNumber: "4220982", amount: new Prisma.Decimal(70) },
      );
      world.amountsOf.set("out", { ...COMBINATION_OUT, ek: "200" });

      const ec = (ccNumber: string, ek: number): InvoiceFixtureLine => ({
        ...line("ANRDUB2810001", "EUCU1000001", TUESDAY),
        ek,
        remarks: `EC ${ccNumber}`,
        containerType: null,
        startPoint: null,
        endPoint: null,
      });
      const checked = await world.check([...lines(), ec("4220981", 110), ec("4220982", 70)]);

      expect([checked.cell(4, COLUMN.ek).value, checked.cell(5, COLUMN.ek).value]).toEqual([110, 70]);
      expect(checked.cell(2, COLUMN.tarief).value).toBe(180);
    });

    it("10. adds WEL COMBI to both lines, after the Trip's own facts", async () => {
      world.propertiesOf.set("out", ["Flat"]);

      const checked = await world.check(lines({ ...LOWER, remarks: "tar 869" }));

      expect(checked.cell(2, COLUMN.remarks).value).toBe("tar 869,flat,WEL COMBI");
      expect(checked.cell(3, COLUMN.remarks).value).toBe("WEL COMBI");
      expect(isRed(checked.cell(2, COLUMN.remarks))).toBe(true);
    });

    it("11/40/44. checked again: no second WEL COMBI, no second raise", async () => {
      world.propertiesOf.set("out", ["Flat"]);
      const first = await world.check(lines());
      const second = await world.checkFile(first.written);

      expect(second.cell(2, COLUMN.remarks).value).toBe("flat,WEL COMBI");
      expect(second.cell(3, COLUMN.remarks).value).toBe("WEL COMBI");
      expect(second.result.rows.map((row) => row.remarks)).toEqual([null, null]);
      expect(pricesAt(second, 2)).toEqual(pricesAt(first, 2));
      expect(second.result.summary).toMatchObject({ priceCorrected: 0, correctedCells: 0 });
    });

    it("41. marks both lines wholly yellow", async () => {
      const checked = await world.check(lines());

      expectWholeRowYellow(checked, 2);
      expectWholeRowYellow(checked, 3);
    });

    it("27. finds the same pair when the Excel states the legs in the other order", async () => {
      const [out, back] = lines();
      const checked = await world.check([back, out]);

      expect(checked.result.rows.map((row) => [row.bookingNumber, row.marks])).toEqual([
        ["ANRDUB2810002", ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"]],
        ["ANRDUB2810001", ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"]],
      ]);
      expect(pricesAt(checked, 3)).toEqual([180, 27, 50, 12, 8, 25, null]);
    });

    it("13/45. changes no Trip, snapshot, group or route: only the workbook", async () => {
      const before = storedState(world);

      await world.check(lines());

      expect(storedState(world)).toBe(before);
    });

    it("not on one Combination: nothing applied, a person checks it", async () => {
      world.combinationOf.set("back", "combination-2");

      const checked = await world.check(lines());

      expect(checked.result.rows.map((row) => row.marks)).toEqual([["COMBINATION_ONLY_IN_TRANO"], ["COMBINATION_ONLY_IN_TRANO"]]);
      expect(checked.result.rows[0].combinationReviewReason).toBe("De twee ritten zijn niet op dezelfde combinatie geprijsd.");
      expect(pricesAt(checked, 2)).toEqual([170, 20, null, 5, null, 10, null]);
    });
  });

  /*
   * ── B. THE SAME PLANNING DATE: THE ORDINARY ROUTES ──────────────────────
   */
  describe("B. on the same planning date", () => {
    beforeEach(() => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", TUESDAY, "COLLECTION", { createdAt: new Date("2026-09-01T08:00:00Z") }));
    });

    const lines = (out: Partial<InvoiceFixtureLine>, back: Partial<InvoiceFixtureLine> = { tarief: 250, fuel: 37.5, tolB: 18, tunnel: 7 }) => [
      line("ANRDUB2810001", "EUCU1000001", TUESDAY, out),
      line("ANRDUB2810002", "EUCU1000002", TUESDAY, back),
    ];

    /** Above the Combination's 180, below the ordinary route's 260. */
    const BETWEEN = { tarief: 200, fuel: 30, backload: null, tolB: 12, tunnel: 8, others: 10, ek: null } as const;

    it("14/29. prices both lines on their ordinary routes, even when created on different days", async () => {
      const checked = await world.check(lines(BETWEEN));

      expect(checked.result.rows.map((row) => row.marks)).toEqual([
        ["COMBINATION_ONLY_IN_TRANO_SINGLE_ROUTE_PRICES"],
        ["COMBINATION_ONLY_IN_TRANO_SINGLE_ROUTE_PRICES"],
      ]);
    });

    it("15-19/37. Tarief, Toll and Tunnel from the ordinary route — not the Combination — and Fuel on it", async () => {
      const checked = await world.check(lines(BETWEEN));

      // Ordinary: Tarief 260, Fuel 15 % = 39, Toll 20, Tunnel 9; Others raised to the Trip's 25.
      expect(pricesAt(checked, 2)).toEqual([260, 39, null, 20, 9, 25, null]);
      expect(comparisonsOf(checked, 0)).toMatchObject({
        Tarief: ["200.00", "260.00", "RAISE", "260.00"],
        Fuel: ["30.00", "39.00", "RAISE", "39.00"],
        Tol: ["12.00", "20.00", "RAISE", "20.00"],
        Tunnel: ["8.00", "9.00", "RAISE", "9.00"],
      });
      expect(pricesAt(checked, 3)).toEqual([250, 37.5, null, 18, 7, null, null]);
    });

    it("24-26/28. replaces a higher Excel Tarief, Toll, Tunnel and Fuel by the ordinary route's", async () => {
      const checked = await world.check(lines({ tarief: 300, fuel: 45, tolB: 25, tunnel: 10 }));

      expect(pricesAt(checked, 2)).toEqual([260, 39, null, 20, 9, 25, null]);
      expect(comparisonsOf(checked, 0)).toMatchObject({
        Tarief: ["300.00", "260.00", "REPLACE", "260.00"],
        Fuel: ["45.00", "39.00", "REPLACE", "39.00"],
        Tol: ["25.00", "20.00", "REPLACE", "20.00"],
        Tunnel: ["10.00", "9.00", "REPLACE", "9.00"],
      });
    });

    it("20. checks the Fuel although the Tarief is not changed", async () => {
      const checked = await world.check(lines({ tarief: 260, fuel: 30, tolB: 20, tunnel: 9 }));

      expect(checked.cell(2, COLUMN.tarief).value).toBe(260);
      expect(isRed(checked.cell(2, COLUMN.tarief))).toBe(false);
      expect(shown(checked.cell(2, COLUMN.fuel).value)).toBe(39);
      expect(isRed(checked.cell(2, COLUMN.fuel))).toBe(true);
    });

    it("28. a Fuel above the ordinary route's percentage is replaced by it", async () => {
      const checked = await world.check(lines({ tarief: 260, fuel: 50, tolB: 20, tunnel: 9 }));

      expect(shown(checked.cell(2, COLUMN.fuel).value)).toBe(39);
      expect(isRed(checked.cell(2, COLUMN.fuel))).toBe(true);
    });

    it("32/34. keeps the Backload exactly; raises Others to the Trip's own", async () => {
      const checked = await world.check(lines(BETWEEN));

      expect([checked.cell(2, COLUMN.backload).value, checked.cell(2, COLUMN.others).value]).toEqual([null, 25]);
      expect(isRed(checked.cell(2, COLUMN.others))).toBe(true);
      expect(comparisonsOf(checked, 0)).toMatchObject({
        Backload: ["0.00", "50.00", "NOT_APPLIED", null],
        Others: ["10.00", "25.00", "RAISE", "25.00"],
      });
    });

    it("23/42. the EK keeps the existing rule, its EC line included", async () => {
      world.confirmations.push({ tripId: "out", ccNumber: "4220981", amount: new Prisma.Decimal(110) });
      world.amountsOf.set("out", { ...COMBINATION_OUT, ek: "110" });

      const checked = await world.check([
        ...lines(BETWEEN),
        { ...line("ANRDUB2810001", "EUCU1000001", TUESDAY), ek: 90, remarks: "EC 4220981", containerType: null, startPoint: null, endPoint: null },
      ]);

      expect(checked.cell(4, COLUMN.ek).value).toBe(110);
      expect(checked.cell(2, COLUMN.ek).value).toBeNull();
    });

    it("35-38. adds nothing to the Remarks: no WEL COMBI, no Trano fact, no Custom Property", async () => {
      world.propertiesOf.set("out", ["Flat"]);
      world.trips[0] = { ...world.trips[0], internalNotes: "klant belt vooraf" };

      const checked = await world.check(lines({ ...BETWEEN, remarks: "tar 869" }));

      expect(checked.cell(2, COLUMN.remarks).value).toBe("tar 869");
      expect(isRed(checked.cell(2, COLUMN.remarks))).toBe(false);
      expect(checked.result.rows.map((row) => row.remarks)).toEqual([null, null]);
      expect(String(checked.cell(3, COLUMN.remarks).value)).not.toMatch(/COMBI/i);
    });

    it("41/44. both lines yellow; checked again, nothing changes a second time", async () => {
      const first = await world.check(lines(BETWEEN));
      const second = await world.checkFile(first.written);

      expectWholeRowYellow(first, 2);
      expectWholeRowYellow(first, 3);
      expect(pricesAt(second, 2)).toEqual(pricesAt(first, 2));
      expect(second.result.summary).toMatchObject({ priceCorrected: 0, correctedCells: 0 });
    });

    it("26/45. changes no Trip, snapshot, group or route: only the workbook", async () => {
      const before = storedState(world);

      await world.check(lines(BETWEEN));

      expect(storedState(world)).toBe(before);
    });

    it("only reads: the group, the ordinary routes and their costs", async () => {
      await world.check(lines(BETWEEN));

      const reads = world.combinationReads()!;

      expect(reads.findByGroupId).toHaveBeenCalledWith("group-1");
      expect(reads.findAllOrdinary).toHaveBeenCalledTimes(1);
      expect(reads.findActiveForRoute.mock.calls).toEqual(
        expect.arrayContaining([
          ["Quay 869", "GENT"],
          ["GENT", "Quay 869"],
        ]),
      );
    });

    /* Each line is priced on its own Trip's route; the partner's route is the partner's business. */
    it("no ordinary route for one Trip: that line is left for a person, the other priced on its own route", async () => {
      world.ordinaryRoutes.splice(1, 1);

      const checked = await world.check(lines(BETWEEN));

      expect(checked.result.rows.map((row) => row.marks)).toEqual([
        ["COMBINATION_ONLY_IN_TRANO_SINGLE_ROUTE_PRICES"],
        ["COMBINATION_ONLY_IN_TRANO"],
      ]);
      expect(checked.result.rows[1].combinationReviewReason).toBe("Voor deze rit bestaat geen eenduidige gewone route.");
      expect(pricesAt(checked, 2)).toEqual([260, 39, null, 20, 9, 25, null]);
      expect(pricesAt(checked, 3)).toEqual([250, 37.5, null, 18, 7, null, null]);
    });
  });

  /*
   * ── C. PAIRING AND WHAT IS NOT CERTAIN ──────────────────────────────────
   */
  describe("C. pairing, and what cannot be relied on", () => {
    const LOWER = { tarief: 170, fuel: 20, tolB: 5, others: 10 } as const;
    const ORIGINAL = [170, 20, null, 5, null, 10, null];

    function expectReview(checked: CheckedInvoice, reason: string): void {
      const own = checked.result.rows.filter((row) => row.trip?.id === "out");

      expect(own.map((row) => row.marks)).toEqual([["COMBINATION_ONLY_IN_TRANO"]]);
      expect(own[0].combinationReviewReason).toBe(reason);
      expect(pricesAt(checked, own[0].rowNumber)).toEqual(ORIGINAL);
      expect(own[0].remarks).toBeNull();
      expectWholeRowYellow(checked, own[0].rowNumber);
    }

    it("31. a planningDate missing on one Trip: no path chosen", async () => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      // Matched by its original planning date; the planning date itself is gone.
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", WEDNESDAY, "COLLECTION", { planningDate: null }));

      const checked = await world.check([
        line("ANRDUB2810001", "EUCU1000001", TUESDAY, LOWER),
        line("ANRDUB2810002", "EUCU1000002", WEDNESDAY, { tarief: 170 }),
      ]);

      expectReview(checked, "Een planningDate van de combi ontbreekt.");
    });

    it("32. a group of three with no genuine pair: no partner, nothing applied", async () => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", WEDNESDAY, "COLLECTION"));
      world.trips.push(leg("third", "ANRDUB2810003", "EUCU1000003", WEDNESDAY, "COLLECTION"));

      const checked = await world.check([
        line("ANRDUB2810001", "EUCU1000001", TUESDAY, LOWER),
        line("ANRDUB2810002", "EUCU1000002", WEDNESDAY, { tarief: 170 }),
      ]);

      expectReview(checked, "Trano vindt geen eenduidige combipartner voor deze rit.");
    });

    it("28. a group of three: the genuine Leg 1/Leg 2 pair of one document is still the pair", async () => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY", { pdfDocumentId: "document-1" }));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", WEDNESDAY, "COLLECTION", { pdfDocumentId: "document-1" }));
      world.trips.push(leg("third", "ANRDUB2810003", "EUCU1000003", WEDNESDAY, "COLLECTION", { pdfDocumentId: "document-2" }));

      const checked = await world.check([
        line("ANRDUB2810001", "EUCU1000001", TUESDAY, LOWER),
        line("ANRDUB2810002", "EUCU1000002", WEDNESDAY, { tarief: 170 }),
      ]);

      expect(checked.result.rows.map((row) => row.marks)).toEqual([
        ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"],
        ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"],
      ]);
      expect(checked.cell(2, COLUMN.tarief).value).toBe(180);
    });

    it("this Trip's own stored price cannot be relied on: nothing written on it", async () => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", WEDNESDAY, "COLLECTION"));
      world.unreliable.add("out");

      const checked = await world.check([
        line("ANRDUB2810001", "EUCU1000001", TUESDAY, LOWER),
        line("ANRDUB2810002", "EUCU1000002", WEDNESDAY, { tarief: 100 }),
      ]);

      expectReview(checked, "De opgeslagen prijs van deze rit is niet betrouwbaar.");
      // The partner's own line is decided on its own price, which can be relied on.
      expect(checked.cell(3, COLUMN.tarief).value).toBe(170);
    });

    it("the partner's line on this invoice marks a Combination: not this situation's pair", async () => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", WEDNESDAY, "COLLECTION"));

      const checked = await world.check([
        line("ANRDUB2810001", "EUCU1000001", TUESDAY, LOWER),
        line("ANRDUB2810002", "EUCU1000002", WEDNESDAY, { tarief: 170, endPoint: "COMBINATION" }),
      ]);

      expectReview(checked, "De combipartner staat op deze factuur als combi.");
    });

    it("the partner priced on another Combination: a person checks it", async () => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", "2026-10-12", "COLLECTION"));
      world.combinationOf.set("back", "combination-2");

      const checked = await world.check([line("ANRDUB2810001", "EUCU1000001", TUESDAY, LOWER)]);

      expectReview(checked, "De twee ritten zijn niet op dezelfde combinatie geprijsd.");
    });

    it("34. an ungrouped Trip is compared and corrected exactly as before", async () => {
      world.trips.push(aTrip("single", "ANRDUB2810009", "EUCU1000009", TUESDAY));

      const checked = await world.check([line("ANRDUB2810009", "EUCU1000009", TUESDAY, { tarief: 190, fuel: 30 })]);

      expect(checked.result.rows[0].marks).toEqual([]);
      expect(checked.cell(2, COLUMN.tarief).value).toBe(200);
      expect(world.combinationReads()!.findByGroupId).not.toHaveBeenCalled();
    });

    it("35. a Combination in both the Excel and Trano keeps the existing handling", async () => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000001", TUESDAY, "COLLECTION"));

      const checked = await world.check([
        { ...line("ANRDUB2810001", "EUCU1000001", TUESDAY, { tarief: 170 }), endPoint: "COMBINATION" },
        { ...line("ANRDUB2810002", "EUCU1000001", TUESDAY, { tarief: 170 }), startPoint: "COMBINATION" },
      ]);

      expect(checked.result.rows.map((row) => [row.combination?.verdict, row.marks])).toEqual([
        ["RECOGNISED", []],
        ["RECOGNISED", []],
      ]);
      expect([checked.cell(2, COLUMN.backload).value, checked.cell(3, COLUMN.backload).value]).toEqual([50, 50]);
      expect(world.combinationReads()!.findByGroupId).not.toHaveBeenCalled();
    });
  });

  /*
   * ── D. WHAT THE PREVIEW SAYS IS WHAT THE FILE HOLDS ──────────────────────
   */
  describe("D. the preview and the download", () => {
    it.each([
      ["different planning dates", WEDNESDAY],
      ["the same planning date", TUESDAY],
    ])("43. %s: every written value in the preview is the cell in the download, nothing else changed", async (_name, backDate) => {
      world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
      world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", backDate, "COLLECTION"));

      const checked = await world.check([
        line("ANRDUB2810001", "EUCU1000001", TUESDAY, { tarief: 170, fuel: 20, tolB: 5, others: 10 }),
        line("ANRDUB2810002", "EUCU1000002", backDate, { tarief: 100, fuel: 15, backload: 20 }),
      ]);
      const columnOf: Record<string, number> = {
        Tarief: COLUMN.tarief,
        Fuel: COLUMN.fuel,
        Backload: COLUMN.backload,
        Tol: COLUMN.tolB,
        Tunnel: COLUMN.tunnel,
        Others: COLUMN.others,
        EK: COLUMN.ek,
      };
      const written = checked.result.rows.flatMap((row) =>
        row.comparisons
          .filter((each) => each.writtenValue !== null)
          .map((each) => [row.rowNumber, each.component, Number(each.writtenValue)]),
      );

      expect(written.length).toBeGreaterThan(0);
      for (const [rowNumber, component, value] of written) {
        expect(shown(checked.cell(rowNumber as number, columnOf[component as string]).value)).toBe(value);
      }
      // A component the preview does not write still holds the Excel's own figure.
      for (const row of checked.result.rows) {
        for (const each of row.comparisons.filter((comparison) => comparison.writtenValue === null)) {
          const cell = shown(checked.cell(row.rowNumber, columnOf[each.component]).value);

          expect(cell === null ? "0.00" : Number(cell).toFixed(2)).toBe(each.excelValue);
        }
      }
      expect(checked.result.summary.correctedCells).toBe(written.length);
    });
  });
});

/*
 * ── PART 3: A COMBINATION OVER TWO INVOICE WEEKS (owner, November 2026) ─────
 * Rit 1 on Friday 13/11/2026 (week 46), Rit 2 on Monday 16/11/2026 (week 47).
 * Each week's invoice holds only its own Trip. The partner is read from Trano
 * to choose the path; only the Trip on THIS invoice is written.
 */
describe("a Combination in Trano spread over two invoice weeks", () => {
  const FRIDAY = "2026-11-13";
  const MONDAY = "2026-11-16";
  let world: InvoiceWorld;

  beforeEach(() => {
    world = invoiceWorld();
    world.trips.push(leg("rit1", "ANRDUB2846001", "EUCU4600001", FRIDAY, "DELIVERY"));
    world.trips.push(leg("rit2", "ANRDUB2847001", "EUCU4700001", MONDAY, "COLLECTION"));
    world.amountsOf.set("rit1", COMBINATION_OUT);
    world.amountsOf.set("rit2", COMBINATION_BACK);
    world.componentsOf.set("rit1", engineLines(COMBINATION_OUT));
    world.componentsOf.set("rit2", engineLines(COMBINATION_BACK));
    world.fuelRateOf.set("rit1", "15");
    world.fuelRateOf.set("rit2", "15");
    world.ordinaryRoutes.push(ORDINARY_OUT, ORDINARY_BACK);
  });

  const week46 = () => line("ANRDUB2846001", "EUCU4600001", FRIDAY, { tarief: 170, fuel: 20, tolB: 5, others: 10 });
  const week47 = () => line("ANRDUB2847001", "EUCU4700001", MONDAY, { tarief: 160, fuel: 20, backload: 50, tolB: 10, tunnel: 6 });

  it("1/2/5/7. week 46 alone: Rit 1 gets its Combination prices, without week 47's invoice", async () => {
    const checked = await world.check([week46()]);

    expect(checked.result.rows.map((row) => [row.trip?.id, row.marks])).toEqual([
      ["rit1", ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"]],
    ]);
    expect(pricesAt(checked, 2)).toEqual([180, 27, 50, 12, 8, 25, null]);
    expect(checked.cell(2, COLUMN.remarks).value).toBe("WEL COMBI");
    expectWholeRowYellow(checked, 2);
  });

  it("3/6/8. week 47 alone: Rit 2 gets its Combination prices, without week 46's invoice", async () => {
    const checked = await world.check([week47()]);

    expect(checked.result.rows.map((row) => [row.trip?.id, row.marks])).toEqual([
      ["rit2", ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"]],
    ]);
    expect(pricesAt(checked, 2)).toEqual([170, 25.5, 50, 10, 6, null, null]);
    expect(checked.cell(2, COLUMN.remarks).value).toBe("WEL COMBI");
  });

  it("4. both on one invoice: each line its own Trip's Combination prices", async () => {
    const checked = await world.check([week46(), week47()]);

    expect(checked.result.rows.map((row) => row.marks)).toEqual([
      ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"],
      ["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"],
    ]);
    expect(pricesAt(checked, 2)).toEqual([180, 27, 50, 12, 8, 25, null]);
    expect(pricesAt(checked, 3)).toEqual([170, 25.5, 50, 10, 6, null, null]);
  });

  it("9. adds no row for the partner from the other week", async () => {
    const checked = await world.check([week46()]);

    expect(checked.result.rows).toHaveLength(1);
    expect(checked.result.rows.some((row) => row.status === "ADDED_MISSING")).toBe(false);
    // Nowhere in the corrected sheet is the partner's booking written.
    const written = Array.from({ length: 10 }, (_, row) =>
      Array.from({ length: LAST_COLUMN }, (_, column) => String(checked.cell(row + 1, column + 1).value ?? "")),
    ).flat();
    expect(written.some((value) => value.includes("ANRDUB2847001"))).toBe(false);
  });

  it("the partner is only read: its group is asked for, and no ordinary route", async () => {
    await world.check([week46()]);

    expect(world.combinationReads()!.findByGroupId).toHaveBeenCalledWith("group-1");
    expect(world.combinationReads()!.findAllOrdinary).not.toHaveBeenCalled();
  });

  it("week 46 checked while Rit 2 is still OPEN and unpriced: Rit 1 is still priced as the Combination", async () => {
    world.trips[1] = { ...world.trips[1], status: TripStatus.OPEN };
    world.unpriced.add("rit2");

    const checked = await world.check([week46()]);

    expect(checked.result.rows[0].marks).toEqual(["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"]);
    expect(checked.cell(2, COLUMN.tarief).value).toBe(180);
  });

  it("week 46 checked twice: no second WEL COMBI, no second raise", async () => {
    const first = await world.check([week46()]);
    const second = await world.checkFile(first.written);

    expect(second.cell(2, COLUMN.remarks).value).toBe("WEL COMBI");
    expect(second.result.summary).toMatchObject({ priceCorrected: 0, correctedCells: 0 });
  });

  it("10. changes no Trip in Trano, neither this week's nor the partner's", async () => {
    const before = storedState(world);

    await world.check([week46()]);
    await world.check([week47()]);

    expect(storedState(world)).toBe(before);
  });
});

/*
 * ── THE FINAL PRICE RULES (owner, 30 November 2026) ─────────────────────────
 *
 *   component  different planningDates        same planningDate
 *   Tarief     Combination's, always replaced  ordinary route's, always replaced
 *   Fuel       Combination's, always replaced  stored % of the ROUTE's Tarief, replaced
 *   Toll       Combination's, always replaced  ordinary route's, always replaced
 *   Tunnel     Combination's, always replaced  ordinary route's, always replaced
 *   Backload   only raised                     never changed
 *   Others     only raised                     only raised, the Trip's own
 *   EK         existing EK/EC rules            only raised, the Trip's own
 *   Remarks    WEL COMBI + Trano facts         nothing added
 */

/** An operator's override on one component, as the effective pricing reads it. */
function override(componentCode: string, engineAmount: string, amount: string): EffectiveAmount {
  return {
    componentCode,
    engineAmount: new Prisma.Decimal(engineAmount),
    effectiveAmount: new Prisma.Decimal(amount),
    correctableAmount: new Prisma.Decimal(amount),
    source: PricingAmountSource.OVERRIDE,
  };
}

const PRICE_COLUMN_OF: Record<string, number> = {
  Tarief: COLUMN.tarief,
  Fuel: COLUMN.fuel,
  Backload: COLUMN.backload,
  Tol: COLUMN.tolB,
  Tunnel: COLUMN.tunnel,
  Others: COLUMN.others,
  EK: COLUMN.ek,
};

/** Every component the preview writes is the download's cell; every other cell holds the Excel's figure. */
function expectPreviewIsDownload(checked: CheckedInvoice, rowIndex: number): void {
  const row = checked.result.rows[rowIndex];

  for (const each of row.comparisons) {
    const cell = shown(checked.cell(row.rowNumber, PRICE_COLUMN_OF[each.component]).value);

    expect(cell === null ? "0.00" : Number(cell).toFixed(2)).toBe(each.writtenValue ?? each.excelValue);
  }
}

describe("a Combination only in Trano on DIFFERENT planning dates: the Combination's prices", () => {
  let world: InvoiceWorld;

  /** The owner's example: Combination Tarief 220, Fuel 44 (20 %), Toll 20, Tunnel 15. */
  const COMBINATION = { tarief: "220", brandstof: "44", backload: "50", tol: "20", tunnel: "15", others: "25", ek: "0" };

  beforeEach(() => {
    world = invoiceWorld();
    world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
    world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", WEDNESDAY, "COLLECTION"));
    world.amountsOf.set("out", COMBINATION);
    world.amountsOf.set("back", COMBINATION_BACK);
    world.componentsOf.set("out", engineLines(COMBINATION));
    world.componentsOf.set("back", engineLines(COMBINATION_BACK));
    world.fuelRateOf.set("out", "20");
    world.fuelRateOf.set("back", "15");
  });

  const outLine = (amounts: Partial<InvoiceFixtureLine>) => [line("ANRDUB2810001", "EUCU1000001", TUESDAY, amounts)];

  it("the owner's table: Tarief, Fuel, Toll and Tunnel become the Combination's, lower and higher alike", async () => {
    const checked = await world.check(outLine({ tarief: 250, fuel: 50, tolB: 35, tunnel: 12 }));

    expect(checked.result.rows[0].marks).toEqual(["COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES"]);
    expect(pricesAt(checked, 2).slice(0, 5)).toEqual([220, 44, 50, 20, 15]);
    expect(comparisonsOf(checked, 0)).toMatchObject({
      Tarief: ["250.00", "220.00", "REPLACE", "220.00"],
      Fuel: ["50.00", "44.00", "REPLACE", "44.00"],
      Tol: ["35.00", "20.00", "REPLACE", "20.00"],
      Tunnel: ["12.00", "15.00", "RAISE", "15.00"],
    });
    expectPreviewIsDownload(checked, 0);
  });

  it("12/14. a lower Excel Tarief and Fuel are raised to the Combination's", async () => {
    const checked = await world.check(outLine({ tarief: 200, fuel: 30 }));

    expect(pricesAt(checked, 2).slice(0, 2)).toEqual([220, 44]);
  });

  it("17/19. a lower Backload and Others are raised", async () => {
    const checked = await world.check(outLine({ tarief: 220, fuel: 44, backload: 40, others: 10 }));

    expect([checked.cell(2, COLUMN.backload).value, checked.cell(2, COLUMN.others).value]).toEqual([50, 25]);
  });

  it("18/20. a higher Backload and Others are kept", async () => {
    const checked = await world.check(outLine({ tarief: 220, fuel: 44, backload: 70, others: 40 }));

    expect([checked.cell(2, COLUMN.backload).value, checked.cell(2, COLUMN.others).value]).toEqual([70, 40]);
    expect(comparisonsOf(checked, 0)).toMatchObject({
      Backload: ["70.00", "50.00", "INVOICE_HIGHER", null],
      Others: ["40.00", "25.00", "INVOICE_HIGHER", null],
    });
  });

  it("the same figures: nothing written", async () => {
    const checked = await world.check(outLine({ tarief: 220, fuel: 44, backload: 50, tolB: 20, tunnel: 15, others: 25 }));

    expect(checked.result.summary).toMatchObject({ correctedCells: 0 });
  });

  it("21/22. WEL COMBI and the Trip's own facts, once — also when checked again", async () => {
    world.propertiesOf.set("out", ["Flat"]);

    const first = await world.check(outLine({ tarief: 250, fuel: 50, remarks: "tar 869" }));
    const second = await world.checkFile(first.written);

    expect(first.cell(2, COLUMN.remarks).value).toBe("tar 869,flat,WEL COMBI");
    expect(second.cell(2, COLUMN.remarks).value).toBe("tar 869,flat,WEL COMBI");
    expect(second.result.summary).toMatchObject({ correctedCells: 0 });
  });

  it("47. changes nothing in Trano", async () => {
    const before = storedState(world);

    await world.check(outLine({ tarief: 250, fuel: 50 }));

    expect(storedState(world)).toBe(before);
  });
});

describe("a Combination only in Trano on the SAME planning date: the ordinary route's prices", () => {
  let world: InvoiceWorld;

  /** The Trip's stored Combination price: Tarief 180 — NOT the basis for anything here. */
  const STORED = { tarief: "180", brandstof: "27", backload: "50", tol: "12", tunnel: "8", others: "25", ek: "40" };
  /** The owner's example: the ordinary route's Tarief 200, Toll 18, Tunnel 6. */
  const ROUTE = { id: "route-out", departure: "Quay 869", destination: "GENT", basePrice: "200", toll: "18", tunnel: "6" };

  beforeEach(() => {
    world = invoiceWorld();
    world.trips.push(leg("out", "ANRDUB2810001", "EUCU1000001", TUESDAY, "DELIVERY"));
    world.trips.push(leg("back", "ANRDUB2810002", "EUCU1000002", TUESDAY, "COLLECTION"));
    world.amountsOf.set("out", STORED);
    world.amountsOf.set("back", COMBINATION_BACK);
    world.componentsOf.set("out", engineLines(STORED));
    world.componentsOf.set("back", engineLines(COMBINATION_BACK));
    world.fuelRateOf.set("out", "15");
    world.fuelRateOf.set("back", "15");
    world.ordinaryRoutes.push(ROUTE, ORDINARY_BACK);
  });

  const outLine = (amounts: Partial<InvoiceFixtureLine>) => [line("ANRDUB2810001", "EUCU1000001", TUESDAY, amounts)];

  it("the owner's example: Tarief 200; Fuel 15 % of 200 = 30 replaces 40", async () => {
    const checked = await world.check(outLine({ tarief: 250, fuel: 40, tolB: 30, tunnel: 10 }));

    expect(checked.result.rows[0].marks).toEqual(["COMBINATION_ONLY_IN_TRANO_SINGLE_ROUTE_PRICES"]);
    expect(pricesAt(checked, 2).slice(0, 5)).toEqual([200, 30, null, 18, 6]);
    expect(comparisonsOf(checked, 0)).toMatchObject({
      Tarief: ["250.00", "200.00", "REPLACE", "200.00"],
      Fuel: ["40.00", "30.00", "REPLACE", "30.00"],
      Tol: ["30.00", "18.00", "REPLACE", "18.00"],
      Tunnel: ["10.00", "6.00", "REPLACE", "6.00"],
    });
    expectPreviewIsDownload(checked, 0);
  });

  it("29. the route's Tarief is the Fuel basis — not the Trip's stored Tarief, not an override on it", async () => {
    world.amountsOf.set("out", { ...STORED, tarief: "230", brandstof: "34.50" });
    world.componentsOf.set("out", [
      override(EffectiveComponent.BASE_PRICE, STORED.tarief, "230"),
      ...engineLines(STORED).filter((each) => each.componentCode !== EffectiveComponent.BASE_PRICE),
    ]);

    const checked = await world.check(outLine({ tarief: 230, fuel: 34.5, tolB: 18, tunnel: 6 }));

    expect(pricesAt(checked, 2).slice(0, 2)).toEqual([200, 30]);
    expect(comparisonsOf(checked, 0)).toMatchObject({
      Tarief: ["230.00", "200.00", "REPLACE", "200.00"],
      Fuel: ["34.50", "30.00", "REPLACE", "30.00"],
    });
  });

  it("an override on Toll or Tunnel does not replace the ordinary route's", async () => {
    world.amountsOf.set("out", { ...STORED, tol: "35", tunnel: "2" });
    world.componentsOf.set("out", [
      ...engineLines(STORED),
      override(EffectiveComponent.TOLL, "12", "35"),
      override(EffectiveComponent.TUNNEL, "8", "2"),
    ]);

    const checked = await world.check(outLine({ tarief: 200, fuel: 30, tolB: 35, tunnel: 2 }));

    expect(pricesAt(checked, 2).slice(3, 5)).toEqual([18, 6]);
  });

  it("a lower Excel Tarief, Fuel, Toll and Tunnel are raised to the route's", async () => {
    const checked = await world.check(outLine({ tarief: 150, fuel: 10, tolB: 5, tunnel: 1 }));

    expect(pricesAt(checked, 2).slice(0, 5)).toEqual([200, 30, null, 18, 6]);
  });

  it("30. EK lower in the Excel: raised to the Trip's own", async () => {
    const checked = await world.check(outLine({ tarief: 200, fuel: 30, tolB: 18, tunnel: 6, ek: 30 }));

    expect(checked.cell(2, COLUMN.ek).value).toBe(40);
    expect(comparisonsOf(checked, 0)).toMatchObject({ EK: ["30.00", "40.00", "RAISE", "40.00"] });
  });

  it("31. EK higher in the Excel: kept", async () => {
    const checked = await world.check(outLine({ tarief: 200, fuel: 30, tolB: 18, tunnel: 6, ek: 55 }));

    expect(checked.cell(2, COLUMN.ek).value).toBe(55);
    expect(comparisonsOf(checked, 0)).toMatchObject({ EK: ["55.00", "40.00", "INVOICE_HIGHER", null] });
  });

  it("32/33. Others raised to the Trip's own when lower, kept when higher", async () => {
    const lower = await world.check(outLine({ tarief: 200, fuel: 30, others: 10 }));
    const higher = await world.check(outLine({ tarief: 200, fuel: 30, others: 40 }));

    expect(lower.cell(2, COLUMN.others).value).toBe(25);
    expect(higher.cell(2, COLUMN.others).value).toBe(40);
  });

  it("34. the Backload stays exactly, lower or higher, empty or not", async () => {
    const empty = await world.check(outLine({ tarief: 200, fuel: 30 }));
    const lower = await world.check(outLine({ tarief: 200, fuel: 30, backload: 20 }));
    const higher = await world.check(outLine({ tarief: 200, fuel: 30, backload: 90 }));

    expect([empty, lower, higher].map((checked) => checked.cell(2, COLUMN.backload).value)).toEqual([null, 20, 90]);
    expect(comparisonsOf(lower, 0)).toMatchObject({ Backload: ["20.00", "50.00", "NOT_APPLIED", null] });
  });

  it("35-38. the Remarks exactly as received: no WEL COMBI, no Trano fact, no Custom Property — Others still raised", async () => {
    world.propertiesOf.set("out", ["Flat", "Stop"]);
    world.trips[0] = { ...world.trips[0], internalNotes: "klant belt vooraf" };

    const checked = await world.check(outLine({ tarief: 200, fuel: 30, others: 10, remarks: "tar 869 , Kaai" }));

    expect(checked.cell(2, COLUMN.remarks).value).toBe("tar 869 , Kaai");
    expect(checked.result.rows[0].remarks).toBeNull();
    expect(checked.cell(2, COLUMN.others).value).toBe(25);
  });

  it("41. a Fuel formula becomes the route's percentage on the route's Tarief", async () => {
    // The customer's 10%*L2 on 400 shows 40; on the route's 200 it must show 30.
    const checked = await world.check(outLine({ tarief: 400, fuel: "formula", tolB: 18, tunnel: 6 }));

    expect(checked.cell(2, COLUMN.tarief).value).toBe(200);
    expect(checked.cell(2, COLUMN.fuel).value).toMatchObject({ formula: "15%*L2", result: 30 });
  });

  it("42. checked again: nothing changes a second time", async () => {
    const first = await world.check(outLine({ tarief: 250, fuel: 40, tolB: 30, tunnel: 10, others: 10, ek: 30 }));
    const second = await world.checkFile(first.written);

    expect(pricesAt(second, 2)).toEqual(pricesAt(first, 2));
    expect(second.result.summary).toMatchObject({ correctedCells: 0 });
    expect(second.cell(2, COLUMN.remarks).value).toBe(first.cell(2, COLUMN.remarks).value);
  });

  it("47. changes nothing in Trano: no Trip, snapshot, override or route", async () => {
    world.componentsOf.set("out", [...engineLines(STORED), override(EffectiveComponent.TOLL, "12", "35")]);
    const before = storedState(world);

    await world.check(outLine({ tarief: 250, fuel: 40 }));

    expect(storedState(world)).toBe(before);
  });
});
