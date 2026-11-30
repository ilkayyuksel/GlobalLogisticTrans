import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, SettingValueType } from "@prisma/client";

/**
 * The migration `20261130120000_distance_pricing_retired` against a REAL
 * database holding what an existing installation holds: both distance-pricing
 * settings ACTIVE — one even selecting distance pricing — next to the pricing
 * configuration and a configured route.
 *
 * It must make exactly those two settings inactive, keep their values, delete
 * nothing, and leave every other setting and every route configuration as it
 * was. Applied twice, it changes nothing the second time.
 *
 * Opt-in like the other `*.db.spec.ts`: runs only with TEST_DATABASE_URL and
 * WRITES rows (the two retired settings, a FUEL_PERCENTAGE it creates when
 * absent, one tagged route). Point it at a throw-away database with the
 * migrations applied, never at a real one.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const describeWithDatabase = DATABASE_URL ? describe : describe.skip;

const MIGRATION = join(
  process.cwd(),
  "..",
  "..",
  "prisma",
  "migrations",
  "20261130120000_distance_pricing_retired",
  "migration.sql",
);

describeWithDatabase("the distance-pricing-retired migration on a real database", () => {
  const tag = `migration-${Date.now()}`;
  let client: PrismaClient;

  /** Every row the migration may look at, as plain data. */
  async function state() {
    const settings = await client.setting.findMany({
      where: { key: { in: ["PRICING_STRATEGY", "DISTANCE_RATE_PER_KM", "FUEL_PERCENTAGE"] } },
      orderBy: [{ category: "asc" }, { key: "asc" }],
    });
    const routes = await client.routePricing.findMany({ where: { routeName: { startsWith: tag } } });

    return { settings, routes };
  }

  async function storeSetting(category: string, key: string, value: string, valueType: SettingValueType) {
    await client.setting.upsert({
      where: { category_key: { category, key } },
      create: { category, key, value, valueType, description: "legacy", isActive: true },
      update: { value, isActive: true },
    });
  }

  async function applyMigration(): Promise<void> {
    await client.$executeRawUnsafe(readFileSync(MIGRATION, "utf8"));
  }

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL as string, max: 1 }) });

    // What an installation configured before November 2026 holds.
    await storeSetting("PRICING", "PRICING_STRATEGY", "DISTANCE_BASED", SettingValueType.STRING);
    await storeSetting("PRICING", "DISTANCE_RATE_PER_KM", "2.75", SettingValueType.DECIMAL);
    await storeSetting("PRICING", "FUEL_PERCENTAGE", "15", SettingValueType.DECIMAL);
    // A setting of the same NAME in another category is not the retired one.
    await storeSetting("GENERAL", "PRICING_STRATEGY", "kept", SettingValueType.STRING);
    await client.routePricing.create({
      data: { routeName: `${tag} Quay 869 - GENT`, departure: `${tag} Quay 869`, destination: "GENT", basePrice: "260.00", kilometres: "48.00" },
    });
  });

  afterAll(async () => {
    await client.routePricing.deleteMany({ where: { routeName: { startsWith: tag } } });
    await client.setting.deleteMany({ where: { category: "GENERAL", key: "PRICING_STRATEGY" } });
    await client.$disconnect();
  });

  it("makes both retired settings inactive, keeps their values, and touches nothing else", async () => {
    const before = await state();

    await applyMigration();

    const after = await state();
    const setting = (category: string, key: string) =>
      after.settings.find((each) => each.category === category && each.key === key);

    expect(setting("PRICING", "PRICING_STRATEGY")).toMatchObject({ isActive: false, value: "DISTANCE_BASED" });
    expect(setting("PRICING", "DISTANCE_RATE_PER_KM")).toMatchObject({ isActive: false, value: "2.75" });
    expect(setting("PRICING", "FUEL_PERCENTAGE")).toMatchObject({ isActive: true, value: "15" });
    expect(setting("GENERAL", "PRICING_STRATEGY")).toMatchObject({ isActive: true, value: "kept" });
    // Nothing deleted: the same rows, in the same number.
    expect(after.settings.map((each) => each.id).sort()).toEqual(before.settings.map((each) => each.id).sort());
    // The route configuration exactly as it was.
    expect(after.routes).toEqual(before.routes);
  });

  it("changes nothing when applied a second time", async () => {
    const before = await state();

    await applyMigration();

    expect(await state()).toEqual(before);
  });
});
