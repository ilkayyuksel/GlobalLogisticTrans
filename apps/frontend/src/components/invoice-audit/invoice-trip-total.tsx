"use client";

import { ComparisonOutcomeLabel, toMoney } from "@/components/invoice-audit/invoice-price-comparison";
import type { InvoicePriceComparison, InvoiceTripTotal } from "@/lib/api/invoice-audit";
import { useTranslation } from "@/lib/i18n/language-provider";

/**
 * A normal Trip's line whose EK is the transport's total: the components Trano
 * adds up, shown for information, then the one comparison that counts — the
 * Excel's EK against that total.
 *
 * Every figure is the backend's. The components carry no "wordt €…": they are
 * never written, and the screen must not suggest a correction the file will
 * not carry. Only the EK row shows an outcome, and it is the EK comparison the
 * check itself made.
 */
export function InvoiceTripTotalTable({
  tripTotal,
  ekComparison,
}: {
  tripTotal: InvoiceTripTotal;
  ekComparison: InvoicePriceComparison | undefined;
}) {
  const t = useTranslation();

  return (
    <div className="space-y-1">
      <p className="text-xs text-secondary">{t("invoiceAudit.pricing.tripTotal.explanation")}</p>
      <table className="text-xs tabular-nums">
        <thead className="text-muted">
          <tr>
            <th scope="col" className="pr-3 text-left font-normal">
              {t("invoiceAudit.pricing.compare.component")}
            </th>
            <th scope="col" className="pr-3 text-right font-normal">
              {t("invoiceAudit.pricing.compare.excel")}
            </th>
            <th scope="col" className="pr-3 text-right font-normal">
              {t("invoiceAudit.pricing.compare.trano")}
            </th>
            <th scope="col" className="text-left font-normal">
              {t("invoiceAudit.pricing.compare.result")}
            </th>
          </tr>
        </thead>
        <tbody>
          {tripTotal.parts.map((part) => (
            <tr key={part.component}>
              <th scope="row" className="pr-3 text-left font-normal text-muted">
                {part.component}
              </th>
              <td className="pr-3 text-right text-secondary">
                <ExcelFigure value={part.excelValue} empty={part.excelCellEmpty} />
              </td>
              <td className="pr-3 text-right text-secondary">{toMoney(part.tranoValue)}</td>
              <td className="whitespace-nowrap text-muted">
                {t("invoiceAudit.pricing.tripTotal.notAdjusted")}
                {part.inTotal ? null : ` · ${t("invoiceAudit.pricing.tripTotal.notInTotal")}`}
              </td>
            </tr>
          ))}
          <tr className="border-t border-border">
            <th scope="row" className="pr-3 text-left font-medium text-foreground">
              {t("invoiceAudit.pricing.tripTotal.total")}
            </th>
            <td className="pr-3 text-right text-muted">—</td>
            <td className="pr-3 text-right font-medium text-foreground">{toMoney(tripTotal.tranoTotal)}</td>
            <td />
          </tr>
          {ekComparison ? (
            <tr>
              <th scope="row" className="pr-3 text-left font-medium text-foreground">
                {t("invoiceAudit.pricing.tripTotal.ek")}
              </th>
              <td className="pr-3 text-right text-secondary">
                <ExcelFigure value={ekComparison.excelValue} empty={ekComparison.excelCellEmpty} />
              </td>
              <td className="pr-3 text-right text-secondary">{toMoney(ekComparison.tranoValue)}</td>
              <td className="whitespace-nowrap">
                <ComparisonOutcomeLabel comparison={ekComparison} />
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

function ExcelFigure({ value, empty }: { value: string | null; empty: boolean }) {
  const t = useTranslation();

  return (
    <>
      {toMoney(value)}
      {empty ? <span className="ml-1 text-muted">({t("invoiceAudit.pricing.compare.empty")})</span> : null}
    </>
  );
}
