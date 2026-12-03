import { Prisma } from "@prisma/client";

import type { EffectivePricing } from "../../trip-pricing/effective-pricing";
import { round } from "../workbook/invoice-amounts";
import type { InvoiceColumn } from "../workbook/invoice-columns";
import type { InvoiceSheetRow } from "../workbook/invoice-sheet";
import { INVOICE_COMPONENTS, type InvoiceComponent } from "./invoice-column-map";
import { sumOf } from "./line-amounts";

/**
 * ── A NORMAL TRIP WITHOUT TARIEF AND FUEL: ITS EK IS THE TOTAL ──────────────
 * On a line that is a Combination neither here nor in the Excel, and states no
 * Tarief and no Fuel, the customer's EK holds what the whole transport costs
 * (owner, November 2026). It is compared with the stored snapshot's total —
 * effective Tarief, stored Fuel, Toll, Tunnel, Others and EK, each rounded as
 * the check rounds it; the Backload is NOT part of it — and only ever raised:
 * the higher of the two stands. Nothing is priced again, and no other column
 * is compared or written, since each of those is already inside the total. The
 * final writer enforces that once more: such a line writes its EK and nothing
 * else (`onlyWritableColumns`, `plannedWrites`).
 *
 * The EK of the snapshot is the one the Trip's own line is owed: Cost
 * Confirmations charged on their own lines are already taken off it
 * (`trip-reconciliation.ts`), and a waiting time or confirmation is in it
 * exactly once (`effective-pricing.ts`). An `EC <nr>` in the line's own Remarks
 * plays no part (owner, December 2026). The label stays the EK's, so the
 * preview and the EK-only exception for unplaceable amounts treat it as the EK.
 *
 * An EMPTY EK cell is always filled with the total — €0,00 included, when that
 * is what the reliable snapshot holds (owner, December 2026). A cell stating
 * €0,00 is a figure, and only raised.
 */

/** The components a transport's total is made of, each counted once — never the Backload. */
const TRIP_TOTAL_COLUMNS: readonly InvoiceColumn[] = ["tarief", "fuel", "tolB", "tunnel", "others", "ek"];

/** The one cell a line whose EK is the transport's total may write. */
export const EK_ONLY: readonly InvoiceColumn[] = ["ek"];

const COST_COMPONENT = INVOICE_COMPONENTS.find((component) => component.correctionColumn === "ek")!;

export const TRIP_TOTAL_IN_EK: InvoiceComponent = {
  label: COST_COMPONENT.label,
  columns: COST_COMPONENT.columns,
  correctionColumn: COST_COMPONENT.correctionColumn,
  expected: (pricing) => tripTotalOf(pricing),
};

/** One component of the transport, shown beside the total it is (or is not) part of. */
export interface TripTotalPart {
  readonly component: string;
  /** What the invoice states for it over the line's rows; null when every cell is empty. */
  readonly invoiceValue: Prisma.Decimal | null;
  /** The stored snapshot's figure, rounded as the total adds it. */
  readonly expectedValue: Prisma.Decimal;
  /** Added into the total; the Backload is shown, never added. */
  readonly inTotal: boolean;
}

/** What the total was made of — shown in the preview, never written. */
export interface TripTotalBreakdown {
  readonly parts: readonly TripTotalPart[];
  readonly total: Prisma.Decimal;
}

/** The stored snapshot's total for the transport, every component once. */
export function tripTotalOf(pricing: EffectivePricing): Prisma.Decimal {
  return totalComponents().reduce(
    (total, component) => total.plus(round(component.expected(pricing))),
    new Prisma.Decimal(0),
  );
}

/** Every component of the line, Excel beside Trano, and the total they make. */
export function tripTotalBreakdownOf(rows: readonly InvoiceSheetRow[], pricing: EffectivePricing): TripTotalBreakdown {
  return {
    parts: INVOICE_COMPONENTS.map((component) => ({
      component: component.label,
      invoiceValue: sumOf(rows, component.columns),
      expectedValue: round(component.expected(pricing)),
      inTotal: isInTotal(component),
    })),
    total: tripTotalOf(pricing),
  };
}

/** Whether this is the EK of a line read as the transport's total. */
export function isTripTotal(component: InvoiceComponent): boolean {
  return component === TRIP_TOTAL_IN_EK;
}

function totalComponents(): InvoiceComponent[] {
  return INVOICE_COMPONENTS.filter(isInTotal);
}

function isInTotal(component: InvoiceComponent): boolean {
  return TRIP_TOTAL_COLUMNS.includes(component.correctionColumn);
}
