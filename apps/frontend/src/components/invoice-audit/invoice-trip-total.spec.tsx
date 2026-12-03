import { render, screen, within } from "@testing-library/react";

import type { InvoiceAuditRow, InvoicePriceComparison, InvoiceTripTotal } from "@/lib/api/invoice-audit";
import { LanguageProvider } from "@/lib/i18n/language-provider";

import { InvoicePricingCell } from "./invoice-pricing-cell";

/**
 * The owner's DUBANR2821862 as the preview shows it (December 2026): the six
 * components Trano adds up, and the Backload beside them, for information —
 * none of them adjusted — then Trano's total against the Excel's EK, the only
 * comparison that writes. Every figure is the backend's.
 */

const TRIP_TOTAL: InvoiceTripTotal = {
  parts: [
    { component: "Tarief", excelValue: "0.00", excelCellEmpty: true, tranoValue: "200.00", inTotal: true },
    { component: "Fuel", excelValue: "0.00", excelCellEmpty: true, tranoValue: "30.00", inTotal: true },
    { component: "Backload", excelValue: "0.00", excelCellEmpty: true, tranoValue: "50.00", inTotal: false },
    { component: "Tol", excelValue: "0.00", excelCellEmpty: true, tranoValue: "4.54", inTotal: true },
    { component: "Tunnel", excelValue: "0.00", excelCellEmpty: true, tranoValue: "36.20", inTotal: true },
    { component: "Others", excelValue: "0.00", excelCellEmpty: true, tranoValue: "20.00", inTotal: true },
    { component: "EK", excelValue: "256.29", excelCellEmpty: false, tranoValue: "10.00", inTotal: true },
  ],
  tranoTotal: "300.74",
};

const RAISED_EK: InvoicePriceComparison = {
  component: "EK",
  outcome: "RAISE",
  excelValue: "256.29",
  excelCellEmpty: false,
  tranoValue: "300.74",
  writtenValue: "300.74",
};

function row(overrides: Partial<InvoiceAuditRow> = {}): InvoiceAuditRow {
  return {
    status: "MATCHED",
    pricingStatus: "PRICING_CORRECTED",
    priceReliability: { reliable: true, problem: null, explanation: null, route: null },
    transportPricesFilled: false,
    differences: [],
    comparisons: [RAISED_EK],
    tripTotal: TRIP_TOTAL,
    ...overrides,
  } as unknown as InvoiceAuditRow;
}

function renderCell(line: InvoiceAuditRow) {
  window.localStorage.setItem("tms.language", "nl");

  return render(
    <LanguageProvider>
      <InvoicePricingCell row={line} />
    </LanguageProvider>,
  );
}

const lineOf = (label: string) => screen.getByRole("rowheader", { name: label }).closest("tr") as HTMLElement;

describe("a line whose EK is Trano's total", () => {
  it("says that only Trano's total is compared with the Excel's EK", () => {
    renderCell(row());

    expect(
      screen.getByText(/Alleen het Trano-totaal wordt met de EK in Excel vergeleken/),
    ).toBeInTheDocument();
  });

  it.each(["Tarief", "Fuel", "Backload", "Tol", "Tunnel", "Others"])(
    "shows %s for information, not adjusted, with no 'wordt €'",
    (component) => {
      renderCell(row());

      const line = lineOf(component);

      expect(line).toHaveTextContent("niet aangepast");
      expect(line).not.toHaveTextContent("wordt");
    },
  );

  it("shows the empty Excel cells as empty and Trano's figures beside them", () => {
    renderCell(row());

    expect(lineOf("Tunnel")).toHaveTextContent("€0.00(leeg)€36.20niet aangepast");
  });

  it("says the Backload is not part of the total", () => {
    renderCell(row());

    expect(lineOf("Backload")).toHaveTextContent("niet in totaal");
    expect(lineOf("Tarief")).not.toHaveTextContent("niet in totaal");
  });

  it("shows Trano's total, the Excel's EK and the EK it becomes — the only adjustment", () => {
    renderCell(row());

    expect(lineOf("Totaal Trano")).toHaveTextContent("€300.74");

    const ek = lineOf("EK (Excel ↔ totaal)");

    expect(ek).toHaveTextContent("€256.29");
    expect(within(ek).getByText("wordt €300.74")).toBeInTheDocument();
    expect(screen.getAllByText(/wordt €/)).toHaveLength(1);
  });

  it("an Excel EK higher than the total: not lowered", () => {
    renderCell(
      row({
        pricingStatus: "INVOICE_HIGHER",
        comparisons: [{ ...RAISED_EK, outcome: "INVOICE_HIGHER", excelValue: "350.00", writtenValue: null }],
      }),
    );

    expect(lineOf("EK (Excel ↔ totaal)")).toHaveTextContent("€350.00€300.74niet verlaagd");
    expect(screen.queryByText(/wordt €/)).not.toBeInTheDocument();
  });

  it("an empty EK: shown as empty, filled with the total", () => {
    renderCell(row({ comparisons: [{ ...RAISED_EK, excelValue: "0.00", excelCellEmpty: true }] }));

    expect(lineOf("EK (Excel ↔ totaal)")).toHaveTextContent("€0.00(leeg)€300.74wordt €300.74");
  });

  it("any other line keeps the ordinary comparison table", () => {
    renderCell(row({ tripTotal: null }));

    expect(screen.queryByText("Totaal Trano")).not.toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "EK" })).toBeInTheDocument();
  });
});
