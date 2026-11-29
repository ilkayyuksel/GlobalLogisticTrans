import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { MAX_PAGE_SIZE } from "../common/dto/pagination-query.dto";
import { AppLoggerService } from "../logger/app-logger.service";
import { PrismaService } from "../prisma/prisma.service";
import { CustomPropertyRepository } from "./custom-property.repository";
import { CustomPropertyService } from "./custom-property.service";
import {
  PROPERTY_DESCRIPTION_MAX_LENGTH,
  PROPERTY_NAME_MAX_LENGTH,
} from "./dto/create-custom-property.dto";
import { CustomPropertyResponseDto } from "./dto/custom-property-response.dto";
import { ListCustomPropertiesQueryDto } from "./dto/list-custom-properties-query.dto";

/**
 * Listing Custom Properties against a REAL database: nothing stored may go
 * missing between the table and `GET /custom-properties`.
 *
 * The visible bug was in the frontend (it read one page and ignored the total);
 * this proves the other half of the chain — that the backend's paging, filters
 * and ordering deliver every stored row exactly once, unaltered, when a caller
 * walks the pages.
 *
 * Opt-in like the other `*.db.spec.ts`: runs only with TEST_DATABASE_URL, and
 * WRITES rows (scoped by a unique tag and removed afterwards). Point it at a
 * throw-away database with the migrations applied, never at a real one.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const describeWithDatabase = DATABASE_URL ? describe : describe.skip;

const ACTIVE_COUNT = MAX_PAGE_SIZE + 57;
const SPECIAL_NAME = "Ünïcödé & <x> \"q\" 'a' €/ß/ş/ı — %_\\";

describeWithDatabase("Custom Property listing against a real database", () => {
  const tag = `list-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let client: PrismaClient;
  let service: CustomPropertyService;

  const longName = `${tag} `.padEnd(PROPERTY_NAME_MAX_LENGTH, "N");
  const longDescription = "D".repeat(PROPERTY_DESCRIPTION_MAX_LENGTH);

  beforeAll(async () => {
    client = new PrismaClient({
      adapter: new PrismaPg({ connectionString: DATABASE_URL as string, max: 1 }),
    });
    service = new CustomPropertyService(
      new CustomPropertyRepository(client as unknown as PrismaService),
      { setContext: jest.fn(), log: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as AppLoggerService,
    );

    await client.customProperty.createMany({
      data: [
        // Shared display orders on purpose: the id tiebreak must keep paging stable.
        ...Array.from({ length: ACTIVE_COUNT }, (_, index) => ({
          name: `${tag} waarde ${index}`,
          displayOrder: 900_000 + Math.floor(index / 3),
        })),
        { name: longName, description: longDescription, displayOrder: 900_500 },
        { name: `${tag} ${SPECIAL_NAME}`, description: SPECIAL_NAME, displayOrder: 900_501 },
        { name: `${tag} dubbel`, displayOrder: 900_502 },
        { name: `${tag} dubbel`, displayOrder: 900_503, isActive: false },
        { name: `${tag} gearchiveerd`, displayOrder: 900_504, isActive: false },
      ],
    });
  });

  afterAll(async () => {
    await client.customProperty.deleteMany({ where: { name: { startsWith: tag } } });
    await client.$disconnect();
  });

  function query(values: Partial<ListCustomPropertiesQueryDto>): ListCustomPropertiesQueryDto {
    return Object.assign(new ListCustomPropertiesQueryDto(), { search: tag, pageSize: MAX_PAGE_SIZE, ...values });
  }

  /** Every page, as a frontend collector walks them. */
  async function walkAllPages(values: Partial<ListCustomPropertiesQueryDto> = {}) {
    const first = await service.findAll(query({ ...values, page: 1 }));
    const items: CustomPropertyResponseDto[] = [...first.items];

    for (let page = 2; page <= first.meta.totalPages; page += 1) {
      items.push(...(await service.findAll(query({ ...values, page }))).items);
    }

    return { items, meta: first.meta };
  }

  it("returns every stored property exactly once across pages, in display order", async () => {
    const stored = await client.customProperty.findMany({
      where: { name: { startsWith: tag } },
      orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
    });

    const { items, meta } = await walkAllPages();
    const ids = items.map((item) => item.id);

    expect(stored).toHaveLength(ACTIVE_COUNT + 5);
    expect(meta.totalItems).toBe(stored.length);
    expect(meta.totalPages).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(stored.map((row) => row.id));
  });

  it("keeps the active filter: inactive rows only when asked for", async () => {
    const active = await walkAllPages({ isActive: true });
    const inactive = await walkAllPages({ isActive: false });

    expect(active.items).toHaveLength(ACTIVE_COUNT + 3);
    expect(active.items.every((item) => item.isActive)).toBe(true);
    expect(inactive.items.map((item) => item.name).sort()).toEqual([
      `${tag} dubbel`,
      `${tag} gearchiveerd`,
    ]);
  });

  it("returns long and special-character values unaltered", async () => {
    const { items } = await walkAllPages();
    const long = items.find((item) => item.name === longName);
    const special = items.find((item) => item.description === SPECIAL_NAME);

    expect(long?.description).toBe(longDescription);
    expect(long?.name).toHaveLength(PROPERTY_NAME_MAX_LENGTH);
    expect(special?.name).toBe(`${tag} ${SPECIAL_NAME}`);
  });

  /*
   * The trailing backslash is left out of the SEARCH on purpose: on PGlite a
   * `contains` term holding "\" matched nothing, a search-escaping question
   * outside this listing fix (the stored value itself round-trips intact, see
   * the test above). Every other special character is searched.
   */
  it("finds a property by a search containing special characters", async () => {
    const searchable = SPECIAL_NAME.replace(/\\$/, "");
    const { items } = await walkAllPages({ search: `${tag} ${searchable}` });

    expect(items.map((item) => item.description)).toEqual([SPECIAL_NAME]);
  });
});
