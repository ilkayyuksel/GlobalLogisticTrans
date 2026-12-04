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
 * The automatic reconnects are counted (December 2026): the first five are
 * named ("poging 3/5"); once five failed the service reports a failure and
 * the page says so — and that reconnecting CONTINUES with the pairing kept,
 * so nobody reaches for their phone. A QR appears only when WhatsApp itself
 * ended the pairing. None of this needs the page to stay open.
 *
 * Nothing here asks for a click: the page polls, and the QR shows up the
 * moment the service offers one. The service's own reason — the disconnect
 * code and the next retry — is shown beside it, so a reconnect that never
 * succeeds says WHY instead of only that it is trying.
 */
export function PairingStateNote({ pairing, qrExpired }: { pairing: WhatsAppPairing; qrExpired: boolean }) {
  const t = useTranslation();
  const hint = hintFor(pairing, qrExpired);
  const progress = reconnectLine(pairing, t);

  if (hint === null && progress === null && !pairing.detail) {
    return null;
  }

  return (
    <div className="space-y-2" data-testid="whatsapp-state-note">
      {progress !== null ? (
        <p className="text-sm font-medium text-foreground" data-testid="whatsapp-reconnect">
          {progress}
        </p>
      ) : null}
      {hint !== null ? <p className="text-sm text-secondary">{t(hint)}</p> : null}
      {pairing.detail ? (
        <p className="text-xs text-muted">
          {t("admin.whatsapp.detailLabel")}: <span className="font-mono">{pairing.detail}</span>
        </p>
      ) : null}
    </div>
  );
}

/** "Opnieuw verbinden — poging 3/5", or that five failed and it carries on; null otherwise. */
function reconnectLine(pairing: WhatsAppPairing, t: (key: TranslationKey) => string): string | null {
  const reconnect = pairing.reconnect ?? null;

  if (reconnect === null || pairing.status === "CONNECTED") {
    return null;
  }

  if (reconnect.exhausted) {
    return t("admin.whatsapp.reconnectFailing").replace("{max}", String(reconnect.maxAttempts));
  }

  return t("admin.whatsapp.reconnectAttempt")
    .replace("{attempt}", String(reconnect.attempt))
    .replace("{max}", String(reconnect.maxAttempts));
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
