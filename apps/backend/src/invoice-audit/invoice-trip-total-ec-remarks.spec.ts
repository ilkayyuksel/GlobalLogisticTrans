import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";

import { EffectiveComponent, resolveEffectivePricing, type EngineAmount } from "../trip-pricing/effective-pricing";
import { aTrip, day, invoiceWorld, type CheckedInvoice, type InvoiceWorld } from "./__fixtures__/invoice-world";
import { buildInvoiceWorkbook, type InvoiceFixtureLine } from "./__fixtures__/invoice-workbook";
import {
  DifferenceKind,
  InvoicePricingStatus,
  type InvoicePricingDifference,
  type InvoiceRowPricing,
} from "./pricing/invoice-reconciliation";
import { EK_ONLY, tripTotalBreakdownOf, tripTotalOf } from "./pricing/trip-total";
import { plannedWrites } from "./workbook/amount-cell-writer";
import { CORRECTED_TEXT_ARGB } from "./workbook/cell-marking";
import type { InvoiceColumn } from "./workbook/invoice-columns";

/**
 * The owner's case (December 2026): `17-11-2026 · DUBANR2821862 · TLLU 1598700
 * · EK 256,29 · EC 4306886` — a line stating an EK and an EC number and nothing
 * else, the only line of a normal transport (a Combination in neither Trano nor
 * the Excel). Its EK is the transport's total:
 *
 *   Trano total = Tarief + Fuel + Tol + Tunnel + Others + EK — never the Backload
 *   new EK      = max(Trano total, Excel EK); an EMPTY EK gets the total
 *
 * and the EC number in its Remarks decides nothing. Only the EK cell is ever
 * written; the Remarks are completed as on any normal line. Synthetic pricing:
 * 200 + 30 + 4,54 + 36,20 + 20 + 10 = 300,74.
 */

const TUESDAY = "2026-11-17";
const BOOKING = "DUBANR2821862";
const COLUMN = {
  tarief: 12,
  fuel: 13,
  backload: 14,
  maut: 15,
  tolB: 16,
  tolFr: 17,
  tunnel: 18,
  others: 19,
  ek: 20,
  remarks: 21,
} as const;
const OTHER_PRICE_COLUMNS = ["tarief", "fuel", "backload", "maut", "tolB", "tolFr", "tunnel", "others"] as const;

/** Trano's stored snapshot for the transport: total 300,74. */
const SNAPSHOT = { tarief: "200", brandstof: "30", tol: "4.54", tunnel: "36.20", others: "20", ek: "10" } as const;

/** Another transport of the week, priced as stated, so the invoice is not this line alone. */
const OTHER: InvoiceFixtureLine = {
  planningDate: day(TUESDAY),
  bookingNumber: "ANRDUB2821000",
  containerNumber: "EUCU 1000001",
  tarief: 200,
  fuel: 30,
};

/** The owner's line, as the EUCON Excel states it: an EK, an EC number, nothing else. */
function ownersLine(overrides: Partial<InvoiceFixtureLine> = {}): InvoiceFixtureLine {
  return {
    planningDate: day(TUESDAY),
    bookingNumber: BOOKING,
    containerNumber: "TLLU 1598700",
    tarief: null,
    fuel: null,
    ek: 256.29,
    remarks: "EC 4306886",
    containerType: null,
    startPoint: null,
    endPoint: null,
    ...overrides,
  };
}

const isRed = (cell: ExcelJS.Cell) =>
  (cell.font as { color?: { argb?: string } } | undefined)?.color?.argb === CORRECTED_TEXT_ARGB;
const ROW = 3;
const ekOf = (checked: CheckedInvoice) => checked.cell(ROW, COLUMN.ek).value;
const ekComparison = (checked: CheckedInvoice) =>
  checked.result.rows[1].comparisons.find((comparison) => comparison.component === "EK");
const otherPriceCells = (checked: CheckedInvoice) =>
  OTHER_PRICE_COLUMNS.map((column) => checked.cell(ROW, COLUMN[column]).value);

describe("the owner's DUBANR2821862: only the EK, compared with Trano's total", () => {
  let world: InvoiceWorld;

  beforeEach(() => {
    world = invoiceWorld();
    world.trips.push(aTrip("other", "ANRDUB2821000", "EUCU1000001", TUESDAY));
    world.trips.push(aTrip("t1", BOOKING, "TLLU1598700", TUESDAY));
    world.amountsOf.set("t1", SNAPSHOT);
  });

  describe("recognised and calculated", () => {
    it("1, 10. an EK line without Tarief and Fuel: the total check applies, the EK raised to 300,74", async () => {
      const checked = await world.check([OTHER, ownersLine()]);

      expect(checked.result.rows[1]).toMatchObject({
        status: "MATCHED",
        trip: { id: "t1" },
        pricingStatus: "PRICING_CORRECTED",
        marks: ["PRICES_MISSING"],
        transportPricesFilled: false,
      });
      expect(checked.result.rows[1].comparisons).toEqual([
        { component: "EK", outcome: "RAISE", excelValue: "256.29", excelCellEmpty: false, tranoValue: "300.74", writtenValue: "300.74" },
      ]);
      expect(ekOf(checked)).toBe(300.74);
      expect(isRed(checked.cell(ROW, COLUMN.ek))).toBe(true);
    });

    it("3, 4. shows the six components added once, and the Backload beside them, never added", async () => {
      const checked = await world.check([OTHER, ownersLine()]);

      expect(checked.result.rows[1].tripTotal).toEqual({
        parts: [
          { component: "Tarief", excelValue: "0.00", excelCellEmpty: true, tranoValue: "200.00", inTotal: true },
          { component: "Fuel", excelValue: "0.00", excelCellEmpty: true, tranoValue: "30.00", inTotal: true },
          { component: "Backload", excelValue: "0.00", excelCellEmpty: true, tranoValue: "0.00", inTotal: false },
          { component: "Tol", excelValue: "0.00", excelCellEmpty: true, tranoValue: "4.54", inTotal: true },
          { component: "Tunnel", excelValue: "0.00", excelCellEmpty: true, tranoValue: "36.20", inTotal: true },
          { component: "Others", excelValue: "0.00", excelCellEmpty: true, tranoValue: "20.00", inTotal: true },
          { component: "EK", excelValue: "256.29", excelCellEmpty: false, tranoValue: "10.00", inTotal: true },
        ],
        tranoTotal: "300.74",
      });
      // Every other line has none.
      expect(checked.result.rows[0].tripTotal).toBeNull();
    });

    /*
     * The EC number: no confirmation looked up through it, no EC line made of
     * it, nothing added or taken off the EK for it. The stored EK already holds
     * the confirmation (or the waiting time) once.
     */
    it.each([
      ["2. no confirmation known for it", () => undefined],
      ["9. its confirmation known, already in the stored EK", (w: InvoiceWorld) =>
        w.confirmations.push({ tripId: "t1", ccNumber: "4306886", amount: new Prisma.Decimal("8") })],
      ["8. a confirmation of another number on the Trip", (w: InvoiceWorld) =>
        w.confirmations.push({ tripId: "t1", ccNumber: "4300000", amount: new Prisma.Decimal("8") })],
    ])("%s: exactly the same total and the same EK", async (_label, arrange) => {
      arrange(world);

      const checked = await world.check([OTHER, ownersLine()]);

      expect(ekComparison(checked)).toMatchObject({ outcome: "RAISE", tranoValue: "300.74", writtenValue: "300.74" });
      expect(ekOf(checked)).toBe(300.74);
      expect(otherPriceCells(checked)).toEqual(OTHER_PRICE_COLUMNS.map(() => null));
    });

    it("7. another EC number, two of them, or none at all: the same calculation", async () => {
      const outcomes = [];

      for (const remarks of ["EC 4306886", "EC 1234567", "EC 4306886,EC 4306887", ""]) {
        const checked = await world.check([OTHER, ownersLine({ remarks })]);

        outcomes.push([ekComparison(checked), ekOf(checked), otherPriceCells(checked)]);
      }

      expect(new Set(outcomes.map((outcome) => JSON.stringify(outcome))).size).toBe(1);
    });

    it("5, 6. Others sums every priced Custom Property; EK holds the higher of waiting time and confirmations once", () => {
      const line = (componentCode: string, amount: string, customPropertyId: string | null = null): EngineAmount => ({
        componentCode,
        amount: new Prisma.Decimal(amount),
        customPropertyId,
        description: componentCode,
        unitPrice: null,
      });
      const pricing = resolveEffectivePricing(
        [
          line(EffectiveComponent.BASE_PRICE, "200"),
          line(EffectiveComponent.FUEL_SURCHARGE, "30"),
          line(EffectiveComponent.TOLL, "4.54"),
          line(EffectiveComponent.TUNNEL, "36.20"),
          line(EffectiveComponent.CUSTOM_PROPERTY, "12.50", "flat"),
          line(EffectiveComponent.CUSTOM_PROPERTY, "7.50", "stop"),
          line(EffectiveComponent.COMBINATION, "50"),
          line(EffectiveComponent.WAITING_TIME, "10"),
          line(EffectiveComponent.COST_CONFIRMATION, "8"),
        ],
        [],
      );

      expect([pricing.others.toFixed(2), pricing.ek.toFixed(2)]).toEqual(["20.00", "10.00"]);
      // 200 + 30 + 4,54 + 36,20 + 20 + 10: no Backload, no confirmation beside the EK.
      expect(tripTotalOf(pricing).toFixed(2)).toBe("300.74");
      expect(tripTotalBreakdownOf([], pricing).parts.find((part) => part.component === "Backload")).toMatchObject({
        inTotal: false,
      });
    });

    it("an override stands in the total as the effective pricing resolves it", () => {
      const pricing = resolveEffectivePricing(
        [{ componentCode: EffectiveComponent.BASE_PRICE, amount: new Prisma.Decimal("200"), customPropertyId: null, description: "", unitPrice: null }],
        [{ componentCode: EffectiveComponent.BASE_PRICE, amount: new Prisma.Decimal("250") }],
      );

      expect(tripTotalOf(pricing).toFixed(2)).toBe("250.00");
    });
  });

  describe("an EK the Excel states", () => {
    it("11. higher than Trano's total: stays, never lowered, not red", async () => {
      const checked = await world.check([OTHER, ownersLine({ ek: 350 })]);

      expect(ekOf(checked)).toBe(350);
      expect(isRed(checked.cell(ROW, COLUMN.ek))).toBe(false);
      expect(ekComparison(checked)).toMatchObject({ outcome: "INVOICE_HIGHER", tranoValue: "300.74", writtenValue: null });
      expect(checked.result.rows[1].pricingStatus).toBe("INVOICE_HIGHER");
    });

    it("12. equal to it: nothing written", async () => {
      const checked = await world.check([OTHER, ownersLine({ ek: 300.74 })]);

      expect(ekOf(checked)).toBe(300.74);
      expect(isRed(checked.cell(ROW, COLUMN.ek))).toBe(false);
      expect(checked.result.rows[1]).toMatchObject({ pricingStatus: "MATCHED_NO_CHANGES", differences: [] });
    });

    it("13. €0,00 written by the customer is a figure: raised like any other", async () => {
      const checked = await world.check([OTHER, ownersLine({ ek: 0 })]);

      expect(ekComparison(checked)).toMatchObject({ outcome: "RAISE", excelValue: "0.00", excelCellEmpty: false });
      expect(ekOf(checked)).toBe(300.74);
    });
  });

  describe("an empty EK", () => {
    it("14. gets Trano's whole total", async () => {
      const checked = await world.check([OTHER, ownersLine({ ek: null })]);

      expect(ekComparison(checked)).toMatchObject({ outcome: "RAISE", excelCellEmpty: true, writtenValue: "300.74" });
      expect(ekOf(checked)).toBe(300.74);
      expect(otherPriceCells(checked)).toEqual(OTHER_PRICE_COLUMNS.map(() => null));
    });

    it("15. gets a reliable total of €0,00 too", async () => {
      world.amountsOf.delete("t1");
      world.zeroPriced.add("t1");

      const checked = await world.check([OTHER, ownersLine({ ek: null })]);

      expect(ekComparison(checked)).toMatchObject({ outcome: "RAISE", excelCellEmpty: true, tranoValue: "0.00", writtenValue: "0.00" });
      expect(ekOf(checked)).toBe(0);
    });

    it("18. is not a €0,00 the customer wrote: that one stays as it is against a total of €0,00", async () => {
      world.amountsOf.delete("t1");
      world.zeroPriced.add("t1");

      const checked = await world.check([OTHER, ownersLine({ ek: 0 })]);

      expect(checked.result.rows[1]).toMatchObject({ pricingStatus: "MATCHED_NO_CHANGES", differences: [] });
      expect(ekOf(checked)).toBe(0);
      expect(isRed(checked.cell(ROW, COLUMN.ek))).toBe(false);
    });

    it.each([
      ["16. no snapshot at all", (w: InvoiceWorld) => w.unpriced.add("t1")],
      ["17. a snapshot nobody can rely on", (w: InvoiceWorld) => w.unreliable.add("t1")],
    ])("%s: nothing filled, nothing written, the existing warning", async (_label, arrange) => {
      arrange(world);

      const checked = await world.check([OTHER, ownersLine({ ek: null })]);

      expect(checked.result.rows[1]).toMatchObject({ pricingStatus: "PRICE_UNRELIABLE", differences: [], tripTotal: null });
      expect(ekOf(checked)).toBeNull();
      expect(otherPriceCells(checked)).toEqual(OTHER_PRICE_COLUMNS.map(() => null));
      expect(checked.result.markedRowNumbers).toContain(ROW);
    });
  });

  describe("only the EK is ever written", () => {
    it.each(OTHER_PRICE_COLUMNS)("19-24. %s stays empty although Trano holds a figure for it", async (column) => {
      const checked = await world.check([OTHER, ownersLine()]);

      expect(checked.cell(ROW, COLUMN[column]).value).toBeNull();
      expect(isRed(checked.cell(ROW, COLUMN[column]))).toBe(false);
    });

    it("25, 28, 33, 34. the file read back from its bytes differs from the received one in the EK and Remarks values alone", async () => {
      world.propertiesOf.set("t1", ["Flat"]);
      const received = await buildInvoiceWorkbook({ lines: [OTHER, ownersLine()], fuelPercentage: 15 });
      const before = new ExcelJS.Workbook();

      await before.xlsx.load(received as unknown as ArrayBuffer);

      const checked = await world.checkFile(received);
      const changedColumns = [];

      for (let column = 1; column <= COLUMN.remarks; column += 1) {
        const was = before.worksheets[0].getRow(ROW).getCell(column).value;

        if (JSON.stringify(was) !== JSON.stringify(checked.cell(ROW, column).value)) {
          changedColumns.push(column);
        }
      }

      expect(changedColumns).toEqual([COLUMN.ek, COLUMN.remarks]);
      // The preview's figure is the file's: one examination answers both.
      expect(ekComparison(checked)?.writtenValue).toBe("300.74");
      expect(ekOf(checked)).toBe(300.74);
      // The EC number stays, the customer's text first.
      expect(checked.cell(ROW, COLUMN.remarks).value).toBe("EC 4306886,flat");
      expect(checked.receivedUnchanged).toBe(true);
    });

    it("26. formulas in the other price fields and the totals row are kept", async () => {
      const lines = [{ ...OTHER, fuel: "formula" as const }, ownersLine(), { ...OTHER, bookingNumber: "ANRDUB2821001", containerNumber: "EUCU 1000002", fuel: "formula" as const }];
      world.trips.push(aTrip("third", "ANRDUB2821001", "EUCU1000002", TUESDAY));
      // Their formulas calculate exactly what Trano holds, so nothing touches them.
      world.amountsOf.set("other", { brandstof: "20" });
      world.amountsOf.set("third", { brandstof: "20" });
      const received = await buildInvoiceWorkbook({ lines, fuelPercentage: 10, sharedFuelFormula: true });

      const checked = await world.checkFile(received);
      const totalsRow = 2 + lines.length;

      expect([checked.cell(2, COLUMN.fuel).formula, checked.cell(4, COLUMN.fuel).formula]).toEqual(["10%*L2", "10%*L4"]);
      expect(checked.cell(ROW, COLUMN.fuel).value).toBeNull();
      for (const column of OTHER_PRICE_COLUMNS) {
        expect(checked.cell(totalsRow, COLUMN[column]).formula).toMatch(/^SUM\(/);
      }
      expect(ekOf(checked)).toBe(300.74);
    });

    it("27. a write planned for any other component is stopped centrally", () => {
      const write = (column: InvoiceColumn): InvoicePricingDifference => ({
        component: column,
        kind: DifferenceKind.RAISE,
        column,
        invoiceValue: null,
        expectedValue: new Prisma.Decimal(10),
        difference: new Prisma.Decimal(10),
        correctionRowNumber: ROW,
        correctedValue: new Prisma.Decimal(10),
        keepsFormula: false,
        write: { kind: "VALUE", value: new Prisma.Decimal(10) },
        problem: null,
      });
      const outcome: InvoiceRowPricing = {
        rowNumber: ROW,
        status: InvoicePricingStatus.PRICING_CORRECTED,
        differences: [...OTHER_PRICE_COLUMNS, "ek" as const].map(write),
        reliability: null,
        onlyWritableColumns: EK_ONLY,
      };

      expect(plannedWrites(outcome).map((planned) => planned.column)).toEqual(["ek"]);
      // Without the limit every one of them would have reached a cell.
      expect(plannedWrites({ ...outcome, onlyWritableColumns: undefined })).toHaveLength(OTHER_PRICE_COLUMNS.length + 1);
    });
  });

  describe("Remarks", () => {
    beforeEach(() => {
      world.trips.splice(1, 1, aTrip("t1", BOOKING, "TLLU1598700", TUESDAY, { internalNotes: "klant belt vooraf" }));
      world.propertiesOf.set("t1", ["Flat", "Stop"]);
    });

    it("29, 30. the Trip's own words and Custom Properties added behind the customer's, the EC number kept", async () => {
      const checked = await world.check([OTHER, ownersLine({ remarks: "tar 869,EC 4306886" })]);

      expect(checked.cell(ROW, COLUMN.remarks).value).toBe("tar 869,EC 4306886,flat,stop,klant belt vooraf");
      expect(checked.result.rows[1].remarks).toMatchObject({ added: ["flat", "stop", "klant belt vooraf"] });
    });

    it("31, 35. a second check adds no Remarks again and raises the EK no further", async () => {
      const first = await world.check([OTHER, ownersLine()]);
      const again = await world.checkFile(first.written);

      expect(again.cell(ROW, COLUMN.remarks).value).toBe(first.cell(ROW, COLUMN.remarks).value);
      expect(again.result.rows[1]).toMatchObject({ remarks: null, pricingStatus: "MATCHED_NO_CHANGES", differences: [] });
      expect(again.cell(ROW, COLUMN.ek).value).toBe(300.74);
      expect(otherPriceCells(again)).toEqual(OTHER_PRICE_COLUMNS.map(() => null));
    });

    it("32. a Combination only in Trano keeps its exception: no total, no Trano Remarks", async () => {
      world.trips.splice(1, 1, aTrip("t1", BOOKING, "TLLU1598700", TUESDAY, { tripGroupId: "group-1", internalNotes: "klant belt vooraf" }));
      world.amountsOf.delete("t1");
      world.backloadOf.set("t1", "50");

      const checked = await world.check([OTHER, ownersLine()]);

      expect(checked.result.rows[1].marks).toEqual(expect.arrayContaining(["COMBINATION_ONLY_IN_TRANO"]));
      expect(checked.result.rows[1].tripTotal).toBeNull();
      expect(checked.result.rows[1].remarks).toBeNull();
      expect([ekOf(checked), checked.cell(ROW, COLUMN.remarks).value]).toEqual([256.29, "EC 4306886"]);
      expect(otherPriceCells(checked)).toEqual(OTHER_PRICE_COLUMNS.map(() => null));
    });
  });

  it("36. leaves every Trip, snapshot, confirmation and Custom Property exactly as it was", async () => {
    world.confirmations.push({ tripId: "t1", ccNumber: "4306886", amount: new Prisma.Decimal("8") });
    world.propertiesOf.set("t1", ["Flat"]);
    const state = () =>
      JSON.stringify([world.trips, world.confirmations, [...world.amountsOf], [...world.propertiesOf], [...world.ekOf]]);
    const before = state();

    const first = await world.check([OTHER, ownersLine()]);
    await world.checkFile(first.written);

    expect(state()).toBe(before);
  });
});
