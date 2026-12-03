import { ApiProperty } from "@nestjs/swagger";

import type { InvoiceRowPricing } from "../pricing/invoice-reconciliation";
import { MONEY_DECIMAL_PLACES } from "../workbook/invoice-amounts";

/**
 * One component of a transport whose EK is its total, Excel beside Trano. Shown
 * for information only: never compared on its own and never written.
 */
export class InvoiceTripTotalPartDto {
  @ApiProperty({ example: "Tarief", description: "Tarief, Fuel, Backload, Tol, Tunnel, Others or EK." })
  component!: string;

  @ApiProperty({ example: "0.00", description: "What the Excel states; 0.00 for an empty cell." })
  excelValue!: string;

  @ApiProperty({ description: "Every Excel cell of the component is empty." })
  excelCellEmpty!: boolean;

  @ApiProperty({ example: "200.00", description: "The stored snapshot's figure, as the total adds it." })
  tranoValue!: string;

  @ApiProperty({ description: "Added into Trano's total; the Backload is shown and never added." })
  inTotal!: boolean;
}

/**
 * A normal Trip's line stating no Tarief and no Fuel: its EK is compared with
 * Trano's total and nothing else is written (`trip-total.ts`). The EK's own
 * outcome is the EK entry of `comparisons`.
 */
export class InvoiceTripTotalDto {
  @ApiProperty({ type: [InvoiceTripTotalPartDto], description: "In the invoice's column order." })
  parts!: InvoiceTripTotalPartDto[];

  @ApiProperty({ example: "300.74", description: "Tarief + Fuel + Tol + Tunnel + Others + EK, each once; never the Backload." })
  tranoTotal!: string;
}

export function toTripTotalDto(pricing: InvoiceRowPricing | undefined): InvoiceTripTotalDto | null {
  const breakdown = pricing?.tripTotal;

  if (breakdown === undefined) {
    return null;
  }

  return {
    parts: breakdown.parts.map((part) => ({
      component: part.component,
      excelValue: (part.invoiceValue ?? 0).toFixed(MONEY_DECIMAL_PLACES),
      excelCellEmpty: part.invoiceValue === null,
      tranoValue: part.expectedValue.toFixed(MONEY_DECIMAL_PLACES),
      inTotal: part.inTotal,
    })),
    tranoTotal: breakdown.total.toFixed(MONEY_DECIMAL_PLACES),
  };
}
