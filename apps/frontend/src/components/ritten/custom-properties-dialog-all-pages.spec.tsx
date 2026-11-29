import { render, screen } from "@testing-library/react";

import { CustomPropertiesDialog } from "./custom-properties-dialog";
import { buildTrip } from "@/app/trips/ritten-test-support";
import { request } from "@/lib/api/client";
import type { CustomProperty, Paginated } from "@/lib/api/types";
import { LanguageProvider } from "@/lib/i18n/language-provider";

jest.mock("@/lib/api/client", () => ({
  ...jest.requireActual("@/lib/api/client"),
  request: jest.fn(),
}));

const requestMock = request as jest.MockedFunction<typeof request>;
const TRIP = buildTrip({ id: "trip-1", bookingNumber: "ANRDUB2600001" });

function property(index: number): CustomProperty {
  return {
    id: `prop-${String(index).padStart(4, "0")}`,
    name: `Waarde ${index}`,
    description: null,
    pricingComponentId: null,
    defaultPrice: "10.00",
    isActive: true,
    isSystemManaged: false,
    isAssignable: true,
  };
}

/** More ACTIVE properties than the largest page the backend serves (200). */
const ACTIVE_CATALOG = Array.from({ length: 230 }, (_, index) => property(index + 1));

function serve(): void {
  requestMock.mockImplementation((...args: unknown[]) => {
    const [path, options] = args as [string, { query?: { page: number; pageSize: number } }?];

    if (path.startsWith("/api/v1/trip-custom-properties/trip/")) {
      return Promise.resolve({ items: [] });
    }

    const { page, pageSize } = options?.query ?? { page: 1, pageSize: 25 };
    const response: Paginated<CustomProperty> = {
      items: ACTIVE_CATALOG.slice((page - 1) * pageSize, page * pageSize),
      meta: {
        page,
        pageSize,
        totalItems: ACTIVE_CATALOG.length,
        totalPages: Math.ceil(ACTIVE_CATALOG.length / pageSize),
      },
    };

    return Promise.resolve(response);
  });
}

describe("the Trip's Custom Values dialog with a catalog beyond one page", () => {
  beforeEach(() => {
    requestMock.mockReset();
    window.localStorage.clear();
    serve();
  });

  it("offers every active property, including those on later pages", async () => {
    render(
      <LanguageProvider>
        <CustomPropertiesDialog trip={TRIP} onChanged={jest.fn()} onClose={jest.fn()} />
      </LanguageProvider>,
    );

    expect(await screen.findByRole("button", { name: "+ Waarde 230" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Waarde 1" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^\+ Waarde / })).toHaveLength(
      ACTIVE_CATALOG.length,
    );
  });
});
