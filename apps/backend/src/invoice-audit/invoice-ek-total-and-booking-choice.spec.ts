import ExcelJS from "exceljs";
import { Prisma, type Trip } from "@prisma/client";

import { resolveEffectivePricing, type EngineAmount } from "../trip-pricing/effective-pricing";
import { aTrip, day, invoiceWorld, type CheckedInvoice, type InvoiceWorld } from "./__fixtures__/invoice-world";
import { buildInvoiceWorkbook, type InvoiceFixtureLine } from "./__fixtures__/invoice-workbook";
import { tripTotalOf } from "./pricing/invoice-reconciliation";
import { isYellowFill } from "./workbook/cell-comparison";
import { CORRECTED_TEXT_ARGB } from "./workbook/cell-marking";
import { toPlanningDate } from "./workbook/invoice-sheet";

/**
 * Two changes to the Excel invoice check (owner, 30 November 2026), through the
 * whole check — matched, priced, written and read back from the file's bytes.
 *
 *   PART 1  a normal Trip's line stating no Tarief and no Fuel, only its EK:
 *           EK new = MAX(Trano total, Excel EK), the total being
 *           Tarief + Fuel + Toll + Tunnel + Others + EK — never the Backload —
 *           and the EK the ONLY cell written;
 *   PART 2  several Trips sharing two of a line's values: the one holding the
 *           line's own booking is its Trip; its container and date are written
 *           over the line's where they differ.
 */

const TUESDAY = "2026-10-06";
const COLUMN = {
  planningDate: 1,
  bookingNumber: 5,
  container: 6,
  tarief: 12,
  fuel: 13,
  backload: 14,
  tolB: 16,
  tunnel: 18,
  others: 19,
  ek: 20,
  remarks: 21,
} as const;
const PRICE_COLUMNS = [COLUMN.tarief, COLUMN.fuel, COLUMN.backload, COLUMN.tolB, COLUMN.tunnel, COLUMN.others];
const LAST_COLUMN = 21;

const isRed = (cell: { font?: { color?: { argb?: string } } }) => cell.font?.color?.argb === CORRECTED_TEXT_ARGB;

function expectWholeRowYellow(checked: CheckedInvoice, rowNumber: number): void {
  for (let column = 1; column <= LAST_COLUMN; column += 1) {
    expect(isYellowFill(checked.cell(rowNumber, column).style.fill)).toBe(true);
  }
}

/** Every stored fact the check could touch, as plain data, held against itself afterwards. */
function storedState(world: InvoiceWorld): string {
  return JSON.stringify({
    trips: world.trips,
    amounts: [...world.amountsOf],
    lines: [...world.componentsOf],
    backload: [...world.backloadOf],
    ek: [...world.ekOf],
    confirmations: world.confirmations,
    properties: [...world.propertiesOf],
    unpriced: [...world.unpriced],
  });
}

/*
 * ── PART 1: ONLY AN AMOUNT IN EK ────────────────────────────────────────────
 */
describe("a normal Trip's line stating only its EK: the EK against Trano's total", () => {
  /** Tarief 800 + Fuel 104 + Toll 45 + Tunnel 20 + Others 30 + EK 40 = 1 039 — the Backload 0. */
  const STORED = { tarief: "800", brandstof: "104", tol: "45", tunnel: "20", others: "30", ek: "40" };
  const TOTAL = 1039;
  let world: InvoiceWorld;

  const ekLine = (ek: number | null, amounts: Partial<InvoiceFixtureLine> = {}): InvoiceFixtureLine => ({
    planningDate: day(TUESDAY),
    bookingNumber: "ANRDUB2810001",
    containerNumber: "EUCU 1000001",
    tarief: null,
    fuel: null,
    ek,
    ...amounts,
  });
  const ekOf = (checked: CheckedInvoice) => checked.result.rows[0].comparisons.find((each) => each.component === "EK");

  beforeEach(() => {
    world = invoiceWorld();
    world.trips.push(aTrip("t1", "ANRDUB2810001", "EUCU1000001", TUESDAY));
    world.amountsOf.set("t1", STORED);
  });

  describe("1/2/12. the total", () => {
    const engine = (componentCode: string, amount: string): EngineAmount => ({
      componentCode,
      amount: new Prisma.Decimal(amount),
      customPropertyId: componentCode === "CUSTOM_PROPERTY" ? `property-${amount}` : null,
      description: componentCode,
      unitPrice: null,
    });

    it("adds Tarief, Fuel, Toll, Tunnel, every Others line and the final EK — never the Backload", () => {
      const pricing = resolveEffectivePricing(
        [
          engine("BASE_PRICE", "800"),
          engine("FUEL_SURCHARGE", "104"),
          engine("COMBINATION", "50"),
          engine("TOLL", "45"),
          engine("TUNNEL", "20"),
          // Two priced Custom Properties: Others is their sum, counted once.
          engine("CUSTOM_PROPERTY", "10"),
          engine("CUSTOM_PROPERTY", "20"),
          engine("COST_CONFIRMATION", "40"),
        ],
        [],
      );

      expect(pricing.backload.toFixed(2)).toBe("50.00");
      expect(tripTotalOf(pricing).toFixed(2)).toBe("1039.00");
    });

    it("13. a waiting time higher than the confirmations is the EK once, never added to them", () => {
      const pricing = resolveEffectivePricing(
        [engine("BASE_PRICE", "800"), engine("WAITING_TIME", "55"), engine("COST_CONFIRMATION", "40")],
        [],
      );

      // EK = max(55, 40) = 55, not 95.
      expect(tripTotalOf(pricing).toFixed(2)).toBe("855.00");
    });

    it("uses an operator's override as the effective component", () => {
      const pricing = resolveEffectivePricing([engine("BASE_PRICE", "800"), engine("TOLL", "45")], [
        { componentCode: "BASE_PRICE", amount: new Prisma.Decimal(900) },
      ]);

      expect(tripTotalOf(pricing).toFixed(2)).toBe("945.00");
    });
  });

  it("3/6-11/37. Trano higher: only the EK is raised, in red; every other price cell stays as it was", async () => {
    const checked = await world.check([ekLine(1000, { backload: 7, tolB: 3, others: 2 })]);

    expect(ekOf(checked)).toMatchObject({ excelValue: "1000.00", tranoValue: "1039.00", outcome: "RAISE", writtenValue: "1039.00" });
    expect(checked.result.rows[0].differences.map((each) => each.component)).toEqual(["EK"]);
    expect(checked.cell(2, COLUMN.ek).value).toBe(TOTAL);
    expect(isRed(checked.cell(2, COLUMN.ek))).toBe(true);
    // Tarief, Fuel, Backload, Toll, Tunnel, Others: exactly as stated, empty ones empty.
    expect(PRICE_COLUMNS.map((column) => checked.cell(2, column).value)).toEqual([null, null, 7, 3, null, 2]);
    expect(PRICE_COLUMNS.some((column) => isRed(checked.cell(2, column)))).toBe(false);
  });

  it("4. Excel higher: the EK stays", async () => {
    const checked = await world.check([ekLine(1250)]);

    expect(ekOf(checked)).toMatchObject({ outcome: "INVOICE_HIGHER", writtenValue: null });
    expect(checked.cell(2, COLUMN.ek).value).toBe(1250);
    expect(isRed(checked.cell(2, COLUMN.ek))).toBe(false);
  });

  it("5. equal: no change", async () => {
    const checked = await world.check([ekLine(TOTAL)]);

    expect(ekOf(checked)).toMatchObject({ outcome: "UNCHANGED", writtenValue: null });
    expect(checked.cell(2, COLUMN.ek).value).toBe(TOTAL);
    expect(checked.result.summary).toMatchObject({ correctedCells: 0 });
  });

  it("an empty EK is compared as zero and filled with the total", async () => {
    const checked = await world.check([ekLine(null)]);

    expect(checked.cell(2, COLUMN.ek).value).toBe(TOTAL);
  });

  it("14. no usable Trano price: no EK change, nothing filled, the row marked", async () => {
    world.unpriced.add("t1");

    const checked = await world.check([ekLine(1000)]);

    expect([...PRICE_COLUMNS, COLUMN.ek].map((column) => checked.cell(2, column).value)).toEqual([null, null, null, null, null, null, 1000]);
    expectWholeRowYellow(checked, 2);
  });

  it("15. a valid price of €0 is a price: an EK of 0 against a total of 0 stays, unchanged", async () => {
    world.zeroPriced.add("t1");
    world.amountsOf.delete("t1");

    const checked = await world.check([ekLine(0)]);

    // Compared, priced and agreeing: no difference, nothing written. A
    // component neither side charges is not listed in the preview.
    expect(checked.result.rows[0]).toMatchObject({ pricingStatus: "MATCHED_NO_CHANGES", differences: [] });
    expect(ekOf(checked)).toBeUndefined();
    expect(checked.cell(2, COLUMN.ek).value).toBe(0);

    // The same €0 price against an EK of 50: kept, never lowered.
    const higher = await world.check([ekLine(50)]);

    expect(ekOf(higher)).toMatchObject({ tranoValue: "0.00", outcome: "INVOICE_HIGHER", writtenValue: null });
    expect(higher.cell(2, COLUMN.ek).value).toBe(50);
  });

  it("16/43. the preview's EK decision is the download's cell", async () => {
    const checked = await world.check([ekLine(1000)]);
    const decision = ekOf(checked)!;

    expect(checked.cell(2, COLUMN.ek).value).toBe(Number(decision.writtenValue));
    expect(checked.result.summary.correctedCells).toBe(1);
  });

  it("17. a formula in another price cell is kept exactly", async () => {
    const received = await buildInvoiceWorkbook({ lines: [ekLine(1000)] });
    const book = new ExcelJS.Workbook();

    await book.xlsx.load(received as unknown as ArrayBuffer);
    book.worksheets[0].getRow(2).getCell(COLUMN.others).value = { formula: "5*2", result: 10 };
    const withFormula = Buffer.from(await book.xlsx.writeBuffer());

    const checked = await world.checkFile(withFormula);

    expect(checked.cell(2, COLUMN.others).value).toMatchObject({ formula: "5*2", result: 10 });
    expect(checked.cell(2, COLUMN.ek).value).toBe(TOTAL);
  });

  it("checked again: no second raise", async () => {
    const first = await world.check([ekLine(1000)]);
    const second = await world.checkFile(first.written);

    expect(second.cell(2, COLUMN.ek).value).toBe(TOTAL);
    expect(second.result.summary).toMatchObject({ correctedCells: 0 });
  });

  it("changes nothing in Trano", async () => {
    const before = storedState(world);

    await world.check([ekLine(1000)]);

    expect(storedState(world)).toBe(before);
  });
});

/*
 * ── PART 2: THE BOOKING NUMBER DECIDES ──────────────────────────────────────
 * The owner's case: the Excel line states ANRDUB2829800 with EUCU4542336 on
 * 09/11/2026. Trano has two finished Trips sharing two of those values:
 *
 *   ANRDUB2829800 · EUCU4582046 · 09/11/2026 — date + booking
 *   ANRDUB2830348 · EUCU4542336 · 09/11/2026 — date + container
 *
 * The first holds the line's own booking: it is the line's Trip.
 */
describe("several finished Trips sharing two of a line's values: the line's own booking decides", () => {
  const DAY = "2026-11-09";
  const OWN = { id: "own", booking: "ANRDUB2829800", container: "EUCU4582046" };
  const OTHER = { id: "other", booking: "ANRDUB2830348", container: "EUCU4542336" };
  let world: InvoiceWorld;

  const lineOf = (overrides: Partial<InvoiceFixtureLine> = {}): InvoiceFixtureLine => ({
    planningDate: day(DAY),
    bookingNumber: OWN.booking,
    containerNumber: "EUCU 4542336",
    tarief: 200,
    fuel: 30,
    ...overrides,
  });
  const trip = (each: { id: string; booking: string; container: string }, overrides: Partial<Trip> = {}) =>
    aTrip(each.id, each.booking, each.container, DAY, overrides);

  beforeEach(() => {
    world = invoiceWorld();
    world.trips.push(trip(OWN), trip(OTHER));
  });

  it("18/19/20. chooses the Trip holding the line's booking, and its container", async () => {
    const checked = await world.check([lineOf()]);
    const row = checked.result.rows[0];

    expect(row).toMatchObject({
      status: "MATCHED",
      trip: { id: "own", bookingNumber: OWN.booking, containerNumber: OWN.container },
      containerCorrection: { invoiceContainerNumber: "EUCU 4542336", tripContainerNumber: OWN.container },
      bookingCorrection: null,
      dateCorrection: null,
    });
    expect(row.candidates.map((candidate) => candidate.id)).toEqual(["own"]);
  });

  it("21/28. writes the chosen Trip's container in red, and never touches the booking", async () => {
    const checked = await world.check([lineOf()]);

    expect(checked.cell(2, COLUMN.container).value).toBe(OWN.container);
    expect(isRed(checked.cell(2, COLUMN.container))).toBe(true);
    expect(checked.cell(2, COLUMN.bookingNumber).value).toBe(OWN.booking);
    expect(isRed(checked.cell(2, COLUMN.bookingNumber))).toBe(false);
  });

  it("2.4. prices the line on the chosen Trip", async () => {
    world.amountsOf.set("own", { tarief: "250", brandstof: "37.50" });
    world.amountsOf.set("other", { tarief: "999", brandstof: "99" });

    const checked = await world.check([lineOf()]);

    expect([checked.cell(2, COLUMN.tarief).value, checked.cell(2, COLUMN.fuel).value]).toEqual([250, 37.5]);
  });

  it("22. a line already stating the chosen Trip's container and date: no correction", async () => {
    // Exactly the chosen Trip: no partial candidates at all, as before.
    const checked = await world.check([lineOf({ containerNumber: "EUCU 4582046" })]);

    expect(checked.result.rows[0]).toMatchObject({ status: "MATCHED", trip: { id: "own" }, containerCorrection: null, dateCorrection: null });
    expect(isRed(checked.cell(2, COLUMN.container))).toBe(false);
  });

  it("23. the chosen Trip planned on another day than the line states: the date is corrected too", async () => {
    // Ordered for the line's day, since replanned to Tuesday the 10th.
    world.trips[0] = trip(OWN, { planningDate: day("2026-11-10"), originalPlanningDate: day(DAY) });

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({
      status: "MATCHED",
      trip: { id: "own" },
      containerCorrection: { tripContainerNumber: OWN.container },
      dateCorrection: { invoicePlanningDate: DAY, tripPlanningDate: "2026-11-10" },
    });
    expect(toPlanningDate(checked.cell(2, COLUMN.planningDate).value)).toBe("2026-11-10");
    expect(isRed(checked.cell(2, COLUMN.planningDate))).toBe(true);
  });

  it("24. the line's date already the chosen Trip's: the date cell is left alone", async () => {
    const checked = await world.check([lineOf()]);

    expect(toPlanningDate(checked.cell(2, COLUMN.planningDate).value)).toBe(DAY);
    expect(isRed(checked.cell(2, COLUMN.planningDate))).toBe(false);
  });

  it("25. no candidate holds the line's booking: still AMBIGUOUS, nothing chosen or written", async () => {
    // Two Trips on the line's date and container, under other bookings.
    world.trips.length = 0;
    world.trips.push(
      trip({ id: "a", booking: "ANRDUB2830001", container: "EUCU4542336" }),
      trip({ id: "b", booking: "ANRDUB2830002", container: "EUCU4542336" }),
    );

    const checked = await world.check([lineOf({ bookingNumber: "ANRDUB2899999" })]);

    expect(checked.result.rows[0]).toMatchObject({ status: "AMBIGUOUS", trip: null, containerCorrection: null });
    expect(checked.cell(2, COLUMN.container).value).toBe("EUCU 4542336");
  });

  it("26. several candidates hold the line's booking: still AMBIGUOUS", async () => {
    world.trips.push(trip({ id: "twin", booking: OWN.booking, container: "EUCU4599999" }));

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "AMBIGUOUS", trip: null });
    expect(checked.result.rows[0].candidates.map((candidate) => candidate.id).sort()).toEqual(["other", "own", "twin"]);
  });

  it("27. the same choice whatever order the candidates come in", async () => {
    world.trips.reverse();

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "MATCHED", trip: { id: "own" } });
  });

  it("the chosen Trip not finished: NOT_FINISHED, as for a single candidate", async () => {
    world.trips[0] = trip(OWN, { status: "OPEN" });

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "NOT_FINISHED", trip: null });
  });

  it("29. adds no line, and the other candidate is neither matched nor added", async () => {
    const checked = await world.check([lineOf()]);

    expect(checked.result.rows).toHaveLength(1);
    expect(checked.result.rows.some((row) => row.trip?.id === "other")).toBe(false);
  });

  it("checked again: no second correction", async () => {
    const first = await world.check([lineOf()]);
    const second = await world.checkFile(first.written);

    expect(second.result.rows[0]).toMatchObject({ status: "MATCHED", trip: { id: "own" }, containerCorrection: null });
    expect(second.cell(2, COLUMN.container).value).toBe(OWN.container);
  });

  it("30. changes no Trip in Trano", async () => {
    const before = storedState(world);

    await world.check([lineOf()]);

    expect(storedState(world)).toBe(before);
  });
});


/*
 * ── SEVERAL TRIPS UNDER THE LINE'S BOOKING: THE PLANNING DATE DECIDES ───────
 * The owner's case (30 November 2026): the Excel states 13/11/2026 ·
 * ANRBEL2831678 · EUCU4590102. Trano holds, under that booking:
 *
 *   EUCU4040220 · planned 13/11/2026 — date + booking
 *   EUCU4590102 · planned 16/11/2026 — booking + container
 *
 * The one PLANNED on the line's date is its Trip; the container a different
 * candidate holds never overrules that.
 */
describe("several Trips under the line's own booking: the one planned on the line's date", () => {
  const DAY = "2026-11-13";
  const BOOKING = "ANRBEL2831678";
  let world: InvoiceWorld;

  const lineOf = (overrides: Partial<InvoiceFixtureLine> = {}): InvoiceFixtureLine => ({
    planningDate: day(DAY),
    bookingNumber: BOOKING,
    containerNumber: "EUCU 4590102",
    tarief: 200,
    fuel: 30,
    ...overrides,
  });

  beforeEach(() => {
    world = invoiceWorld();
    world.trips.push(aTrip("on-date", BOOKING, "EUCU4040220", DAY), aTrip("later", BOOKING, "EUCU4590102", "2026-11-16"));
    world.amountsOf.set("on-date", { tarief: "210", brandstof: "31.50" });
    world.amountsOf.set("later", { tarief: "999", brandstof: "99" });
  });

  it("1/2/5. chooses the Trip planned on the line's date, though the line's container is the other's — and prices on it", async () => {
    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({
      status: "MATCHED",
      trip: { id: "on-date" },
      containerCorrection: { invoiceContainerNumber: "EUCU 4590102", tripContainerNumber: "EUCU4040220" },
      dateCorrection: null,
    });
    expect([checked.cell(2, COLUMN.tarief).value, checked.cell(2, COLUMN.fuel).value]).toEqual([210, 31.5]);
  });

  it("3/4. writes the chosen Trip's container in red; the date stays 13/11/2026", async () => {
    const checked = await world.check([lineOf()]);

    expect(checked.cell(2, COLUMN.container).value).toBe("EUCU4040220");
    expect(isRed(checked.cell(2, COLUMN.container))).toBe(true);
    expect(toPlanningDate(checked.cell(2, COLUMN.planningDate).value)).toBe(DAY);
    expect(isRed(checked.cell(2, COLUMN.planningDate))).toBe(false);
    expect(checked.cell(2, COLUMN.bookingNumber).value).toBe(BOOKING);
  });

  it("6. two Trips under the booking both planned on the line's date: AMBIGUOUS, nothing written", async () => {
    world.trips.push(aTrip("twin", BOOKING, "EUCU4040299", DAY));

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "AMBIGUOUS", trip: null, containerCorrection: null });
    expect(checked.cell(2, COLUMN.container).value).toBe("EUCU 4590102");
  });

  it("7. none of them planned on the line's date: the container decides, the date is corrected", async () => {
    // Ordered for the 13th, since replanned to the 14th.
    world.trips[0] = aTrip("on-date", BOOKING, "EUCU4040220", "2026-11-14", { originalPlanningDate: day(DAY) });

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({
      status: "MATCHED",
      trip: { id: "later" },
      containerCorrection: null,
      dateCorrection: { invoicePlanningDate: DAY, tripPlanningDate: "2026-11-16" },
    });
  });

  it("8. one Trip under the booking: the existing correction, unchanged", async () => {
    world.trips.splice(1, 1);

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({
      status: "MATCHED",
      trip: { id: "on-date" },
      containerCorrection: { tripContainerNumber: "EUCU4040220" },
    });
  });

  it("9. the same choice whatever order the candidates come in", async () => {
    world.trips.reverse();

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "MATCHED", trip: { id: "on-date" } });
  });

  it("10. changes no Trip's container or planning date in Trano", async () => {
    const before = storedState(world);

    await world.check([lineOf()]);

    expect(storedState(world)).toBe(before);
  });
});

/*
 * ── THE MATCHING PRIORITY: BOOKING → CURRENT PLANNING DATE → CONTAINER ──────
 * (owner, 30 November 2026). Applied in both matching steps: an exact match on
 * all three values through the ORIGINAL order date no longer ends the search
 * while a Trip under the same booking is PLANNED on the line's date.
 */
describe("the matching priority: booking, then current planning date, then container", () => {
  const DAY = "2026-11-13";
  const BOOKING = "ANRBEL2831678";
  let world: InvoiceWorld;

  const lineOf = (overrides: Partial<InvoiceFixtureLine> = {}): InvoiceFixtureLine => ({
    planningDate: day(DAY),
    bookingNumber: BOOKING,
    containerNumber: "EUCU 4590102",
    tarief: 200,
    fuel: 30,
    ...overrides,
  });

  beforeEach(() => {
    world = invoiceWorld();
  });

  it("8/11/12/14/15. an exact match through the ORIGINAL date does not displace the Trip PLANNED on the line's date", async () => {
    // B holds the line's container and was ordered for the 13th, but is planned on the 16th.
    world.trips.push(
      aTrip("A", BOOKING, "EUCU4040220", DAY),
      aTrip("B", BOOKING, "EUCU4590102", "2026-11-16", { originalPlanningDate: day(DAY) }),
    );
    world.amountsOf.set("A", { tarief: "210", brandstof: "31.50" });
    world.amountsOf.set("B", { tarief: "999", brandstof: "99" });

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({
      status: "MATCHED",
      trip: { id: "A" },
      containerCorrection: { invoiceContainerNumber: "EUCU 4590102", tripContainerNumber: "EUCU4040220" },
      dateCorrection: null,
    });
    expect(checked.cell(2, COLUMN.container).value).toBe("EUCU4040220");
    expect(isRed(checked.cell(2, COLUMN.container))).toBe(true);
    expect(checked.cell(2, COLUMN.bookingNumber).value).toBe(BOOKING);
    expect([checked.cell(2, COLUMN.tarief).value, checked.cell(2, COLUMN.fuel).value]).toEqual([210, 31.5]);
  });

  it("3. two Trips planned on the line's date: the container chooses", async () => {
    world.trips.push(aTrip("A", BOOKING, "EUCU4040220", DAY), aTrip("B", BOOKING, "EUCU4590102", DAY));

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "MATCHED", trip: { id: "B" }, containerCorrection: null });
  });

  it("4. two Trips planned on the line's date with the same container: AMBIGUOUS", async () => {
    world.trips.push(aTrip("A", BOOKING, "EUCU4590102", DAY), aTrip("B", BOOKING, "EUCU4590102", DAY));

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "AMBIGUOUS", trip: null, containerCorrection: null });
  });

  it("two Trips planned on the line's date, neither holding its container: AMBIGUOUS, nothing corrected", async () => {
    world.trips.push(aTrip("A", BOOKING, "EUCU4040220", DAY), aTrip("B", BOOKING, "EUCU4040299", DAY));

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "AMBIGUOUS", trip: null, containerCorrection: null });
    expect(checked.cell(2, COLUMN.container).value).toBe("EUCU 4590102");
  });

  it("5/13. none planned on the line's date, one holding its container: the fallback chooses it and corrects the date", async () => {
    world.trips.push(
      aTrip("A", BOOKING, "EUCU4040220", "2026-11-14", { originalPlanningDate: day(DAY) }),
      aTrip("B", BOOKING, "EUCU4590102", "2026-11-16"),
    );

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({
      status: "MATCHED",
      trip: { id: "B" },
      dateCorrection: { invoicePlanningDate: DAY, tripPlanningDate: "2026-11-16" },
    });
    expect(toPlanningDate(checked.cell(2, COLUMN.planningDate).value)).toBe("2026-11-16");
    expect(isRed(checked.cell(2, COLUMN.planningDate))).toBe(true);
  });

  it("6. none planned on the line's date and no container to tell them apart: AMBIGUOUS", async () => {
    world.trips.push(
      aTrip("A", BOOKING, "EUCU4040220", "2026-11-14", { originalPlanningDate: day(DAY) }),
      aTrip("B", BOOKING, "EUCU4040299", "2026-11-15", { originalPlanningDate: day(DAY) }),
    );

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "AMBIGUOUS", trip: null });
  });

  it("7. no Trip with the exact booking: the container alone chooses nothing", async () => {
    world.trips.push(aTrip("X", "ANRBEL2899991", "EUCU4590102", DAY), aTrip("Y", "ANRBEL2899992", "EUCU4590102", DAY));

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "AMBIGUOUS", trip: null });
  });

  it("9. the same choice whatever order the candidates come in", async () => {
    const trips = [aTrip("A", BOOKING, "EUCU4040220", DAY), aTrip("B", BOOKING, "EUCU4590102", "2026-11-16", { originalPlanningDate: day(DAY) })];

    world.trips.push(...trips);
    const forward = await world.check([lineOf()]);

    world.trips.reverse();
    const backward = await world.check([lineOf()]);

    expect([forward, backward].map((checked) => checked.result.rows[0].trip?.id)).toEqual(["A", "A"]);
  });

  it("10. one Trip under the booking: as before", async () => {
    world.trips.push(aTrip("A", BOOKING, "EUCU4590102", DAY));

    const checked = await world.check([lineOf()]);

    expect(checked.result.rows[0]).toMatchObject({ status: "MATCHED", trip: { id: "A" }, containerCorrection: null, dateCorrection: null });
  });

  it("16/17. the preview's decision is the download's, and nothing in Trano changes", async () => {
    world.trips.push(
      aTrip("A", BOOKING, "EUCU4040220", DAY),
      aTrip("B", BOOKING, "EUCU4590102", "2026-11-16", { originalPlanningDate: day(DAY) }),
    );
    const before = storedState(world);

    const checked = await world.check([lineOf()]);
    const row = checked.result.rows[0];

    expect(checked.cell(2, COLUMN.container).value).toBe(row.containerCorrection?.tripContainerNumber);
    expect(checked.result.summary).toMatchObject({ containerCorrected: 1, dateCorrected: 0 });
    expect(storedState(world)).toBe(before);
  });
});
