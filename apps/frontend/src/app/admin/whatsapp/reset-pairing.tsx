"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/ritten/confirm-dialog";
import { resetWhatsAppPairing } from "@/lib/api/whatsapp";
import { useTranslation } from "@/lib/i18n/language-provider";

/**
 * "Opnieuw koppelen": discarding the linked account so a new QR appears.
 *
 * ── WHY A PERSON DECIDES THIS ───────────────────────────────────────────────
 * The WhatsApp service keeps its session through every disconnect WhatsApp
 * does not call a logout, because guessing "this session is dead" used to cost
 * a scan every few minutes. That leaves one case it cannot get out of by
 * itself: a session broken in a way WhatsApp does not name. An administrator
 * who sees the link keep failing makes that call here, and only here.
 *
 * Deliberately behind a confirmation: until somebody scans the new code,
 * nothing can be sent to any driver.
 * ────────────────────────────────────────────────────────────────────────────
 */
export function ResetPairing({ onReset }: { onReset: () => void }) {
  const t = useTranslation();
  const [isConfirming, setIsConfirming] = useState(false);

  async function reset(): Promise<void> {
    await resetWhatsAppPairing();
    // The poll would show the new status within seconds; asking now shows it at once.
    onReset();
  }

  return (
    <section className="border-t border-border pt-6">
      <p className="text-sm text-secondary">{t("admin.whatsapp.reset.hint")}</p>

      <button
        type="button"
        onClick={() => setIsConfirming(true)}
        className="mt-3 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-hover"
      >
        {t("admin.whatsapp.reset.button")}
      </button>

      {isConfirming ? (
        <ConfirmDialog
          titleKey="admin.whatsapp.reset.title"
          descriptionKey="admin.whatsapp.reset.description"
          consequenceKey="admin.whatsapp.reset.consequence"
          confirmKey="admin.whatsapp.reset.confirm"
          tone="danger"
          onConfirm={reset}
          onClose={() => setIsConfirming(false)}
        />
      ) : null}
    </section>
  );
}
