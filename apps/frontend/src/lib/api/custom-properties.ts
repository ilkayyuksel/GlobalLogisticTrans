import { request } from "./client";
import type { CustomProperty, Paginated } from "./types";

/**
 * The Custom Property endpoints.
 *
 * ── TWO KINDS OF PROPERTY, ONE TABLE ────────────────────────────────────────
 * A property is either FIXED-PRICE — it carries a `defaultPrice` the Pricing
 * Engine reads — or ROUTE-PRICED, meaning it links to a pricing component and
 * the amount comes from the route configuration. The backend enforces that a
 * linked property has no default price, so the UI must never offer one.
 *
 * `pricingComponentId` is the marker of that distinction, and it is the only
 * thing this side reads it for. It is never displayed: an identifier is not
 * information an operator can use, and there is no endpoint that would turn it
 * into a component name.
 * ────────────────────────────────────────────────────────────────────────────
 *
 * `defaultPrice` is a fixed-2 STRING, shown exactly as received. Nothing here
 * calculates a price — this is configuration, and what a property actually
 * contributed to a Trip lives in that Trip's pricing snapshot.
 */

const CUSTOM_PROPERTIES_PATH = "/api/v1/custom-properties";

export interface ListCustomPropertiesParams {
  page?: number;
  pageSize?: number;
  search?: string;
  isActive?: boolean;
}

export function listCustomProperties(
  params: ListCustomPropertiesParams = {},
  signal?: AbortSignal,
): Promise<Paginated<CustomProperty>> {
  return request<Paginated<CustomProperty>>(CUSTOM_PROPERTIES_PATH, {
    query: {
      page: params.page,
      pageSize: params.pageSize,
      search: params.search,
      isActive: params.isActive,
    },
    signal,
  });
}

/** The largest page `GET /custom-properties` accepts (backend MAX_PAGE_SIZE). */
export const CUSTOM_PROPERTY_PAGE_SIZE = 200;

export type CollectCustomPropertiesParams = Pick<
  ListCustomPropertiesParams,
  "search" | "isActive"
>;

/**
 * EVERY property matching `params`, in the backend's order (display order,
 * then id) — never only the first page.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * Each screen used to ask for one page (100 or 200) and ignore `totalItems`.
 * Past that size the remaining properties silently vanished from Settings, the
 * Trip picker, the Ritten filter and the export catalog. Because the backend
 * pages by display order and the screens then sort alphabetically, the lost
 * ones were the NEWEST properties, scattered anywhere in the alphabet — so
 * nothing on screen hinted that the list was cut.
 *
 * The number of requests is fixed by the first page's `totalPages`, so this is
 * bounded. Pages are read sequentially, and a failing page REJECTS: returning
 * the pages read so far would recreate the very bug this ends. A row that
 * shifts across a page boundary because of a concurrent write is kept once.
 * Same pattern as `collectTrips` in `trip-pages.ts`.
 * ────────────────────────────────────────────────────────────────────────────
 */
export async function listAllCustomProperties(
  params: CollectCustomPropertiesParams = {},
  signal?: AbortSignal,
): Promise<CustomProperty[]> {
  const query = { ...params, pageSize: CUSTOM_PROPERTY_PAGE_SIZE };
  const firstPage = await listCustomProperties({ ...query, page: 1 }, signal);
  const byId = new Map<string, CustomProperty>();

  addUnseen(byId, firstPage.items);

  for (let page = 2; page <= firstPage.meta.totalPages; page += 1) {
    const next = await listCustomProperties({ ...query, page }, signal);

    addUnseen(byId, next.items);

    // The set shrank under us (a property was deleted); there is nothing more.
    if (next.items.length === 0) {
      break;
    }
  }

  return [...byId.values()];
}

/** First occurrence wins, so the backend's order is what the caller sees. */
function addUnseen(
  byId: Map<string, CustomProperty>,
  items: readonly CustomProperty[],
): void {
  for (const item of items) {
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
}

/**
 * Exactly what `CreateCustomPropertyDto` accepts, minus the two fields this
 * screen has no way to fill honestly.
 *
 * `pricingComponentId` is absent because there is no endpoint listing pricing
 * components — a picker would have nothing to show, and a typed identifier is
 * not something to ask of an operator. Existing route-priced properties keep
 * their link untouched.
 *
 * `displayOrder` and `color` are absent because this screen offers neither.
 */
export interface CustomPropertyPayload {
  name: string;
  description?: string | null;
  defaultPrice?: number | null;
}

export function createCustomProperty(
  payload: CustomPropertyPayload,
  signal?: AbortSignal,
): Promise<CustomProperty> {
  return request<CustomProperty>(CUSTOM_PROPERTIES_PATH, {
    method: "POST",
    body: payload,
    signal,
  });
}

export function updateCustomProperty(
  customPropertyId: string,
  payload: Partial<CustomPropertyPayload>,
  signal?: AbortSignal,
): Promise<CustomProperty> {
  return request<CustomProperty>(
    `${CUSTOM_PROPERTIES_PATH}/${customPropertyId}`,
    { method: "PATCH", body: payload, signal },
  );
}

/**
 * Activation and deactivation, as sub-resources.
 *
 * A deactivated property stays on the Trips that already carry it, and its
 * priced line stays in their snapshots. Deactivation only stops it being
 * assigned again.
 */
export function activateCustomProperty(
  customPropertyId: string,
  signal?: AbortSignal,
): Promise<CustomProperty> {
  return request<CustomProperty>(
    `${CUSTOM_PROPERTIES_PATH}/${customPropertyId}/activation`,
    { method: "PATCH", signal },
  );
}

export function deactivateCustomProperty(
  customPropertyId: string,
  signal?: AbortSignal,
): Promise<CustomProperty> {
  return request<CustomProperty>(
    `${CUSTOM_PROPERTIES_PATH}/${customPropertyId}/deactivation`,
    { method: "PATCH", signal },
  );
}

/**
 * PERMANENTLY deletes the property. The row leaves the database.
 *
 * Not a stronger deactivation — a different operation. The backend refuses it
 * with a 409 while any Trip still carries the property, while any frozen
 * pricing line names it, or when it is system-managed (TAR, Flat, Toll,
 * Tunnel); the message says which of those applies and how many there are.
 * Nothing is cleaned up as a side effect, so no Trip's price can change
 * because a settings page was tidied.
 *
 * Answers with the property that was deleted, which is what lets the caller
 * drop exactly that row without refetching the list.
 */
export function deleteCustomProperty(
  customPropertyId: string,
  signal?: AbortSignal,
): Promise<CustomProperty> {
  return request<CustomProperty>(
    `${CUSTOM_PROPERTIES_PATH}/${customPropertyId}`,
    { method: "DELETE", signal },
  );
}

/** A property whose amount comes from the route configuration. */
export function isRoutePriced(property: CustomProperty): boolean {
  return property.pricingComponentId !== null;
}
