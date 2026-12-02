"use client";

import type { WhatsAppPairing } from "@/lib/api/whatsapp";
import { useTranslation } from "@/lib/i18n/language-provider";
import type { TranslationKey } from "@/lib/i18n/translations";

/**
 * What the operator is told when no scannable QR is on screen, so the page is
 * never an empty card or a status line alone (December 2026).
 *
 *   PAIRING_REQUIRED, no code yet  a new code is being made — it appears here
 *   a code no longer current       expired — the next one is being fetched
 *   DISCONNECTED / CONNECTING      reconnecting by itself; IF re-linking turns
 *                                  out to be needed, the QR appears here
 *   ERROR                          not available; the same promise
 *
 * Nothing here asks for a click: the page polls, and the QR shows up the
 * moment the service offers one. The service's own reason — the disconnect
 * code and the next retry — is shown beside it, so a reconnect that never
 * succeeds says WHY instead of only that it is trying.
 */
export function PairingStateNote({ pairing, qrExpired }: { pairing: WhatsAppPairing; qrExpired: boolean }) {
  const t = useTranslation();
  const hint = hintFor(pairing, qrExpired);

  if (hint === null && !pairing.detail) {
    return null;
  }

  return (
    <div className="space-y-2" data-testid="whatsapp-state-note">
      {hint !== null ? <p className="text-sm text-secondary">{t(hint)}</p> : null}
      {pairing.detail ? (
        <p className="text-xs text-muted">
          {t("admin.whatsapp.detailLabel")}: <span className="font-mono">{pairing.detail}</span>
        </p>
      ) : null}
    </div>
  );
}

function hintFor(pairing: WhatsAppPairing, qrExpired: boolean): TranslationKey | null {
  switch (pairing.status) {
    case "PAIRING_REQUIRED":
      if (qrExpired) {
        return "admin.whatsapp.qrExpired";
      }

      return pairing.qr === null ? "admin.whatsapp.qrPending" : null;
    case "CONNECTING":
    case "DISCONNECTED":
      return "admin.whatsapp.reconnectingHint";
    case "ERROR":
      return "admin.whatsapp.errorHint";
    default:
      return null;
  }
}
