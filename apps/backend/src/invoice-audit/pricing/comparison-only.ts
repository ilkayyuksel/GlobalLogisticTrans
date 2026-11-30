import {
  DifferenceKind,
  InvoicePricingStatus,
  toStatus,
  type ComparedComponent,
  type InvoicePricingDifference,
  type InvoiceRowPricing,
} from "./invoice-pricing-outcome";

/**
 * A line whose prices are SHOWN and never WRITTEN (owner, November 2026).
 *
 * ── COMBINATION IN TRANO, NOT IN EUCON ──────────────────────────────────────
 * The Trip is a Combination here and the customer's invoice does not charge it
 * as one. Trano's prices are still the operator's yardstick, so every
 * component is compared exactly as on any line and shown beside the Excel's
 * figure. Applying them is another matter: the invoice describes a different
 * transport than the one Trano priced, so not one amount of it is changed —
 * no Tarief, Fuel, Toll, Tunnel, Backload, Others or EK.
 *
 * The comparison is kept and only its writes are taken away, so what the
 * preview shows is what the check found. A difference is restated by what it
 * says rather than by what it would have done:
 *
 *   Trano holds more   → NOT_APPLIED     (shown, not written)
 *   the Excel more     → INVOICE_HIGHER  (as ever)
 *   the same amount    → an agreement    (a Fuel cell only rewritten to keep it)
 *
 * A cell that cannot be read stays unreadable: nothing was compared there.
 * The final writer refuses such a line on its own as well (`isWritable`).
 */
export function asComparisonOnly(outcome: InvoiceRowPricing): InvoiceRowPricing {
  if (outcome.status === InvoicePricingStatus.AMOUNT_UNREADABLE) {
    return { ...outcome, differences: outcome.differences.map(withoutAnyWrite) };
  }

  if (outcome.status === InvoicePricingStatus.PRICE_UNRELIABLE || outcome.status === InvoicePricingStatus.COMBINATION_REVIEW) {
    return outcome;
  }

  const agreeing = outcome.differences.filter((difference) => difference.difference.isZero());
  const differences = outcome.differences
    .filter((difference) => !difference.difference.isZero())
    .map(toShownOnly);

  return {
    ...outcome,
    status: toStatus(differences),
    differences,
    agreements: [...(outcome.agreements ?? []), ...agreeing.map(toAgreement)],
  };
}

/** One difference as shown, never written: by what it says, not what it would do. */
export function toShownOnly(difference: InvoicePricingDifference): InvoicePricingDifference {
  return {
    ...withoutAnyWrite(difference),
    kind: difference.difference.isPositive() ? DifferenceKind.NOT_APPLIED : DifferenceKind.INVOICE_HIGHER,
    problem: null,
  };
}

function withoutAnyWrite(difference: InvoicePricingDifference): InvoicePricingDifference {
  return { ...difference, correctedValue: null, keepsFormula: false, write: null };
}

function toAgreement(difference: InvoicePricingDifference): ComparedComponent {
  return {
    component: difference.component,
    invoiceValue: difference.invoiceValue,
    expectedValue: difference.expectedValue,
    difference: difference.difference,
  };
}
