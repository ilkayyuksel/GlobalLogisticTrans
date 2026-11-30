import ExcelJS from "exceljs";
import { Prisma, RouteMatchMethod, type Trip, TripStatus } from "@prisma/client";

import type { AppLoggerService } from "../../logger/app-logger.service";
import type { EffectiveAmount, EffectivePricing } from "../../trip-pricing/effective-pricing";
import type { CurrentTripPricing } from "../../trip-pricing/effective-pricing.service";
import { buildInvoiceAuditService } from "./invoice-audit-service";
import type { InvoiceFuelRateReader } from "../pricing/invoice-fuel-rate.reader";
import { reliablyPriced } from "./invoice-pricing";
import { invoiceReads } from "./invoice-reads";
import { combinationReads, type CombinationReadsDouble, type OrdinaryRouteFixture } from "./trano-only-combination";
import { tripRecord } from "./invoice-rows";
import { buildInvoiceWorkbook, type InvoiceFixtureLine } from "./invoice-workbook";

/**
 * A database of Trips and Cost Confirmations that every read FILTERS, so an
 * invoice line can only find what a real query would return — and the whole
 * check run over it, the corrected workbook read back from its bytes.
 *
 * Every Trip is reliably priced at Tarief 200, Fuel 30.
 */
export interface InvoiceWorld {
  readonly trips: Trip[];
  readonly confirmations: { tripId: string; ccNumber: string; amount: Prisma.Decimal }[];
  /** A Trip's stored EK, when not zero. */
  readonly ekOf: Map<string, string>;
  /** Trips whose stored price cannot be relied on: no route was found. */
  readonly unreliable: Set<string>;
  /** A Trip's stored Backload, when not zero — a grouped Trip's €50. */
  readonly backloadOf: Map<string, string>;
  /** Trips that were never priced: no stored price at all. */
  readonly unpriced: Set<string>;
  /** Trips reliably priced at 0,00 in every component — a price, not a missing one. */
  readonly zeroPriced: Set<string>;
  /** A Trip's assigned Custom Property names, when it has any. */
  readonly propertiesOf: Map<string, string[]>;
  /** A Trip's stored amounts, where they differ from Tarief 200, Fuel 30 and nothing else. */
  readonly amountsOf: Map<string, Partial<Record<StoredAmount, string>>>;
  /** A Trip's stored component lines, where a test reads them (waiting time, confirmations). */
  readonly componentsOf: Map<string, EffectiveAmount[]>;
  /** The Combination a Trip's snapshot names, where it is not the default one. */
  readonly combinationOf: Map<string, string | null>;
  /** The Fuel percentage a Trip's snapshot recorded, when a test sets one. */
  readonly fuelRateOf: Map<string, string>;
  /** The ordinary route configurations, with their Toll and Tunnel. */
  readonly ordinaryRoutes: OrdinaryRouteFixture[];
  /** The reads of the last check: groups, ordinary routes and route costs. */
  readonly combinationReads: () => CombinationReadsDouble | null;
  check(lines: readonly InvoiceFixtureLine[]): Promise<CheckedInvoice>;
  /** The check run over a workbook as it is — a corrected one, checked again. */
  checkFile(file: Buffer): Promise<CheckedInvoice>;
}

export type StoredAmount = keyof Pick<
  EffectivePricing,
  "tarief" | "brandstof" | "backload" | "tol" | "tunnel" | "others" | "ek"
>;

export interface CheckedInvoice {
  result: Awaited<ReturnType<ReturnType<typeof buildInvoiceAuditService>["apply"]>>["result"];
  cell: (row: number, column: number) => ExcelJS.Cell;
  receivedUnchanged: boolean;
  /** The corrected workbook's bytes. */
  written: Buffer;
}

export const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

export function aTrip(id: string, booking: string, container: string | null, date: string, overrides: Partial<Trip> = {}): Trip {
  return tripRecord({
    id,
    bookingNumber: booking,
    containerNumber: container,
    planningDate: day(date),
    originalPlanningDate: day(date),
    startTime: null,
    ...overrides,
  });
}

const SILENT = { setContext: () => undefined, log: () => undefined, warn: () => undefined, error: () => undefined };

export function invoiceWorld(): InvoiceWorld {
  const trips: Trip[] = [];
  const confirmations: InvoiceWorld["confirmations"] = [];
  const ekOf = new Map<string, string>();
  const unreliable = new Set<string>();
  const backloadOf = new Map<string, string>();
  const unpriced = new Set<string>();
  const zeroPriced = new Set<string>();
  const propertiesOf = new Map<string, string[]>();
  const amountsOf = new Map<string, Partial<Record<StoredAmount, string>>>();
  const componentsOf = new Map<string, EffectiveAmount[]>();
  const combinationOf = new Map<string, string | null>();
  const ordinaryRoutes: OrdinaryRouteFixture[] = [];
  const fuelRateOf = new Map<string, string>();
  let lastCombinationReads: CombinationReadsDouble | null = null;
  const onDay = (trip: Trip, days: readonly Date[]) =>
    days.some((each) => [trip.planningDate, trip.originalPlanningDate].some((date) => date?.getTime() === each.getTime()));

  function service() {
    const reads = invoiceReads();
    const zero = new Prisma.Decimal(0);
    const priced = (tripId: string): CurrentTripPricing => {
      const base = zeroPriced.has(tripId) ? zero : null;
      const stated = amountsOf.get(tripId) ?? {};
      const amount = (key: StoredAmount, fallback: Prisma.Decimal) =>
        stated[key] === undefined ? fallback : new Prisma.Decimal(stated[key]);
      const tarief = amount("tarief", base ?? new Prisma.Decimal(200));
      const brandstof = amount("brandstof", base ?? new Prisma.Decimal(30));
      const backload = amount("backload", new Prisma.Decimal(backloadOf.get(tripId) ?? 0));
      const tol = amount("tol", zero);
      const tunnel = amount("tunnel", zero);
      const others = amount("others", zero);
      const ek = amount("ek", new Prisma.Decimal(ekOf.get(tripId) ?? 0));
      const pricing = reliablyPriced({
        components: componentsOf.get(tripId) ?? [],
        tarief,
        brandstof,
        backload,
        tol,
        tunnel,
        others,
        ek,
        totaal: [brandstof, backload, tol, tunnel, others, ek].reduce((total, each) => total.add(each), tarief),
      });

      const stored = combinationOf.has(tripId)
        ? { ...pricing, routeMatch: { ...pricing.routeMatch, combinationRouteGroupId: combinationOf.get(tripId)! } }
        : pricing;

      return unreliable.has(tripId)
        ? { ...stored, routeMatch: { ...stored.routeMatch, method: RouteMatchMethod.NOT_FOUND, routePricingId: null } }
        : stored;
    };

    reads.findTripsOnDates.mockImplementation(async (days) => trips.filter((trip) => onDay(trip, days)));
    reads.findTripsByBookings.mockImplementation(async (bookings) =>
      trips.filter((trip) => bookings.includes(trip.bookingNumber!)),
    );
    reads.findTripsByIds.mockImplementation(async (ids) => trips.filter((trip) => ids.includes(trip.id)));
    reads.countGroupMembers.mockImplementation(
      async (groupIds) => new Map(groupIds.map((groupId) => [groupId, trips.filter((trip) => trip.tripGroupId === groupId).length])),
    );
    reads.findCostConfirmationsByNumbers.mockImplementation(async (numbers) =>
      confirmations.filter((confirmation) => numbers.includes(confirmation.ccNumber)),
    );
    reads.findCostConfirmationNumbers.mockImplementation(
      async (ids) =>
        new Map(ids.map((id) => [id, confirmations.filter((each) => each.tripId === id).map((each) => each.ccNumber)])),
    );
    reads.findCustomPropertyNames.mockImplementation(
      async (ids) => new Map(ids.map((id) => [id, propertiesOf.get(id) ?? []])),
    );

    lastCombinationReads = combinationReads(
      (groupId) => trips.filter((trip) => trip.tripGroupId === groupId && trip.status !== TripStatus.DELETED),
      () => ordinaryRoutes,
    );

    return buildInvoiceAuditService({
      logger: SILENT as unknown as AppLoggerService,
      reads,
      combinationReads: lastCombinationReads,
      fuelRates: {
        findForTrips: async (ids: readonly string[]) =>
          new Map(ids.filter((id) => fuelRateOf.has(id)).map((id) => [id, new Prisma.Decimal(fuelRateOf.get(id)!)])),
      } as unknown as InvoiceFuelRateReader,
      trips: {
        findManyForInvoice: async (query: { invoiceDates: Date[]; bookingNumbers: string[]; statuses: TripStatus[] }) =>
          trips.filter(
            (trip) =>
              query.statuses.includes(trip.status) &&
              query.bookingNumbers.includes(trip.bookingNumber!) &&
              onDay(trip, query.invoiceDates),
          ),
        findClosedUnpaidBetween: async ({ from, to }: { from: Date; to: Date }) =>
          trips.filter(
            (trip) => trip.status === TripStatus.CLOSED && !trip.isPaid && trip.planningDate! >= from && trip.planningDate! <= to,
          ),
      },
      effectivePricing: {
        findForTrips: async (ids: readonly string[]) =>
          new Map(ids.filter((id) => !unpriced.has(id)).map((id) => [id, priced(id)])),
      },
    });
  }

  async function checkFile(received: Buffer): Promise<CheckedInvoice> {
    const copy = Buffer.from(received);
    const applied = await service().apply({ buffer: received, originalname: "week 41 - 2026 GLT.xlsx", size: received.length });
    const book = new ExcelJS.Workbook();

    await book.xlsx.load(applied.workbook as unknown as ArrayBuffer);

    return {
      result: applied.result,
      cell: (row, column) => book.worksheets[0].getRow(row).getCell(column),
      receivedUnchanged: received.equals(copy),
      written: applied.workbook as Buffer,
    };
  }

  return {
    trips,
    confirmations,
    ekOf,
    unreliable,
    backloadOf,
    unpriced,
    zeroPriced,
    propertiesOf,
    amountsOf,
    componentsOf,
    combinationOf,
    fuelRateOf,
    ordinaryRoutes,
    combinationReads: () => lastCombinationReads,
    checkFile,
    async check(lines) {
      return checkFile(await buildInvoiceWorkbook({ lines, fuelPercentage: 15 }));
    },
  };
}
