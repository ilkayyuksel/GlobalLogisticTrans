import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  buildPage,
  buildTrip,
  listCalls,
  mutationCalls,
  renderRitten,
  respondWith,
  type BackendResponses,
} from "./ritten-test-support";
import { ApiError, request } from "@/lib/api/client";

jest.mock("@/lib/api/client", () => ({
  ...jest.requireActual("@/lib/api/client"),
  request: jest.fn(),
}));

jest.mock("@/lib/calendar/calendar-dates", () => ({
  ...jest.requireActual("@/lib/calendar/calendar-dates"),
  today: () => "2026-08-13",
}));

const requestMock = request as jest.MockedFunction<typeof request>;
const COPIES = "/api/v1/trips/trip-1/copies";

/** "Kopieer naar andere dag": what is asked, sent and shown. */
describe("copying a Trip to another day", () => {
  const source = buildTrip();
  const copy = buildTrip({ id: "copy", planningDate: "2026-08-14", vehicle: null, vehicleId: null });
  let responses: BackendResponses;
  let answer: () => Promise<unknown>;

  beforeEach(() => {
    requestMock.mockReset();
    window.localStorage.clear();
    window.history.replaceState(null, "", "/trips");
    responses = { trips: buildPage([source]) };
    answer = () => Promise.resolve(copy);
    respondWith(requestMock, responses);
    const backend = requestMock.getMockImplementation()!;
    requestMock.mockImplementation(((...args: Parameters<typeof request>) =>
      args[0] === COPIES ? answer() : backend(...args)) as typeof request);
  });

  const copies = () => mutationCalls(requestMock).filter(([path]) => path === COPIES);
  const confirm = () => screen.getByRole("button", { name: /Rit kopiëren|Bezig|Opslaan/ });

  async function openDialog(): Promise<HTMLElement> {
    renderRitten();
    await userEvent.click(
      await screen.findByRole("button", { name: "Kopieer naar andere dag ANRDUB2602247" }),
    );

    return screen.getByRole("dialog");
  }

  const chooseDate = (value: string) =>
    fireEvent.change(screen.getByLabelText("Nieuwe datum"), { target: { value } });

  it("names the Trip and its times, and asks for a date before anything is sent", async () => {
    const dialog = await openDialog();

    expect(within(dialog).getByText("ANRDUB2602247")).toBeInTheDocument();
    expect(within(dialog).getByText(/MSKU1234567/)).toBeInTheDocument();
    expect(within(dialog).getByText(/10:00 – 16:00/)).toBeInTheDocument();
    expect(confirm()).toBeDisabled();

    chooseDate("2026-08-13");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("andere datum");
    expect(confirm()).toBeDisabled();
    expect(copies()).toHaveLength(0);
  });

  it("sends the date alone, once, however often it is clicked", async () => {
    let release: (value: unknown) => void = () => undefined;
    answer = () => new Promise((resolve) => (release = resolve));
    await openDialog();
    chooseDate("2026-08-14");

    const button = confirm();
    fireEvent.click(button);
    fireEvent.click(button);
    release(copy);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(copies()).toHaveLength(1);
    expect(copies()[0][1]).toMatchObject({ method: "POST", body: { planningDate: "2026-08-14" } });
  });

  it("on another day: says where the copy is, stays put, and marks it when that day is opened", async () => {
    await openDialog();
    const listsBefore = listCalls(requestMock).length;
    chooseDate("2026-08-14");
    await userEvent.click(confirm());

    await screen.findByText(/Rit gekopieerd naar 14\/08\/2026.*buiten de periode/);
    expect(listCalls(requestMock)).toHaveLength(listsBefore);

    responses.trips = buildPage([copy]);
    await userEvent.click(screen.getByRole("button", { name: /volgende/i }));

    await waitFor(() =>
      expect(document.getElementById("trip-row-copy")?.className).toMatch(/trip-changed/),
    );
  });

  it("inside the period shown: refetches and marks the copy, not the source", async () => {
    window.history.replaceState(null, "", "/trips?view=week");
    await openDialog();
    responses.trips = buildPage([source, copy]);
    chooseDate("2026-08-14");
    await userEvent.click(confirm());

    await screen.findByText("Rit gekopieerd naar 14/08/2026");
    await waitFor(() =>
      expect(document.getElementById("trip-row-copy")?.className).toMatch(/trip-changed/),
    );
    expect(document.getElementById("trip-row-trip-1")?.className).not.toMatch(/trip-changed/);
  });

  it("keeps the dialog open with the backend's reason when the day is taken", async () => {
    answer = () => Promise.reject(new ApiError("CONFLICT", "Er bestaat al een rit op 14/08/2026.", 409));
    await openDialog();
    chooseDate("2026-08-14");
    await userEvent.click(confirm());

    expect(await screen.findByRole("alert")).toHaveTextContent("Er bestaat al een rit op 14/08/2026.");
    expect(screen.queryByText(/Rit gekopieerd/)).not.toBeInTheDocument();
  });
});
