"use client";

import { useState } from "react";

import type { Trip } from "@/lib/api/types";
import type { WhatsAppStatus } from "@/lib/api/whatsapp";
import {
  BusyIcon,
  CompleteIcon,
  CopyTripIcon,
  DeleteIcon,
  RecalculateIcon,
  ReopenIcon,
  RowActionButton,
} from "./row-action-button";
import { SendPdfButton } from "./send-pdf-button";
import { useTranslation } from "@/lib/i18n/language-provider";
import { STATUS_LABEL_KEYS, canEdit, type RittenActions } from "@/lib/ritten/row-actions";
import { canDelete, canReprice, primaryRowAction } from "@/lib/trip-actions";

/**
 * What a row can do, as buttons rather than as a menu.
 *
 * ── THE "ACTIES" DROPDOWN IS GONE ───────────────────────────────────────────
 * It hid the one thing an operator does all day — marking a transport finished
 * — behind an open, a read and a click. Everything else it held had already
 * grown a direct control of its own: the PDF column opens and downloads the
 * document, the group badge opens the Combination, the custom-property cell
 * opens its dialog, and the booking number links to the Trip.
 *
 * What is left is the lifecycle, and the lifecycle is deterministic — one
 * action per status, from `primaryRowAction`. So it is simply a button.
 *
 * NOTHING HERE CONFIRMS. Completing is routine, it is visible in the row the
 * moment it succeeds, and a dialog in front of a routine action is one people
 * learn to dismiss without reading — which then dismisses the dialogs that
 * matter. Reopening is the undo of a cancellation and needs no ceremony either.
 * Cancelling, which is the one an operator would regret, is not offered here at
 * all; it keeps its confirmation on the Trip detail page.
 *
 * DELETING IS THE ONE THAT ASKS. It is not routine, it takes a transport out of
 * the planning, and an operator who did it by accident will not see it in the
 * list to put it back — so it opens the application's own confirmation rather
 * than acting, and it is styled as destructive so it is never mistaken for the
 * routine button beside it. It appears where the backend accepts it: an OPEN
 * Trip, and a CANCELLED one — which no longer has to be reopened first, a
 * detour that moved it through a state it was never in.
 *
 * REOPENING ASKS TOO, whether the Trip was cancelled or closed. Completing does
 * not: it is routine and the row says so a moment later. Putting a called-off or
 * finished transport back in the planning says it is happening after all, which
 * is worth a sentence.
 *
 * PRIJS OPNIEUW BEREKENEN sits beside them on a finished Trip (owner, October
 * 2026): the price made current again without reopening and closing the Trip.
 * It never confirms — it writes only the price, and the row shows the result.
 *
 * KOPIEER NAAR ANDERE DAG (owner, December 2026) opens its dialog, where the day
 * is chosen. It leaves this Trip alone, so it is offered whatever its status.
 *
 * AND NOTHING ELSE BELONGS HERE. No edit button, no "more", no second menu by
 * another name. Editing a Trip's less common fields is the Trip detail page's
 * job, which the booking number in every row links to.
 *
 * ── ICONS, NOT WORDS ────────────────────────────────────────────────────────
 * Each action is an icon in the colour its worded button had: a tick to
 * complete, an arrow turning back to reopen, a cross to delete, an arrow to the
 * upper right to send. The word is its tooltip and part of its accessible
 * name, so nothing depends on recognising the icon — see `RowActionButton`.
 * ────────────────────────────────────────────────────────────────────────────
 */
export function RowLifecycleActions({
  trip,
  actions,
  isBusy,
  whatsAppStatus,
  onDelete,
  onReopen,
}: {
  trip: Trip;
  actions: RittenActions;
  isBusy: boolean;
  whatsAppStatus: WhatsAppStatus;
  /** Opens the confirmation. The row never deletes anything itself. */
  onDelete: (trip: Trip) => void;
  /**
   * Opens the reopen confirmation. Reached by CANCELLED and by CLOSED: one was
   * called off and one was finished, and saying either is happening after all
   * is worth a sentence before it takes effect.
   */
  onReopen: (trip: Trip) => void;
}) {
  const t = useTranslation();
  const action = primaryRowAction(trip);
  // Its own running state, so the spinner shows on THIS button only — the
  // row's `isBusy` is also true while it completes or reopens.
  const [isRepricing, setIsRepricing] = useState(false);

  async function reprice(): Promise<void> {
    if (isRepricing) {
      return;
    }

    setIsRepricing(true);

    try {
      await actions.reprocessPricing(trip);
    } finally {
      setIsRepricing(false);
    }
  }

  /*
   * The tooltip is one word — "Afwerken" — because the row it sits in says
   * which Trip it belongs to. The ACCESSIBLE name adds the booking number, so a
   * screen reader does not read out a column of identical buttons, and so the
   * bulk toolbar's own "Afwerken" stays a different control from any row's.
   */
  const nameFor = (label: string) =>
    trip.bookingNumber ? `${label} ${trip.bookingNumber}` : label;

  return (
    <span className="flex items-center gap-1">
      {action ? (
        <RowActionButton
          tone="primary"
          tooltip={t(STATUS_LABEL_KEYS[action.target])}
          accessibleName={nameFor(t(STATUS_LABEL_KEYS[action.target]))}
          isDisabled={isBusy}
          onClick={() => {
            // Reopening asks first — from CANCELLED or CLOSED alike;
            // completing does not.
            if (action.target === "OPEN") {
              onReopen(trip);

              return;
            }

            /*
             * The page reports every failure in its own feedback line and
             * rethrows so an inline editor can keep its cell open. A button has
             * no cell to keep open, so the rejection ends here rather than
             * becoming an unhandled promise.
             */
            void Promise.resolve(
              actions.changeStatus(trip, action.target),
            ).catch(() => undefined);
          }}
        >
          {/* A row only completes or reopens; cancelling is not offered here. */}
          {action.target === "OPEN" ? <ReopenIcon /> : <CompleteIcon />}
        </RowActionButton>
      ) : null}

      {canReprice(trip) ? (
        <RowActionButton
          tone="primary"
          tooltip={isRepricing ? t("ritten.select.repricing") : t("pricing.reprocess")}
          accessibleName={nameFor(t("pricing.reprocess"))}
          isDisabled={isBusy || isRepricing}
          isBusy={isRepricing}
          onClick={() => void reprice()}
        >
          {isRepricing ? <BusyIcon /> : <RecalculateIcon />}
        </RowActionButton>
      ) : null}

      {canEdit(trip) ? (
        <RowActionButton
          tone="primary"
          tooltip={t("ritten.copyTrip.open")}
          accessibleName={nameFor(t("ritten.copyTrip.open"))}
          isDisabled={isBusy}
          onClick={() => actions.openCopy(trip)}
        >
          <CopyTripIcon />
        </RowActionButton>
      ) : null}

      {canDelete(trip) ? (
        <RowActionButton
          tone="danger"
          tooltip={t("ritten.menu.delete")}
          accessibleName={nameFor(t("ritten.menu.delete"))}
          isDisabled={isBusy}
          onClick={() => onDelete(trip)}
        >
          <DeleteIcon />
        </RowActionButton>
      ) : null}

      {/*
        Last in the strip, after the lifecycle. Sending is not a state change —
        it hands a driver a document — so it sits beside the transitions rather
        than among them, and it never confirms.
      */}
      <SendPdfButton
        trip={trip}
        whatsAppStatus={whatsAppStatus}
        isBusy={isBusy}
        onSend={actions.sendPdf}
      />
    </span>
  );
}
