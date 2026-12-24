import { Prisma, Trip, TripDirection, TripStatus } from "@prisma/client";

import { toUtcDate } from "../common/dates";
import { DomainEventBus } from "../common/events/domain-event-bus";
import { DriverService } from "../drivers/driver.service";
import { AppLoggerService } from "../logger/app-logger.service";
import { stubPricingRecalculation } from "../pricing-engine/pricing-recalculation.double";
import { VehicleService } from "../vehicles/vehicle.service";
import { AutomaticFlatPropertyService } from "./automatic-flat.service";
import {
  CopyToSameDateException,
  DeletedTripCannotBeCopiedException,
  DuplicateTripOnCopyException,
  TripNotFoundException,
} from "./exceptions/trip.exceptions";
import { noDriverPinning } from "./trip-driver-pinning.double";
import { TripPlanningDataService } from "./trip-planning-data.service";
import { stubTripWriteTransaction } from "./trip-write-transaction.double";
import { TripRepository } from "./trip.repository";
import { TripService } from "./trip.service";

const SOURCE = {
  id: "source",
  pdfDocumentId: "pdf",
  tripGroupId: "group",
  vehicleId: "vehicle",
  driverId: "driver",
  status: TripStatus.CLOSED,
  isPaid: true,
  direction: TripDirection.DELIVERY,
  bookingNumber: "ANR1",
  containerNumber: "EUCU1451295",
  containerType: "45PH",
  terminal: null,
  destinationCity: "Dourges",
  destinationCountry: "France",
  waitingTimeMinutes: null,
  tarNummer: null,
  internalNotes: null,
  isLooseTrip: false,
  originalPlanningDate: toUtcDate("2026-12-21"),
  planningDate: toUtcDate("2026-12-22"),
  startTime: null,
  endTime: null,
  executionDatetime: null,
  waitingTimeStart: null,
  waitingTimeEnd: null,
  waitingTimeEndsNextDay: false,
  distanceKm: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as Trip;

/** The rules around a copy; what is stored is `trip-copy.db.spec.ts`. */
describe("TripService.copy", () => {
  const publish = jest.fn();
  const recalculation = stubPricingRecalculation();
  const repository = {
    findById: jest.fn(),
    findByIdentity: jest.fn(),
    findByBookingOnPlanningDate: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    runTripWriteTransaction: jest.fn(),
  };
  const service = new TripService(
    repository as unknown as TripRepository,
    {} as VehicleService,
    {} as DriverService,
    {
      resolveOne: () => Promise.resolve({ vehicle: null, effectiveDriver: null, pricing: null }),
    } as unknown as TripPlanningDataService,
    noDriverPinning(),
    { applyToNewTrip: jest.fn() } as unknown as AutomaticFlatPropertyService,
    recalculation,
    { publish } as unknown as DomainEventBus,
    { setContext: jest.fn(), log: jest.fn(), warn: jest.fn() } as unknown as AppLoggerService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    repository.findById.mockResolvedValue(SOURCE);
    repository.findByIdentity.mockResolvedValue(null);
    repository.findByBookingOnPlanningDate.mockResolvedValue(null);
    repository.create.mockImplementation((data: object) =>
      Promise.resolve({ ...SOURCE, tripGroupId: null, status: TripStatus.OPEN, ...data, id: "copy" }),
    );
    repository.runTripWriteTransaction.mockImplementation(stubTripWriteTransaction(repository));
  });

  const copyTo = (planningDate: string) => service.copy("source", { planningDate });

  it("answers with the new OPEN, unpriced Trip and prices nothing itself", async () => {
    await expect(copyTo("2026-12-29")).resolves.toMatchObject({
      id: "copy",
      status: TripStatus.OPEN,
      planningDate: "2026-12-29",
      pricing: null,
    });
    // Priced when it closes, like every new Trip.
    expect(publish).not.toHaveBeenCalled();
    expect(recalculation.recalculate).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
  });

  it("refuses the day the source is on, a DELETED source and an unknown one", async () => {
    await expect(copyTo("2026-12-22")).rejects.toBeInstanceOf(CopyToSameDateException);

    repository.findById.mockResolvedValue({ ...SOURCE, status: TripStatus.DELETED });
    await expect(copyTo("2026-12-29")).rejects.toBeInstanceOf(DeletedTripCannotBeCopiedException);

    repository.findById.mockResolvedValue(null);
    await expect(copyTo("2026-12-29")).rejects.toBeInstanceOf(TripNotFoundException);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("says why when the booking and container already are on that day", async () => {
    repository.findByBookingOnPlanningDate.mockResolvedValue({
      ...SOURCE,
      id: "other",
      planningDate: toUtcDate("2026-12-29"),
    });

    await expect(copyTo("2026-12-29")).rejects.toThrow(
      "Er bestaat al een rit met boekingsnummer ANR1 en met container EUCU1451295 op 29/12/2026. De rit is niet gekopieerd.",
    );
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("names the day a re-planned Trip is on now, when only its original day is in the way", async () => {
    repository.findByIdentity.mockResolvedValue(SOURCE);

    await expect(copyTo("2026-12-21")).rejects.toThrow(
      "die oorspronkelijk voor 21/12/2026 gepland was (nu op 22/12/2026)",
    );
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("reports the identity index as a duplicate, and any other failure as itself", async () => {
    const violation = (columns: string[]) =>
      new Prisma.PrismaClientKnownRequestError("unique", {
        code: "P2002",
        clientVersion: "test",
        meta: { target: columns },
      });

    repository.create.mockRejectedValueOnce(
      violation(["booking_number", "container_number", "original_planning_date"]),
    );
    await expect(copyTo("2026-12-29")).rejects.toBeInstanceOf(DuplicateTripOnCopyException);

    const other = violation(["something_else"]);
    repository.create.mockRejectedValueOnce(other);
    await expect(copyTo("2026-12-29")).rejects.toBe(other);
  });
});
