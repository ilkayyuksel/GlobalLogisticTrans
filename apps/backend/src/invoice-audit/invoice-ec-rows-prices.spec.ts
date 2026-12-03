import { Prisma } from "@prisma/client";

import { aTrip, day, invoiceWorld, type InvoiceWorld } from "./__fixtures__/invoice-world";
import type { InvoiceFixtureLine } from "./__fixtures__/invoice-workbook";
import { CORRECTED_TEXT_ARGB } from "./workbook/cell-marking";

/**
 * Week 41 R53–R54: two EC lines of one transport — ANRDUB2812770, 6 October,
 * EC 4220981 (EK 110) and EC 4220982 (EK 70). Trano holds the transport
 * (Tarief 200, Fuel 30) with both confirmations, so its EK is 180.
 *
 * The EC lines keep their own numbers and amounts:
 *   * lines stating the container ARE the transport's line, over both rows
 *     (`ec-transport-lines.ts`). They state no Tarief and no Fuel, so neither
 *     is filled from Trano and the lines are marked (owner, November 2026).
 *     Their EK is the transport's TOTAL, compared with Trano's (owner, December
 *     2026, `trip-total.ts`): the EC numbers decide nothing. A raise two rows
 *     share cannot be placed on one, so it is not written;
 *   * lines stating none are EC charges, and the transport is added as its own
 *     line (`missing/`), carrying only the EK they do not already charge.
 */

const TUESDAY = "2026-10-06";
const BOOKING = "ANRDUB2812770";
const CONTAINER = "PVDU1106430";
const COLUMN = { container: 6, tarief: 12, fuel: 13, ek: 20, remarks: 21 } as const;

function ecLine(ccNumber: string, ek: number, container: string): InvoiceFixtureLine {
  return {
    planningDate: day(TUESDAY),
    bookingNumber: BOOKING,
    containerNumber: container === "" ? "" : `${container.slice(0, 4)} ${container.slice(4)}`,
    tarief: null,
    ek,
    remarks: `EC ${ccNumber}`,
    containerType: null,
    startPoint: null,
    endPoint: null,
  };
}

/** Another transport of the week, so the invoice has a period. */
const OTHER: InvoiceFixtureLine = {
  planningDate: day(TUESDAY),
  bookingNumber: "ANRDUB2810001",
  containerNumber: "EUCU 1000001",
  tarief: 200,
  fuel: 30,
};

const isRed = (cell: { font?: { color?: { argb?: string } } }) => cell.font?.color?.argb === CORRECTED_TEXT_ARGB;

describe("EC lines that are a transport's line, stating no Tarief or Fuel", () => {
  let world: InvoiceWorld;

  beforeEach(() => {
    world = invoiceWorld();
    world.trips.push(aTrip("other", "ANRDUB2810001", "EUCU1000001", TUESDAY));
    world.trips.push(aTrip("bousbecque", BOOKING, CONTAINER, TUESDAY));
    world.confirmations.push(
      { tripId: "bousbecque", ccNumber: "4220981", amount: new Prisma.Decimal(110) },
      { tripId: "bousbecque", ccNumber: "4220982", amount: new Prisma.Decimal(70) },
    );
    world.ekOf.set("bousbecque", "180");
  });

  const paymentsOf = (result: Awaited<ReturnType<InvoiceWorld["check"]>>["result"]) =>
    result.payments.filter((payment) => payment.tripId === "bousbecque");

  it("1. one EC line stating the whole transport: no price filled, marked, its EK raised to the total, its EC number kept", async () => {
    world.confirmations.splice(1, 1);
    world.ekOf.set("bousbecque", "110");

    const { result, cell } = await world.check([OTHER, ecLine("4220981", 110, CONTAINER)]);

    expect(result.rows[1]).toMatchObject({ status: "MATCHED", trip: { id: "bousbecque" }, transportPricesFilled: false, marks: ["PRICES_MISSING"] });
    // 200 + 30 + EK 110 = 340: the EC number neither adds nor removes anything.
    expect([cell(3, COLUMN.tarief).value, cell(3, COLUMN.fuel).value, cell(3, COLUMN.ek).value]).toEqual([null, null, 340]);
    expect(isRed(cell(3, COLUMN.ek))).toBe(true);
    expect(result.markedRowNumbers).toContain(3);
    expect(cell(3, COLUMN.remarks).value).toBe("EC 4220981");
  });

  describe("2, 4, 5. two EC lines of the transport stating its container, no other line of it", () => {
    async function checked() {
      return world.check([OTHER, ecLine("4220981", 110, CONTAINER), ecLine("4220982", 70, CONTAINER)]);
    }

    it("do not block each other: one transport over both rows, no price filled, both marked", async () => {
      const { result, cell } = await checked();

      expect(result.rows.slice(1).map((row) => [row.status, row.trip?.id, row.sharedKeyRowNumbers])).toEqual([
        ["MATCHED", "bousbecque", [4]],
        ["MATCHED", "bousbecque", [3]],
      ]);
      expect([cell(3, COLUMN.tarief).value, cell(3, COLUMN.fuel).value]).toEqual([null, null]);
      expect([cell(4, COLUMN.tarief).value, cell(4, COLUMN.fuel).value]).toEqual([null, null]);
      expect(result.markedRowNumbers).toEqual(expect.arrayContaining([3, 4]));
      expect(result.missingTrips).toEqual([]);
      expect(paymentsOf(result)).toEqual([expect.objectContaining({ payable: false, rowNumbers: [3, 4] })]);
    });

    it("keep EK 110 and EK 70 and their EC numbers: together they are short of the total, which neither row can carry alone", async () => {
      const { result, cell } = await checked();

      expect([cell(3, COLUMN.ek).value, cell(4, COLUMN.ek).value]).toEqual([110, 70]);
      expect([cell(3, COLUMN.remarks).value, cell(4, COLUMN.remarks).value]).toEqual(["EC 4220981", "EC 4220982"]);
      // Compared over both rows: 110 + 70 against Trano's total 200 + 30 + 180 = 410.
      expect(result.rows[1].comparisons.find((comparison) => comparison.component === "EK")).toMatchObject({
        outcome: "NOT_PLACEABLE",
        excelValue: "180.00",
        tranoValue: "410.00",
      });
      expect(result.rows.slice(1).map((row) => row.pricingStatus)).toEqual(["NOT_DISTRIBUTABLE", "NOT_DISTRIBUTABLE"]);
    });

    it("6. compare the EK with the total and leave the missing Tarief and Fuel out of the comparison", async () => {
      const { result } = await checked();

      expect(result.rows[1].comparisons).toEqual([
        { component: "EK", outcome: "NOT_PLACEABLE", excelValue: "180.00", excelCellEmpty: false, tranoValue: "410.00", writtenValue: null },
      ]);
    });

    it("10. add nothing more when the corrected file is checked again", async () => {
      const first = await checked();
      const again = await world.checkFile(first.written);

      expect(again.result.missingTrips).toEqual([]);
      expect(again.result.rows.slice(1).map((row) => [row.pricingStatus, row.remarks])).toEqual([
        ["NOT_DISTRIBUTABLE", null],
        ["NOT_DISTRIBUTABLE", null],
      ]);
      expect([again.cell(3, COLUMN.tarief).value, again.cell(3, COLUMN.ek).value, again.cell(4, COLUMN.ek).value]).toEqual([
        null, 110, 70,
      ]);
    });
  });

  it("3. two EC lines beside the transport's own line: no second set of prices, no added line", async () => {
    const transportLine: InvoiceFixtureLine = { ...ecLine("", 0, CONTAINER), tarief: 200, fuel: 30, ek: null, remarks: "", containerType: "45PH", startPoint: undefined, endPoint: undefined };

    const { result, cell } = await world.check([OTHER, transportLine, ecLine("4220981", 110, CONTAINER), ecLine("4220982", 70, CONTAINER)]);

    expect(result.rows.slice(1).map((row) => row.trip?.id)).toEqual(["bousbecque", "bousbecque", "bousbecque"]);
    expect(result.rows.slice(1).map((row) => row.pricingStatus)).toEqual(["MATCHED_NO_CHANGES", "MATCHED_NO_CHANGES", "MATCHED_NO_CHANGES"]);
    expect([cell(4, COLUMN.tarief).value, cell(5, COLUMN.tarief).value]).toEqual([null, null]);
    expect(result.missingTrips).toEqual([]);
    expect(paymentsOf(result)).toHaveLength(1);
  });

  /** Week 41 as sent: R53-R54 state no container. They are the transport's line all the same. */
  it("4. two EC lines stating no container: one transport over both, no price filled, the container filled in", async () => {
    const { result, cell } = await world.check([OTHER, ecLine("4220981", 110, ""), ecLine("4220982", 70, "")]);

    expect(result.rows.slice(1).map((row) => [row.status, row.trip?.id, row.sharedKeyRowNumbers])).toEqual([
      ["MATCHED", "bousbecque", [4]],
      ["MATCHED", "bousbecque", [3]],
    ]);
    expect([cell(3, COLUMN.tarief).value, cell(3, COLUMN.fuel).value, cell(4, COLUMN.tarief).value]).toEqual([null, null, null]);
    expect([cell(3, COLUMN.container).value, cell(4, COLUMN.container).value]).toEqual([CONTAINER, CONTAINER]);
    expect([cell(3, COLUMN.ek).value, cell(4, COLUMN.ek).value]).toEqual([110, 70]);
    expect(result.missingTrips).toEqual([]);
    expect(paymentsOf(result)).toEqual([expect.objectContaining({ payable: false, rowNumbers: [3, 4] })]);
  });

  it("7. keeps a really ambiguous transport ambiguous: nothing priced, the EC number choosing nothing", async () => {
    world.trips.push(aTrip("twin", BOOKING, "PVDU1106431", TUESDAY));

    const { result, cell } = await world.check([OTHER, ecLine("4220981", 110, "PVDU9999999"), ecLine("4220982", 70, "PVDU9999999")]);

    expect(result.rows.slice(1).map((row) => row.status)).toEqual(["AMBIGUOUS", "AMBIGUOUS"]);
    expect([cell(3, COLUMN.tarief).value, cell(4, COLUMN.tarief).value]).toEqual([null, null]);
    expect(result.missingTrips).toEqual([]);
  });

  it("8. invents no price when the stored one cannot be relied on", async () => {
    world.unreliable.add("bousbecque");

    const { result, cell } = await world.check([OTHER, ecLine("4220981", 110, CONTAINER), ecLine("4220982", 70, CONTAINER)]);

    expect(result.rows.slice(1).map((row) => [row.status, row.pricingStatus])).toEqual([
      ["MATCHED", "PRICE_UNRELIABLE"],
      ["MATCHED", "PRICE_UNRELIABLE"],
    ]);
    expect([cell(3, COLUMN.tarief).value, cell(3, COLUMN.ek).value]).toEqual([null, 110]);
    expect(paymentsOf(result)).toEqual([expect.objectContaining({ payable: false })]);
  });

  it("9. writes no price and keeps the EC information, the Remarks and the customer's formats", async () => {
    const { cell, receivedUnchanged } = await world.check([
      OTHER,
      { ...ecLine("4220981", 110, CONTAINER), remarks: "tar 869,EC 4220981" },
      ecLine("4220982", 70, CONTAINER),
    ]);

    expect(cell(3, COLUMN.tarief).value).toBeNull();
    expect(cell(3, COLUMN.tarief).numFmt).toContain("€");
    expect(cell(3, COLUMN.remarks).value).toBe("tar 869,EC 4220981");
    expect(cell(4, COLUMN.remarks).value).toBe("EC 4220982");
    expect(receivedUnchanged).toBe(true);
  });
});
