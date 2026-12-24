import { revealTripRow, tripRowId } from "./trip-row";

const DAY_HEADING = 48;
const COLUMN_HEADERS = 32;
const VIEWPORT = 800;

/** jsdom has no layout, so the row and what sticks above it get their sizes here. */
function showRow(top: number, height = 60): void {
  document.body.innerHTML = `<section><header></header>
    <table><thead></thead><tbody><tr id="${tripRowId("a")}"></tr></tbody></table></section>`;
  const size = (selector: string, rect: Partial<DOMRect>) => {
    document.querySelector(selector)!.getBoundingClientRect = () => rect as DOMRect;
  };

  size("header", { height: DAY_HEADING });
  size("thead", { height: COLUMN_HEADERS });
  size("tr", { top, bottom: top + height });
}

describe("revealTripRow", () => {
  const scrollBy = jest.fn();

  beforeEach(() => {
    scrollBy.mockReset();
    window.scrollBy = scrollBy as typeof window.scrollBy;
    Object.defineProperty(document.documentElement, "clientHeight", {
      configurable: true,
      value: VIEWPORT,
    });
    Reflect.deleteProperty(window, "matchMedia");
  });

  it("does not scroll when the whole row is visible", () => {
    showRow(DAY_HEADING + COLUMN_HEADERS);
    revealTripRow("a");
    showRow(VIEWPORT - 60);
    revealTripRow("a");

    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("scrolls up until the row is clear of the sticky headers", () => {
    showRow(-1000);
    revealTripRow("a");

    const { top, behavior } = scrollBy.mock.calls[0][0];
    expect(behavior).toBe("smooth");
    expect(-1000 - top).toBeGreaterThanOrEqual(DAY_HEADING + COLUMN_HEADERS);
  });

  it("counts a row hidden behind the sticky headers as not visible", () => {
    showRow(50);
    revealTripRow("a");

    expect(scrollBy.mock.calls[0][0].top).toBeLessThan(0);
  });

  it("scrolls down until the bottom of the row is on screen, never sideways", () => {
    showRow(2000);
    revealTripRow("a");

    const options = scrollBy.mock.calls[0][0];
    expect(2060 - options.top).toBeLessThanOrEqual(VIEWPORT);
    expect(options).not.toHaveProperty("left");
  });

  it("jumps instead of gliding when the user asked for less motion", () => {
    window.matchMedia = ((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
    })) as typeof window.matchMedia;
    showRow(-1000);
    revealTripRow("a");

    expect(scrollBy.mock.calls[0][0].behavior).toBe("instant");
  });

  it("leaves the page alone when the row is not in the list", () => {
    document.body.innerHTML = "";
    revealTripRow("a");

    expect(scrollBy).not.toHaveBeenCalled();
  });
});
