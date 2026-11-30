import { Prisma } from "@prisma/client";

import {
  DifferenceKind,
  InvoiceLineMark,
  InvoicePricingStatus,
  type InvoicePricingDifference,
  type InvoiceRowPricing,
} from "../pricing/invoice-reconciliation";
import { isWritable, plannedWrites } from "./amount-cell-writer";
import type { InvoiceColumn } from "./invoice-columns";

/**
 * The last guard before a cell is touched (owner, November 2026): whatever the
 * comparison planned, a mark decides again which columns of a row may be
 * written. The writer, the shared-formula release and the change plan the
 * download is verified against all read their writes from here.
 */

function raise(column: InvoiceColumn, value: string): InvoicePricingDifference {
  const amount = new Prisma.Decimal(value);

  return {
    component: column,
    kind: DifferenceKind.RAISE,
    column,
    invoiceValue: new Prisma.Decimal(0),
    expectedValue: amount,
    difference: amount,
    correctionRowNumber: 2,
    correctedValue: amount,
    keepsFormula: false,
    write: { kind: "VALUE", value: amount },
    problem: null,
  };
}

const EVERY_COLUMN: readonly InvoiceColumn[] = ["tarief", "fuel", "backload", "tolB", "tunnel", "others", "ek"];

function row(marks: readonly InvoiceLineMark[]): InvoiceRowPricing {
  return {
    rowNumber: 2,
    status: InvoicePricingStatus.PRICING_CORRECTED,
    differences: EVERY_COLUMN.map((column) => raise(column, "10")),
    reliability: null,
    marks,
  };
}

const columnsOf = (outcome: InvoiceRowPricing) => plannedWrites(outcome).map((write) => write.column);

describe("plannedWrites: what a row may write, decided once more by its marks", () => {
  it("an unmarked row writes every planned column", () => {
    expect(columnsOf(row([]))).toEqual(EVERY_COLUMN);
  });

  it("a Combination only in Trano, pair not settled: nothing, even when writes were planned", () => {
    const outcome = row([InvoiceLineMark.COMBINATION_ONLY_IN_TRANO]);

    expect(isWritable(outcome)).toBe(false);
    expect(columnsOf(outcome)).toEqual([]);
  });

  it("different planning dates: the Combination prices, every column", () => {
    expect(columnsOf(row([InvoiceLineMark.COMBINATION_ONLY_IN_TRANO_COMBINATION_PRICES]))).toEqual(EVERY_COLUMN);
  });

  /* Since 30 November 2026 the Others may be raised on this path; the Backload never. */
  it("the same planning date: never the Backload, whatever was planned", () => {
    expect(columnsOf(row([InvoiceLineMark.COMBINATION_ONLY_IN_TRANO_SINGLE_ROUTE_PRICES]))).toEqual([
      "tarief",
      "fuel",
      "tolB",
      "tunnel",
      "others",
      "ek",
    ]);
  });

  it("a line whose EK is the transport's total: only the EK, whatever was planned", () => {
    expect(columnsOf({ ...row([]), onlyWritableColumns: ["ek"] })).toEqual(["ek"]);
  });

  it("marked yellow for another reason as well: the strictest mark still holds", () => {
    expect(
      columnsOf(row([InvoiceLineMark.PRICES_MISSING, InvoiceLineMark.COMBINATION_ONLY_IN_TRANO_SINGLE_ROUTE_PRICES])),
    ).not.toContain("backload");
  });

  it("a difference without a write, a row or a column reaches no cell", () => {
    const outcome = row([]);
    const unwritten: InvoiceRowPricing = {
      ...outcome,
      differences: [
        { ...raise("tarief", "1"), write: null },
        { ...raise("fuel", "1"), correctionRowNumber: null },
        { ...raise("tunnel", "1"), column: null },
      ],
    };

    expect(plannedWrites(unwritten)).toEqual([]);
  });

  it("a row that is a problem writes nothing", () => {
    expect(plannedWrites({ ...row([]), status: InvoicePricingStatus.COMBINATION_REVIEW })).toEqual([]);
  });
});
