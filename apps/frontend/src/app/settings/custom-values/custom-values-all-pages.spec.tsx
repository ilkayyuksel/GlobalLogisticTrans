import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import CustomValuesPage from "./page";
import { request } from "@/lib/api/client";
import type { CustomProperty, Paginated } from "@/lib/api/types";
import { LanguageProvider } from "@/lib/i18n/language-provider";
import { ThemeProvider } from "@/lib/theme/theme-provider";

jest.mock("@/lib/api/client", () => ({
  ...jest.requireActual("@/lib/api/client"),
  request: jest.fn(),
}));

const requestMock = request as jest.MockedFunction<typeof request>;

/**
 * Settings → Custom waarden with a catalog LARGER than one backend page.
 *
 * The regression: the page asked for one page of 100 and ignored `totalItems`.
 * The backend pages by display order, so the newest properties were the ones
 * dropped — and the alphabetical sort hid that anything was missing.
 */

const LONG_DESCRIPTION =
  "Wachttijd aan de terminal na het eerste uur, aangerekend per begonnen kwartier volgens de afspraak met de klant — " +
  "inclusief administratieve opvolging, documentcontrole en extra communicatie met de rederij en de douane.";

function property(index: number, extra: Partial<CustomProperty> = {}): CustomProperty {
  return {
    id: `prop-${String(index).padStart(4, "0")}`,
    name: `Waarde ${index}`,
    description: null,
    pricingComponentId: null,
    defaultPrice: "10.00",
    isActive: true,
    isSystemManaged: false,
    isAssignable: true,
    ...extra,
  };
}

/** 450 properties in display order; the special ones sit on the LAST page. */
function buildCatalog(): CustomProperty[] {
  const catalog = Array.from({ length: 445 }, (_, index) => property(index + 1));

  return [
    ...catalog,
    property(446, { name: "Ünïcödé & <Sjabloon> \"quote\" 'apos' €/ß/ş", description: "ç ğ ı ö ş ü — é è à" }),
    property(447, { name: "Lange omschrijving", description: LONG_DESCRIPTION }),
    property(448, { name: "Gearchiveerd", isActive: false }),
    property(449, { name: "Dubbel" }),
    property(450, { name: "Dubbel", isActive: false }),
  ];
}

let catalog: CustomProperty[];

function serveByPage(): void {
  requestMock.mockImplementation((...args: unknown[]) => {
    const [, options] = args as [
      string,
      { method?: string; query?: { page: number; pageSize: number } }?,
    ];

    if (options?.method && options.method !== "GET") {
      return Promise.resolve(catalog[0]);
    }

    const { page, pageSize } = options?.query ?? { page: 1, pageSize: 25 };
    const response: Paginated<CustomProperty> = {
      items: catalog.slice((page - 1) * pageSize, page * pageSize),
      meta: {
        page,
        pageSize,
        totalItems: catalog.length,
        totalPages: Math.ceil(catalog.length / pageSize),
      },
    };

    return Promise.resolve(response);
  });
}

function listRequests() {
  return requestMock.mock.calls.filter(
    ([, options]) => ((options as { method?: string } | undefined)?.method ?? "GET") === "GET",
  );
}

function renderPage() {
  return render(
    <ThemeProvider>
      <LanguageProvider>
        <CustomValuesPage />
      </LanguageProvider>
    </ThemeProvider>,
  );
}

function bodyRows(): HTMLElement[] {
  const [, ...rows] = within(screen.getByRole("table")).getAllByRole("row");

  return rows;
}

describe("Custom values beyond one page", () => {
  beforeEach(() => {
    requestMock.mockReset();
    window.localStorage.clear();
    catalog = buildCatalog();
    serveByPage();
  });

  it("shows every stored property, once each, from all pages", async () => {
    renderPage();

    await screen.findByText("Waarde 445");
    const rows = bodyRows();

    expect(rows).toHaveLength(catalog.length);
    expect(screen.getByText("Waarde 1")).toBeInTheDocument();
    expect(screen.getByText("Waarde 250")).toBeInTheDocument();
    expect(listRequests()).toHaveLength(3);
  });

  it("shows inactive properties and same-named properties alike", async () => {
    renderPage();

    const archived = (await screen.findByText("Gearchiveerd")).closest("tr") as HTMLElement;

    expect(within(archived).getByText("Inactief")).toBeInTheDocument();
    expect(screen.getAllByText("Dubbel")).toHaveLength(2);
  });

  it("renders long text in full and special characters exactly", async () => {
    renderPage();

    expect(await screen.findByText(LONG_DESCRIPTION)).toBeInTheDocument();
    expect(
      screen.getByText("Ünïcödé & <Sjabloon> \"quote\" 'apos' €/ß/ş"),
    ).toBeInTheDocument();
    expect(screen.getByText("ç ğ ı ö ş ü — é è à")).toBeInTheDocument();
  });

  it("keeps the alphabetical, numeric-aware order across pages", async () => {
    renderPage();

    await screen.findByText("Waarde 445");
    const names = bodyRows().map((row) => row.querySelector("td")?.textContent);

    expect(names.indexOf("Waarde 2")).toBeLessThan(names.indexOf("Waarde 10"));
    expect(names.indexOf("Waarde 10")).toBeLessThan(names.indexOf("Waarde 445"));
    expect(names.indexOf("Dubbel")).toBeLessThan(names.indexOf("Gearchiveerd"));
  });

  it("reloads the whole catalog after an edit, without duplicates", async () => {
    renderPage();

    const row = (await screen.findByText("Waarde 445")).closest("tr") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: "Bewerken" }));
    await userEvent.click(screen.getByRole("button", { name: "Opslaan" }));

    await waitFor(() => expect(listRequests()).toHaveLength(6));
    expect(bodyRows()).toHaveLength(catalog.length);
  });
});
