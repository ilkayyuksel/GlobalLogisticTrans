"use client";

import { useState } from "react";

import type { Trip } from "@/lib/api/types";
import { toClockLabel } from "@/lib/calendar/clock";
import { useTranslation } from "@/lib/i18n/language-provider";
import { ConfirmDialog, ConfirmedTrip } from "./confirm-dialog";

/**
 * "Kopieer naar andere dag": which Trip, and to which day.
 *
 * The date starts empty — a suggested day would be a planning decision nobody
 * made — and nothing is created until the operator confirms. What is copied and
 * whether the day is free are the backend's; its refusal is shown here, with
 * the dialog still open to choose another day.
 */
export function CopyTripDialog({
  trip,
  onCopy,
  onClose,
}: {
  trip: Trip;
  /** Resolves once the backend created the copy; rejects with its reason. */
  onCopy: (planningDate: string) => Promise<void>;
  onClose: () => void;
}) {
  const t = useTranslation();
  const [planningDate, setPlanningDate] = useState("");
  const isSameDate = planningDate !== "" && planningDate === trip.planningDate;
  const times = [trip.startTime, trip.endTime]
    .map((time) => (time ? toClockLabel(time) : t("ritten.value.empty")))
    .join(" – ");

  return (
    <ConfirmDialog
      titleKey="ritten.copyTrip.title"
      descriptionKey="ritten.copyTrip.description"
      consequenceKey="ritten.copyTrip.consequence"
      confirmKey="ritten.copyTrip.confirm"
      isConfirmDisabled={planningDate === "" || isSameDate}
      onConfirm={() => onCopy(planningDate)}
      onClose={onClose}
    >
      <ConfirmedTrip trip={trip} />

      <label className="mt-3 block text-sm text-foreground">
        <span className="mb-1 block text-xs font-medium text-muted">
          {t("ritten.copyTrip.date")}
        </span>
        <input
          type="date"
          value={planningDate}
          onChange={(event) => setPlanningDate(event.target.value)}
          className="rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground"
        />
      </label>

      <p className="mt-2 text-xs text-secondary">
        {t("ritten.copyTrip.times")}: {times}
      </p>

      {isSameDate ? (
        <p role="alert" className="mt-2 text-xs text-warning">
          {t("ritten.copyTrip.sameDate")}
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
