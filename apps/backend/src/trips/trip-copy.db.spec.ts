import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Trip, TripDirection, TripStatus } from "@prisma/client";

import { DomainEventBus } from "../common/events/domain-event-bus";
import { toIsoDate, toUtcDate } from "../common/dates";
import { CustomPropertyService } from "../custom-properties/custom-property.service";
import { DriverService } from "../drivers/driver.service";
import { AppLoggerService } from "../logger/app-logger.service";
import { stubPricingRecalculation } from "../pricing-engine/pricing-recalculation.double";
import { PrismaService } from "../prisma/prisma.service";
import { VehicleService } from "../vehicles/vehicle.service";
import { AutomaticFlatPropertyService } from "./automatic-flat.service";
import {
  DuplicateTripOnCopyException,
  MissingRequiredCustomPropertyException,
} from "./exceptions/trip.exceptions";
import { noDriverPinning } from "./trip-driver-pinning.double";
import { TripPlanningDataService } from "./trip-planning-data.service";
import { TripRepository } from "./trip.repository";
import { TripService } from "./trip.service";

/**
 * Copying a Trip against a REAL database: the row as stored beside its source,
 * the tables that must stay empty for it, and two sessions copying at once.
 *
 * Opt-in: runs only when TEST_DATABASE_URL points at a throw-away database.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const describeWithDatabase = DATABASE_URL ? describe : describe.skip;
const TARGET = "2026-12-29";

describeWithDatabase("copying a Trip against a real database", () => {
  const clients: PrismaClient[] = [];
  let client: PrismaClient;
  let trips: TripService;
  /** The active Flat property, or null for "not configured". */
  let flatId: string | null;

  const logger = {
    setContext: jest.fn(),
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as AppLoggerService;

  function connect(): PrismaClient {
    const connected = new PrismaClient({
      adapter: new PrismaPg({ connectionString: DATABASE_URL as string, max: 1 }),
    });
    clients.push(connected);

    return connected;
  }

  function serviceOn(connected: PrismaClient): TripService {
    return new TripService(
      new TripRepository(connected as unknown as PrismaService),
      {} as VehicleService,
      {} as DriverService,
      {
        resolveOne: jest.fn().mockResolvedValue({ vehicle: null, effectiveDriver: null }),
      } as unknown as TripPlanningDataService,
      noDriverPinning(),
      new AutomaticFlatPropertyService(
        {
          findActiveByName: () => Promise.resolve(flatId === null ? null : { id: flatId }),
        } as unknown as CustomPropertyService,
        logger,
      ),
      stubPricingRecalculation(),
      { publish: jest.fn() } as unknown as DomainEventBus,
      logger,
    );
  }

  beforeEach(() => {
    client = connect();
    trips = serviceOn(client);
    flatId = null;
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((connected) => connected.$disconnect()));
  });

  const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stored = (id: string) => client.trip.findUniqueOrThrow({ where: { id } });
  const time = (clock: string) => new Date(`1970-01-01T${clock}:00.000Z`);

  /** A CLOSED, paid, priced leg of a group: everything a copy must not take over. */
  async function carriedOutTrip(overrides: Partial<Trip> = {}): Promise<Trip> {
    const email = await client.importedEmail.create({
      data: {
        senderEmail: "orders@example.test",
        subject: "NEW",
        messageId: unique(),
        receivedAt: new Date(),
        importType: "NEW",
      },
    });
    const document = await client.pdfDocument.create({
      data: {
        importedEmailId: email.id,
        importSource: "EMAIL",
        originalFilename: "order.pdf",
        storagePath: `pdf/${unique()}`,
        fileSizeBytes: 10n,
        fileHash: unique(),
        mimeType: "application/pdf",
      },
    });
    const vehicle = await client.vehicle.create({
      data: { licensePlate: `C-${unique()}`, displayColor: "#000000" },
    });
    const driver = await client.driver.create({ data: { name: "Ahmed" } });
    const group = await client.tripGroup.create({ data: {} });
    const source = await client.trip.create({
      data: {
        pdfDocumentId: document.id,
        tripGroupId: group.id,
        vehicleId: vehicle.id,
        driverId: driver.id,
        status: TripStatus.CLOSED,
        isLooseTrip: true,
        isPaid: true,
        direction: TripDirection.COLLECTION,
        bookingNumber: `ANR${unique()}`,
        containerNumber: "EUCU1451295",
        containerType: "45PH",
        terminal: "PSA Quay 869",
        destinationCity: "Dourges",
        destinationCountry: "France",
        originalPlanningDate: toUtcDate("2026-12-21"),
        planningDate: toUtcDate("2026-12-22"),
        startTime: time("08:00"),
        endTime: time("16:00"),
        executionDatetime: new Date("2026-12-22T09:00:00Z"),
        waitingTimeStart: time("09:00"),
        waitingTimeEnd: time("11:00"),
        waitingTimeMinutes: 120,
        distanceKm: 120,
        tarNummer: "TAR-1",
        internalNotes: "Chauffeur belde",
        parserMetadata: { raw: { date: "21/12/2026" } },
        ...(overrides as object),
      },
    });

    const property = await client.customProperty.create({
      data: { name: `P-${unique()}`, displayOrder: 1 },
    });
    await client.tripCustomProperty.create({
      data: { tripId: source.id, customPropertyId: property.id },
    });
    await client.tripPricing.create({
      data: {
        tripId: source.id,
        totalPrice: 999,
        calculatedAt: new Date(),
        pricingEngineVersion: "1",
        pricingRuleVersion: "1",
        calculationStatus: "CALCULATED",
      },
    });
    await client.tripPricingOverride.create({
      data: { tripId: source.id, componentCode: "BASE_PRICE", amount: 777, overriddenBy: "test" },
    });
    await client.costConfirmation.create({
      data: {
        tripId: source.id,
        pdfDocumentId: document.id,
        ccNumber: "1",
        costCode: "WAIT",
        amount: 50,
        receivedAt: new Date(),
      },
    });
    await client.tripHistory.create({
      data: { tripId: source.id, eventType: "UPDATE_APPLIED", performedBy: "test" },
    });
    const route = await client.routePricing.create({
      data: { routeName: "r", departure: unique(), destination: "b", basePrice: 1 },
    });
    await client.tripRouteSelection.create({
      data: { tripId: source.id, routePricingId: route.id },
    });

    return source;
  }

  it("stores the transport order on the new day and a fresh Trip around it", async () => {
    const source = await carriedOutTrip();
    const [emails, documents] = [await client.importedEmail.count(), await client.pdfDocument.count()];

    const { id } = await trips.copy(source.id, { planningDate: TARGET });
    const { id: _id, createdAt: _created, updatedAt: _updated, ...copy } = await stored(id);

    expect(id).not.toBe(source.id);
    expect(copy).toEqual({
      pdfDocumentId: source.pdfDocumentId,
      bookingNumber: source.bookingNumber,
      containerNumber: source.containerNumber,
      containerType: source.containerType,
      direction: source.direction,
      terminal: source.terminal,
      destinationCity: source.destinationCity,
      destinationCountry: source.destinationCountry,
      startTime: source.startTime,
      endTime: source.endTime,
      parserMetadata: source.parserMetadata,
      planningDate: toUtcDate(TARGET),
      originalPlanningDate: toUtcDate(TARGET),
      // Everything below is what any new Trip starts with.
      status: TripStatus.OPEN,
      tripGroupId: null,
      vehicleId: null,
      driverId: null,
      driverSource: null,
      isLooseTrip: false,
      isPaid: false,
      executionDatetime: null,
      waitingTimeStart: null,
      waitingTimeEnd: null,
      waitingTimeEndsNextDay: false,
      waitingTimeMinutes: null,
      distanceKm: null,
      tarNummer: null,
      internalNotes: null,
    });

    // The document is shared: no second file, no second email.
    expect(await client.importedEmail.count()).toBe(emails);
    expect(await client.pdfDocument.count()).toBe(documents);
  });

  it("gives the copy no property, price, correction, route choice, CC or history", async () => {
    const source = await carriedOutTrip();
    const { id: tripId } = await trips.copy(source.id, { planningDate: TARGET });
    const rowsOf = (id: string) =>
      Promise.all([
        client.tripCustomProperty.count({ where: { tripId: id } }),
        client.tripPricing.count({ where: { tripId: id } }),
        client.tripPricingOverride.count({ where: { tripId: id } }),
        client.tripRouteSelection.count({ where: { tripId: id } }),
        client.costConfirmation.count({ where: { tripId: id } }),
        client.tripHistory.count({ where: { tripId: id } }),
      ]);

    expect(await rowsOf(tripId)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await rowsOf(source.id)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it("leaves the source row exactly as it was, updated_at included", async () => {
    const source = await carriedOutTrip();

    await trips.copy(source.id, { planningDate: TARGET });

    expect(await stored(source.id)).toEqual(source);
  });

  it("refuses a second copy to the same day", async () => {
    const source = await carriedOutTrip();
    await trips.copy(source.id, { planningDate: TARGET });

    await expect(trips.copy(source.id, { planningDate: TARGET })).rejects.toBeInstanceOf(
      DuplicateTripOnCopyException,
    );
    expect(await client.trip.count({ where: { bookingNumber: source.bookingNumber } })).toBe(2);
  });

  it.each([
    ["with a booking number", {}],
    ["with no booking number", { bookingNumber: null, containerNumber: `NOBOOK${Date.now()}` }],
  ])("lets one of two simultaneous copies through, %s", async (_name, overrides) => {
    const source = await carriedOutTrip(overrides);
    const [first, second] = [connect(), connect()];

    /*
     * Neither session may insert before both have checked: that is the moment
     * the checks cannot see each other and only the index can decide.
     */
    let waiting = 0;
    let release: () => void = () => undefined;
    const bothChecked = new Promise<void>((resolve) => (release = resolve));
    const create = jest
      .spyOn(TripRepository.prototype, "create")
      .mockImplementation(async function (this: TripRepository, data) {
        waiting += 1;
        if (waiting === 2) {
          release();
        }
        await bothChecked;

        return (this as unknown as { prisma: PrismaClient }).prisma.trip.create({ data });
      });

    try {
      const results = await Promise.allSettled(
        [first, second].map((session) =>
          serviceOn(session).copy(source.id, { planningDate: TARGET }),
        ),
      );
      const refused = results.filter((result) => result.status === "rejected");

      expect(refused).toHaveLength(1);
      expect((refused[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        DuplicateTripOnCopyException,
      );
    } finally {
      create.mockRestore();
    }

    expect(
      await connect().trip.count({
        where: { containerNumber: source.containerNumber, bookingNumber: source.bookingNumber },
      }),
    ).toBe(2);
  });

  it("leaves nothing behind when the Flat its container needs is not configured", async () => {
    const source = await carriedOutTrip({ containerType: "20FL" });

    await expect(trips.copy(source.id, { planningDate: TARGET })).rejects.toBeInstanceOf(
      MissingRequiredCustomPropertyException,
    );
    expect(await connect().trip.count({ where: { bookingNumber: source.bookingNumber } })).toBe(1);
  });

  it("gives a 20FL copy the automatic Flat of any new Trip, and only that", async () => {
    const source = await carriedOutTrip({ containerType: "20FL" });
    flatId = (await client.customProperty.create({ data: { name: `Flat-${unique()}`, displayOrder: 1 } })).id;

    const { id } = await trips.copy(source.id, { planningDate: TARGET });

    expect(
      await client.tripCustomProperty.findMany({
        where: { tripId: id },
        select: { customPropertyId: true, isAutomatic: true },
      }),
    ).toEqual([{ customPropertyId: flatId, isAutomatic: true }]);
  });

  it("is found in the list on the chosen day", async () => {
    const source = await carriedOutTrip();
    const { id } = await trips.copy(source.id, { planningDate: TARGET });

    const page = await new TripRepository(client as unknown as PrismaService).findPage({
      planningDate: toUtcDate(TARGET),
      bookingNumber: source.bookingNumber as string,
      skip: 0,
      take: 10,
    });

    expect(page.items.map((trip) => [trip.id, toIsoDate(trip.planningDate as Date)])).toEqual([
      [id, TARGET],
    ]);
  });
});
