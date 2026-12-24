import { Trip } from "@prisma/client";

import { UniqueConstraint } from "../common/unique-violation";
import { CreateTripData } from "./trip.repository";

/** The identity index every Trip that is not DELETED is held to. */
export const TRIP_IDENTITY_CONSTRAINT: UniqueConstraint = {
  columns: ["booking_number", "container_number", "original_planning_date"],
  indexName: "trip_identity_key",
};

/**
 * What "Kopieer naar andere dag" writes: the source's TRANSPORT ORDER on
 * another day, and nothing of how the source was carried out.
 *
 * ── WHICH FIELDS, AND WHY A LIST OF WHAT IS KEPT ────────────────────────────
 * Exactly the fields a transport order gives a new Trip — the ones
 * `ImportedTripData` carries — with the values the source holds NOW, so a
 * container number typed in later travels too. Everything not named here gets
 * the default of a new Trip: status, truck, driver, group, payment, LOSRIT,
 * TAR-nummer, notes, waiting time, execution, distance. A column added later
 * is therefore not copied until somebody decides it should be.
 *
 * Pricing, corrections, route choices, Custom Properties, Cost Confirmations
 * and history live in tables of their own, and no row of them is read.
 *
 * ── THE TWO DATES ───────────────────────────────────────────────────────────
 * Both are the chosen day. `originalPlanningDate` is the day THIS Trip was
 * first planned for and part of its identity: carrying over the source's would
 * make the two one Trip. What the document printed stays where it is recorded:
 * on the source, in `parserMetadata.raw.date` and in the PDF.
 *
 * ── THE DOCUMENT ────────────────────────────────────────────────────────────
 * The same `pdf_document` row is referenced, so the file is stored once and
 * nothing is imported again. No group, so the shared document makes the two no
 * Combination.
 * ────────────────────────────────────────────────────────────────────────────
 */
export function toCopiedTripData(source: Trip, planningDate: Date): CreateTripData {
  return {
    pdfDocumentId: source.pdfDocumentId,
    bookingNumber: source.bookingNumber,
    containerNumber: source.containerNumber,
    containerType: source.containerType,
    direction: source.direction,
    terminal: source.terminal,
    destinationCity: source.destinationCity,
    destinationCountry: source.destinationCountry,
    originalPlanningDate: planningDate,
    planningDate,
    startTime: source.startTime,
    endTime: source.endTime,
    // Prisma takes `undefined`, not null, for an absent JSON value.
    parserMetadata: source.parserMetadata ?? undefined,
  };
}
