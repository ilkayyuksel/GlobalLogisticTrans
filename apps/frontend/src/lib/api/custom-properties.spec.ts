import { request } from "./client";
import {
  CUSTOM_PROPERTY_PAGE_SIZE,
  listAllCustomProperties,
} from "./custom-properties";
import type { CustomProperty, Paginated } from "./types";

jest.mock("./client", () => ({
  ...jest.requireActual("./client"),
  request: jest.fn(),
}));

const requestMock = request as jest.MockedFunction<typeof request>;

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

function catalog(count: number): CustomProperty[] {
  return Array.from({ length: count }, (_, index) => property(index + 1));
}

/** Serves `items` the way the backend pages them: by `page` and `pageSize`. */
function serve(items: readonly CustomProperty[]): void {
  requestMock.mockImplementation((...args: unknown[]) => {
    const [, options] = args as [string, { query: { page: number; pageSize: number } }];
    const { page, pageSize } = options.query;
    const response: Paginated<CustomProperty> = {
      items: items.slice((page - 1) * pageSize, page * pageSize),
      meta: {
        page,
        pageSize,
        totalItems: items.length,
        totalPages: Math.ceil(items.length / pageSize),
      },
    };

    return Promise.resolve(response);
  });
}

function requestedQueries() {
  return requestMock.mock.calls.map(
    ([, options]) => (options as { query: Record<string, unknown> }).query,
  );
}

describe("listAllCustomProperties", () => {
  beforeEach(() => requestMock.mockReset());

  it("returns every property when the catalog spans several pages", async () => {
    const all = catalog(CUSTOM_PROPERTY_PAGE_SIZE * 2 + 37);
    serve(all);

    const collected = await listAllCustomProperties();

    expect(collected).toHaveLength(all.length);
    expect(collected.map((item) => item.id)).toEqual(all.map((item) => item.id));
    expect(requestedQueries().map((query) => query.page)).toEqual([1, 2, 3]);
  });

  it("asks once when everything fits on the first page", async () => {
    serve(catalog(12));

    expect(await listAllCustomProperties()).toHaveLength(12);
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("uses the largest page the backend accepts and forwards the filters", async () => {
    serve(catalog(3));

    await listAllCustomProperties({ isActive: true, search: "wacht" });

    expect(requestedQueries()[0]).toEqual({
      page: 1,
      pageSize: CUSTOM_PROPERTY_PAGE_SIZE,
      search: "wacht",
      isActive: true,
    });
  });

  it("keeps a property once when a concurrent insert shifts it onto the next page", async () => {
    const all = catalog(CUSTOM_PROPERTY_PAGE_SIZE + 5);
    const lastOfPageOne = all[CUSTOM_PROPERTY_PAGE_SIZE - 1];
    requestMock
      .mockResolvedValueOnce({
        items: all.slice(0, CUSTOM_PROPERTY_PAGE_SIZE),
        meta: { page: 1, pageSize: 200, totalItems: all.length, totalPages: 2 },
      })
      .mockResolvedValueOnce({
        // A row inserted ahead pushed the old last row of page one onto page two.
        items: [lastOfPageOne, ...all.slice(CUSTOM_PROPERTY_PAGE_SIZE)],
        meta: { page: 2, pageSize: 200, totalItems: all.length + 1, totalPages: 2 },
      });

    const collected = await listAllCustomProperties();
    const ids = collected.map((item) => item.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(all.map((item) => item.id));
  });

  it("stops when the set shrank and a later page comes back empty", async () => {
    requestMock
      .mockResolvedValueOnce({
        items: catalog(CUSTOM_PROPERTY_PAGE_SIZE),
        meta: { page: 1, pageSize: 200, totalItems: 650, totalPages: 4 },
      })
      .mockResolvedValueOnce({
        items: [],
        meta: { page: 2, pageSize: 200, totalItems: 200, totalPages: 1 },
      });

    expect(await listAllCustomProperties()).toHaveLength(CUSTOM_PROPERTY_PAGE_SIZE);
    expect(requestMock).toHaveBeenCalledTimes(2);
  });

  it("rejects rather than returning a partial catalog when a page fails", async () => {
    requestMock
      .mockResolvedValueOnce({
        items: catalog(CUSTOM_PROPERTY_PAGE_SIZE),
        meta: { page: 1, pageSize: 200, totalItems: 300, totalPages: 2 },
      })
      .mockRejectedValueOnce(new Error("network down"));

    await expect(listAllCustomProperties()).rejects.toThrow("network down");
  });
});
