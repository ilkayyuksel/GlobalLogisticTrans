import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  buildPage,
  buildPricing,
  buildTrip,
  renderRitten,
  respondWith,
  type BackendResponses,
} from "./ritten-test-support";
import { HIGHLIGHT_DURATION_MS } from "@/hooks/use-trip-highlights";
import { ApiError, request } from "@/lib/api/client";
import type { Trip } from "@/lib/api/types";

jest.mock("@/lib/api/client", () => ({
  ...jest.requireActual("@/lib/api/client"),
  request: jest.fn(),
}));

jest.mock("@/lib/calendar/calendar-dates", () => ({
  ...jest.requireActual("@/lib/calendar/calendar-dates"),
  today: () => "2026-08-13",
}));

const requestMock = request as jest.MockedFunction<typeof request>;
const LIST = "/api/v1/trips";
const WEEKEND = { id: "assignment-1", customPropertyId: "p1", customProperty: { id: "p1", name: "Weekend", isActive: true }, isRequired: false };

/**
 * The orange mark on a row that was just changed, and the scroll that follows
 * a row its truck moved. The timing itself is `use-trip-highlights.spec.tsx`
 * and the distance is `trip-row.spec.ts`; here, which ACTIONS reach them.
 */
describe("marking a changed Trip in the Ritten list", () => {
  const scrollBy = jest.fn();
  let responses: BackendResponses;
  /** Holds back the NEXT refetch of the list, to look at the page before it. */
  let holdList: Promise<void> | null;
  /** Refuses the next write. */
  let refusal: ApiError | null;

  const first = buildTrip({ id: "first", bookingNumber: "FIRST", pricing: buildPricing(), status: "CLOSED" });
  const second = buildTrip({ id: "second", bookingNumber: "SECOND" });
  const loose = buildTrip({ id: "third", bookingNumber: "THIRD", vehicleId: null, vehicle: null, effectiveDriver: null });

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, "", "/trips");
    scrollBy.mockReset();
    window.scrollBy = scrollBy as typeof window.scrollBy;
    holdList = null;
    refusal = null;
    responses = {
      trips: buildPage([first, second, loose]),
      vehicles: [{ id: "vehicle-1", licensePlate: "1-ABC-123" }, { id: "vehicle-2", licensePlate: "2-DEF-456" }],
      onTripUpdate: ({ tripId, body }) => ({ ...tripById(tripId), ...body }) as Trip,
      availableCustomProperties: [{ id: "p1", name: "Weekend", isActive: true }],
      onCustomPropertyMutation: () => ({ pricing: null }),
      onPricingOverride: () => buildPricing({ tarief: "1.00" }),
    };
    respondWith(requestMock, responses);
    const backend = requestMock.getMockImplementation()!;

    requestMock.mockImplementation((async (...args: Parameters<typeof request>) => {
      const [path, options] = args;

      if (options?.method && refusal) {
        throw refusal;
      }
      if (path === LIST && options?.query?.pageSize !== 1 && holdList) {
        await holdList;
      }

      const response = await backend(...args);

      // Every real answer is a new object; the fixture hands out the same one.
      return path === LIST ? { ...(response as object) } : response;
    }) as typeof request);
  });

  const tripById = (id: string) => [first, second, loose].find((trip) => trip.id === id) as Trip;
  const rowOf = (booking: string) => screen.getByRole("link", { name: booking }).closest("tr") as HTMLElement;
  const isMarked = (booking: string) => /trip-changed-(odd|even)/.test(rowOf(booking).className);
  const marked = () => ["FIRST", "SECOND", "THIRD"].filter(isMarked);

  /** How often the rows were fetched; the counts ask for a page of one. */
  const pagesRead = () =>
    requestMock.mock.calls.filter(
      ([path, options]) => path === LIST && options?.query?.pageSize !== 1,
    ).length;

  async function show(): Promise<void> {
    renderRitten();
    await screen.findByRole("link", { name: "FIRST" });
  }

  async function select(...bookings: string[]): Promise<void> {
    for (const booking of bookings) {
      await userEvent.click(screen.getByRole("checkbox", { name: `Selecteer rit ${booking}` }));
    }
  }

  async function edit(booking: string, label: string, value: string): Promise<void> {
    await userEvent.click(within(rowOf(booking)).getByRole("button", { name: label }));
    const input = within(rowOf(booking)).getByRole("textbox", { name: label });
    await userEvent.clear(input);
    await userEvent.type(input, value);
    await userEvent.click(screen.getByRole("button", { name: "Opslaan" }));
  }

  async function chooseVehicle(booking: string, vehicleId: string): Promise<void> {
    await userEvent.click(within(rowOf(booking)).getByRole("button", { name: "Voertuig" }));
    await userEvent.selectOptions(
      within(rowOf(booking)).getByRole("combobox", { name: "Voertuig" }),
      vehicleId,
    );
  }

  it("marks nothing when the list loads", async () => {
    await show();

    expect(marked()).toEqual([]);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  describe("assigning a truck and its driver", () => {
    /** Where jsdom would put each row, had it a layout: off screen below. */
    function layOut(topOf: (booking: string) => number): void {
      jest.spyOn(HTMLTableRowElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLTableRowElement,
      ) {
        const booking = this.querySelector("a")?.textContent ?? "";

        return { top: topOf(booking), bottom: topOf(booking) + 60, height: 60 } as DOMRect;
      });
      Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 800 });
    }

    afterEach(() => jest.restoreAllMocks());

    it("waits for the moved row, then scrolls to it there and marks it", async () => {
      await show();
      let release: () => void = () => undefined;
      holdList = new Promise((resolve) => (release = resolve));
      // Moved to the top, out of view above; its old place was on screen.
      let hasMoved = false;
      layOut((booking) => (hasMoved && booking === "THIRD" ? -500 : 300));
      await chooseVehicle("THIRD", "vehicle-1");

      await screen.findByText("Rit bijgewerkt");
      expect(marked()).toEqual([]);
      expect(scrollBy).not.toHaveBeenCalled();

      responses.trips = buildPage([{ ...second, id: "third", bookingNumber: "THIRD" }, first, second]);
      hasMoved = true;
      await act(async () => release());

      await waitFor(() => expect(marked()).toEqual(["THIRD"]));
      expect(scrollBy).toHaveBeenCalledTimes(1);
      expect(scrollBy.mock.calls[0][0].top).toBeLessThan(-500);
    });

    it("marks without scrolling when the row is already in view", async () => {
      await show();
      layOut(() => 300);
      await chooseVehicle("SECOND", "vehicle-2");

      await waitFor(() => expect(marked()).toEqual(["SECOND"]));
      expect(scrollBy).not.toHaveBeenCalled();
    });

    it("marks a removed truck, and stays where the operator is", async () => {
      await show();
      layOut(() => 5000);
      await chooseVehicle("SECOND", "");

      await waitFor(() => expect(marked()).toEqual(["SECOND"]));
      expect(scrollBy).not.toHaveBeenCalled();
    });

    it("neither marks nor scrolls when the backend refuses", async () => {
      await show();
      layOut(() => 5000);
      refusal = new ApiError("CONFLICT", "Voertuig is inactief", 409);
      await chooseVehicle("SECOND", "vehicle-2");

      await screen.findAllByText(/Voertuig is inactief/);
      expect(marked()).toEqual([]);
      expect(scrollBy).not.toHaveBeenCalled();
    });
  });

  it("marks an edited container number, and never scrolls for it", async () => {
    await show();
    await edit("SECOND", "Containernummer", "TCLU7654321");

    await waitFor(() => expect(marked()).toEqual(["SECOND"]));
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("marks nothing for a refused edit", async () => {
    await show();
    refusal = new ApiError("CONFLICT", "Bestaat al", 409);
    await edit("SECOND", "Containernummer", "TCLU7654321");

    await screen.findAllByText(/Bestaat al/);
    expect(marked()).toEqual([]);
  });

  it("marks a changed status, payment and price from the row's own buttons", async () => {
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Afwerken SECOND" }));
    await waitFor(() => expect(marked()).toEqual(["SECOND"]));

    await userEvent.click(screen.getByRole("button", { name: "Prijs opnieuw berekenen FIRST" }));
    await waitFor(() => expect(marked()).toEqual(["FIRST", "SECOND"]));

    await userEvent.click(within(rowOf("THIRD")).getByRole("button", { name: /betaald/i }));
    await waitFor(() => expect(marked()).toEqual(["FIRST", "SECOND", "THIRD"]));
  });

  it("restarts the fade when a marked row changes again", async () => {
    await show();
    const pay = () => within(rowOf("SECOND")).getByRole("button", { name: /betaald/i });
    await userEvent.click(pay());
    await waitFor(() => expect(rowOf("SECOND")).toHaveClass("trip-changed-odd"));
    await userEvent.click(pay());

    await waitFor(() => expect(rowOf("SECOND")).toHaveClass("trip-changed-even"));
  });

  describe("editing Custom Properties", () => {
    const openProperties = () =>
      userEvent.click(screen.getByRole("button", { name: "Custom waarden beheren SECOND" }));
    const close = () => userEvent.click(screen.getByRole("button", { name: "Sluiten" }));

    /** Adds and waits until the dialog shows the backend's new set. */
    async function add(): Promise<void> {
      const button = await screen.findByRole("button", { name: "+ Weekend" });
      responses.assignedCustomProperties = [WEEKEND];
      await userEvent.click(button);
      await screen.findByRole("button", { name: "Verwijderen" });
    }

    async function remove(): Promise<void> {
      const button = await screen.findByRole("button", { name: "Verwijderen" });
      responses.assignedCustomProperties = [];
      await userEvent.click(button);
      await screen.findByRole("button", { name: "+ Weekend" });
    }

    it.each([
      ["added", [], add],
      ["removed", [WEEKEND], remove],
    ])("marks one that was %s only once the dialog is gone and the list is new", async (_, assigned, change) => {
      responses.assignedCustomProperties = assigned;
      await show();
      await openProperties();
      await change();
      expect(marked()).toEqual([]);

      let release: () => void = () => undefined;
      holdList = new Promise((resolve) => (release = resolve));
      await close();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(marked()).toEqual([]);

      await act(async () => release());
      await waitFor(() => expect(marked()).toEqual(["SECOND"]));
      expect(scrollBy).not.toHaveBeenCalled();
    });

    it("marks once, after one refetch, for several changes in one dialog", async () => {
      await show();
      const listsBefore = pagesRead();
      await openProperties();
      await add();
      await remove();
      await add();
      expect(pagesRead()).toBe(listsBefore);
      await close();

      // The first run is the odd one: a second mark would have made it even.
      await waitFor(() => expect(rowOf("SECOND")).toHaveClass("trip-changed-odd"));
      expect(pagesRead()).toBe(listsBefore + 1);
    });

    it("marks again for a later change, in a new dialog", async () => {
      await show();
      await openProperties();
      await add();
      await close();
      await waitFor(() => expect(rowOf("SECOND")).toHaveClass("trip-changed-odd"));
      await openProperties();
      await remove();
      await close();

      await waitFor(() => expect(rowOf("SECOND")).toHaveClass("trip-changed-even"));
    });

    it("marks a save that is confirmed after the dialog was closed", async () => {
      let confirm: () => void = () => undefined;
      const confirmed = new Promise<void>((resolve) => (confirm = resolve));
      responses.onCustomPropertyMutation = () => confirmed.then(() => ({ pricing: null }));
      await show();
      await openProperties();
      await userEvent.click(await screen.findByRole("button", { name: "+ Weekend" }));
      await close();
      expect(marked()).toEqual([]);

      await act(async () => confirm());
      await waitFor(() => expect(marked()).toEqual(["SECOND"]));
    });

    it("neither refetches nor marks when nothing was changed", async () => {
      await show();
      const listsBefore = pagesRead();
      await openProperties();
      await screen.findByRole("button", { name: "+ Weekend" });
      await close();

      expect(pagesRead()).toBe(listsBefore);
      expect(marked()).toEqual([]);
    });

    it("neither refetches nor marks when the save was refused", async () => {
      await show();
      const listsBefore = pagesRead();
      await openProperties();
      const button = await screen.findByRole("button", { name: "+ Weekend" });
      refusal = new ApiError("CONFLICT", "Al toegewezen", 409);
      await userEvent.click(button);
      await screen.findByText("Al toegewezen");
      await close();

      expect(pagesRead()).toBe(listsBefore);
      expect(marked()).toEqual([]);
    });
  });

  describe("bulk actions", () => {
    it.each([
      ["Prijs herberekenen", "/api/v1/pricing-reprocess"],
      ["Brandstof herberekenen", "/api/v1/pricing-reprocess"],
    ])("%s marks what was recalculated and not what was skipped or failed", async (button) => {
      await show();
      const backend = requestMock.getMockImplementation()!;
      requestMock.mockImplementation(((...args: Parameters<typeof request>) =>
        args[1]?.method === "POST"
          ? Promise.resolve({
              reprocessedCount: 1,
              skippedCount: 1,
              failedCount: 1,
              results: [
                { tripId: "first", outcome: "REPROCESSED", reasonCode: null, message: null, snapshot: null },
                { tripId: "second", outcome: "SKIPPED", reasonCode: "NOT_CLOSED", message: null, snapshot: null },
                { tripId: "third", outcome: "FAILED", reasonCode: "X", message: "x", snapshot: null },
              ],
            })
          : backend(...args)) as typeof request);
      await select("FIRST", "SECOND", "THIRD");
      await userEvent.click(screen.getByRole("button", { name: button }));

      await waitFor(() => expect(marked()).toEqual(["FIRST"]));
    });

    it("completing marks every Trip that closed, not the one already closed, and does not scroll", async () => {
      await show();
      await select("FIRST", "SECOND", "THIRD");
      await userEvent.click(screen.getByRole("button", { name: "Afwerken" }));

      await waitFor(() => expect(marked()).toEqual(["SECOND", "THIRD"]));
      expect(scrollBy).not.toHaveBeenCalled();
    });
  });

  it("keeps the mark on its Trip when the list is sorted another way", async () => {
    await show();
    await edit("SECOND", "Containernummer", "TCLU7654321");
    await waitFor(() => expect(marked()).toEqual(["SECOND"]));

    responses.trips = buildPage([loose, second, first]);
    await userEvent.click(screen.getByRole("radio", { name: "Begin" }));
    await waitFor(() => expect(rowOf("THIRD").compareDocumentPosition(rowOf("FIRST")) & 4).toBeTruthy());

    expect(marked()).toEqual(["SECOND"]);
  });

  it("fades as long as the row stays marked, and stands still for reduced motion", () => {
    const css = readFileSync(join(__dirname, "../globals.css"), "utf8");

    expect(css.match(/animation: trip-changed-(odd|even) 4s/g)).toHaveLength(2);
    expect(HIGHLIGHT_DURATION_MS).toBe(4000);
    expect(css.split("@media (prefers-reduced-motion: reduce)")[1]).toMatch(
      /animation: none;\s+background-color/,
    );
  });
});
