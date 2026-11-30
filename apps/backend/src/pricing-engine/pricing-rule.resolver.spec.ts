import { NotFoundException } from "@nestjs/common";
import { SettingValueType } from "@prisma/client";

import { AppLoggerService } from "../logger/app-logger.service";
import { SettingResponseDto } from "../settings/dto/setting-response.dto";
import { SettingsService } from "../settings/settings.service";
import {
  InvalidPricingSettingException,
  MissingPricingSettingException,
} from "./exceptions/pricing-engine.exceptions";
import { PricingRuleResolver } from "./pricing-rule.resolver";
import {
  PRICING_SETTINGS_CATEGORY,
  PricingSettingKey,
} from "./pricing-settings";

/**
 * The two settings distance-based pricing used, retired (owner, November
 * 2026). An existing database may still hold them — even selecting distance
 * pricing — and nothing may read them.
 */
const RETIRED_STRATEGY_KEY = "PRICING_STRATEGY";
const RETIRED_DISTANCE_RATE_KEY = "DISTANCE_RATE_PER_KM";

/** The seeded pricing configuration, as SettingsService would return it. */
const SEEDED_VALUES: Record<string, string> = {
  [RETIRED_STRATEGY_KEY]: "DISTANCE_BASED",
  [PricingSettingKey.FUEL_PERCENTAGE]: "15",
  [PricingSettingKey.COMBINATION_SURCHARGE]: "75",
  [PricingSettingKey.OVER_ST_SURCHARGE]: "70.00",
  [PricingSettingKey.AUTOMATIC_CUSTOM_PROPERTY_ID]: "property-tar",
  [PricingSettingKey.WAITING_TIME_FREE_MINUTES]: "60",
  [PricingSettingKey.WAITING_TIME_THRESHOLD_MINUTES]: "0",
  [PricingSettingKey.WAITING_TIME_BLOCK_MINUTES]: "30",
  [PricingSettingKey.WAITING_TIME_BLOCK_PRICE]: "25.00",
  [RETIRED_DISTANCE_RATE_KEY]: "1.85",
  [PricingSettingKey.RULE_VERSION]: "2026.1",
};

function buildSetting(
  key: string,
  overrides: Partial<SettingResponseDto> = {},
): SettingResponseDto {
  return {
    id: `setting-${key}`,
    category: PRICING_SETTINGS_CATEGORY,
    key,
    value: SEEDED_VALUES[key] ?? "",
    valueType: SettingValueType.STRING,
    description: "",
    defaultValue: null,
    isActive: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("PricingRuleResolver", () => {
  let settingsService: { findOne: jest.Mock };
  let logger: { setContext: jest.Mock; log: jest.Mock; warn: jest.Mock };
  let resolver: PricingRuleResolver;

  /** Overrides one seeded setting; everything else resolves normally. */
  function overrideSetting(
    key: string,
    overrides: Partial<SettingResponseDto> | null,
  ): void {
    settingsService.findOne.mockImplementation(
      async (_category: string, requestedKey: string) => {
        if (requestedKey === key) {
          if (overrides === null) {
            throw new NotFoundException();
          }

          return buildSetting(requestedKey, overrides);
        }

        return buildSetting(requestedKey);
      },
    );
  }

  beforeEach(() => {
    settingsService = {
      findOne: jest
        .fn()
        .mockImplementation(async (_category: string, key: string) =>
          buildSetting(key),
        ),
    };
    logger = { setContext: jest.fn(), log: jest.fn(), warn: jest.fn() };

    resolver = new PricingRuleResolver(
      settingsService as unknown as SettingsService,
      logger as unknown as AppLoggerService,
    );
  });

  describe("resolve", () => {
    it("reads every rule from the PRICING settings category", async () => {
      const rules = await resolver.resolve();

      expect(rules).toEqual({
        fuelPercentage: "15",
        combinationSurcharge: "75",
        overStSurcharge: "70.00",
        automaticCustomPropertyId: "property-tar",
        waitingTimeFreeMinutes: 60,
        waitingTimeThresholdMinutes: 0,
        waitingTimeBlockMinutes: 30,
        waitingTimeBlockPrice: "25.00",
        ruleVersion: "2026.1",
      });
    });

    it("asks Settings for each documented key, in the PRICING category", async () => {
      await resolver.resolve();

      const requested = settingsService.findOne.mock.calls.map(
        ([category, key]: [string, string]) => `${category}.${key}`,
      );

      expect(requested).toEqual([
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.FUEL_PERCENTAGE}`,
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.COMBINATION_SURCHARGE}`,
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.OVER_ST_SURCHARGE}`,
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.AUTOMATIC_CUSTOM_PROPERTY_ID}`,
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.WAITING_TIME_FREE_MINUTES}`,
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.WAITING_TIME_THRESHOLD_MINUTES}`,
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.WAITING_TIME_BLOCK_MINUTES}`,
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.WAITING_TIME_BLOCK_PRICE}`,
        `${PRICING_SETTINGS_CATEGORY}.${PricingSettingKey.RULE_VERSION}`,
      ]);
    });

    it("never reads the retired strategy or the distance rate", async () => {
      await resolver.resolve();

      const requested = settingsService.findOne.mock.calls.map(
        ([, key]: [string, string]) => key,
      );

      expect(requested).not.toContain(RETIRED_STRATEGY_KEY);
      expect(requested).not.toContain(RETIRED_DISTANCE_RATE_KEY);
    });

    it("keeps decimals as exact strings rather than floats", async () => {
      overrideSetting(PricingSettingKey.FUEL_PERCENTAGE, { value: "15.50" });

      const rules = await resolver.resolve();

      expect(rules.fuelPercentage).toBe("15.50");
      expect(typeof rules.fuelPercentage).toBe("string");
    });

    it("parses whole minute counts as numbers", async () => {
      const rules = await resolver.resolve();

      expect(typeof rules.waitingTimeFreeMinutes).toBe("number");
      expect(typeof rules.waitingTimeBlockMinutes).toBe("number");
    });

    it("trims a padded setting value", async () => {
      overrideSetting(PricingSettingKey.COMBINATION_SURCHARGE, {
        value: "  75.00  ",
      });

      expect((await resolver.resolve()).combinationSurcharge).toBe("75.00");
    });

    it.each([
      PricingSettingKey.FUEL_PERCENTAGE,
      PricingSettingKey.COMBINATION_SURCHARGE,
      PricingSettingKey.AUTOMATIC_CUSTOM_PROPERTY_ID,
      PricingSettingKey.WAITING_TIME_FREE_MINUTES,
      PricingSettingKey.WAITING_TIME_THRESHOLD_MINUTES,
      PricingSettingKey.WAITING_TIME_BLOCK_MINUTES,
      PricingSettingKey.WAITING_TIME_BLOCK_PRICE,
    ])("fails when %s is missing", async (key) => {
      overrideSetting(key, null);

      await expect(resolver.resolve()).rejects.toBeInstanceOf(
        MissingPricingSettingException,
      );
    });

    it("names the missing key in the failure, but never a value", async () => {
      overrideSetting(PricingSettingKey.FUEL_PERCENTAGE, null);

      await expect(resolver.resolve()).rejects.toMatchObject({
        settingKey: PricingSettingKey.FUEL_PERCENTAGE,
        category: PRICING_SETTINGS_CATEGORY,
      });
    });

    it.each([
      PricingSettingKey.FUEL_PERCENTAGE,
      PricingSettingKey.WAITING_TIME_FREE_MINUTES,
    ])("treats an inactive %s as missing", async (key) => {
      // database_schema.md §7.2: the application ignores inactive Settings.
      overrideSetting(key, { isActive: false });

      await expect(resolver.resolve()).rejects.toBeInstanceOf(
        MissingPricingSettingException,
      );
    });

    it.each(["abc", "", "15.555", "1e3", "15%"])(
      "rejects the unusable decimal %p",
      async (value) => {
        overrideSetting(PricingSettingKey.FUEL_PERCENTAGE, { value });

        await expect(resolver.resolve()).rejects.toBeInstanceOf(
          InvalidPricingSettingException,
        );
      },
    );

    it.each(["-1", "1.5", "abc", ""])(
      "rejects the unusable minute count %p",
      async (value) => {
        overrideSetting(PricingSettingKey.WAITING_TIME_FREE_MINUTES, { value });

        await expect(resolver.resolve()).rejects.toBeInstanceOf(
          InvalidPricingSettingException,
        );
      },
    );

    /**
     * The Engine's defensive layer for pricing amounts. The Settings module
     * rejects a negative value on update; these cover configuration that
     * reached the database by another route.
     */
    describe("negative pricing amounts", () => {
      const AMOUNT_KEYS = [
        PricingSettingKey.FUEL_PERCENTAGE,
        PricingSettingKey.COMBINATION_SURCHARGE,
        PricingSettingKey.OVER_ST_SURCHARGE,
        PricingSettingKey.WAITING_TIME_BLOCK_PRICE,
      ];

      it.each(AMOUNT_KEYS)("refuses a negative %s", async (key) => {
        overrideSetting(key, { value: "-1" });

        await expect(resolver.resolve()).rejects.toBeInstanceOf(
          InvalidPricingSettingException,
        );
      });

      it.each(AMOUNT_KEYS)("refuses a negative decimal %s", async (key) => {
        overrideSetting(key, { value: "-0.01" });

        await expect(resolver.resolve()).rejects.toBeInstanceOf(
          InvalidPricingSettingException,
        );
      });

      it.each(AMOUNT_KEYS)("still accepts a zero %s", async (key) => {
        overrideSetting(key, { value: "0" });

        await expect(resolver.resolve()).resolves.toBeDefined();
      });

      it.each(AMOUNT_KEYS)("still accepts a decimal %s", async (key) => {
        overrideSetting(key, { value: "12.75" });

        await expect(resolver.resolve()).resolves.toBeDefined();
      });

      it("names the amount and what was expected of it", async () => {
        overrideSetting(PricingSettingKey.FUEL_PERCENTAGE, { value: "-15" });

        await expect(resolver.resolve()).rejects.toMatchObject({
          settingKey: PricingSettingKey.FUEL_PERCENTAGE,
          expectation: "a decimal that is zero or greater",
        });
      });

      it("treats a negative zero as zero, exactly as the Settings bound does", async () => {
        overrideSetting(PricingSettingKey.FUEL_PERCENTAGE, { value: "-0" });

        await expect(resolver.resolve()).resolves.toBeDefined();
      });
    });

    it("refuses a block size of zero, which would leave the formula undefined", async () => {
      // pricing_rules.md makes a positive block size a configuration validation
      // rule. This is the Engine's defensive safeguard for a value that reached
      // the database without passing through the Settings module.
      overrideSetting(PricingSettingKey.WAITING_TIME_BLOCK_MINUTES, {
        value: "0",
      });

      await expect(resolver.resolve()).rejects.toBeInstanceOf(
        InvalidPricingSettingException,
      );
    });

    it("names the block size and what was expected of it", async () => {
      overrideSetting(PricingSettingKey.WAITING_TIME_BLOCK_MINUTES, {
        value: "0",
      });

      await expect(resolver.resolve()).rejects.toMatchObject({
        settingKey: PricingSettingKey.WAITING_TIME_BLOCK_MINUTES,
        expectation: "a whole number of minutes, greater than zero",
      });
    });

    it("accepts the smallest usable block size", async () => {
      overrideSetting(PricingSettingKey.WAITING_TIME_BLOCK_MINUTES, {
        value: "1",
      });

      expect((await resolver.resolve()).waitingTimeBlockMinutes).toBe(1);
    });

    it("accepts a zero block price, which prices waiting at nothing", async () => {
      overrideSetting(PricingSettingKey.WAITING_TIME_BLOCK_PRICE, {
        value: "0",
      });

      expect((await resolver.resolve()).waitingTimeBlockPrice).toBe("0");
    });

    it("keeps the block price as an exact string", async () => {
      overrideSetting(PricingSettingKey.WAITING_TIME_BLOCK_PRICE, {
        value: "12.50",
      });

      const rules = await resolver.resolve();

      expect(rules.waitingTimeBlockPrice).toBe("12.50");
      expect(typeof rules.waitingTimeBlockPrice).toBe("string");
    });

    it("accepts a zero free period, which disables the free allowance", async () => {
      overrideSetting(PricingSettingKey.WAITING_TIME_FREE_MINUTES, {
        value: "0",
      });

      expect((await resolver.resolve()).waitingTimeFreeMinutes).toBe(0);
    });

    /*
     * Route-based pricing is the only pricing (owner, November 2026): a retired
     * row left in a database — even one selecting distance pricing, a missing
     * one or one holding nonsense — changes nothing and refuses nothing.
     */
    it.each(["DISTANCE_BASED", "ROUTE_BASED", "nonsense", null])(
      "prices the same whatever the retired strategy row holds: %p",
      async (value) => {
        overrideSetting(RETIRED_STRATEGY_KEY, value === null ? null : { value });

        const rules = await resolver.resolve();

        expect(rules).not.toHaveProperty("strategy");
        expect(rules).not.toHaveProperty("ratePerKm");
      },
    );

    it("rethrows an unexpected Settings failure untouched", async () => {
      const failure = new Error("database unavailable");
      settingsService.findOne.mockRejectedValue(failure);

      await expect(resolver.resolve()).rejects.toBe(failure);
    });

    it("caches nothing, so a changed Setting takes effect immediately", async () => {
      await resolver.resolve();
      await resolver.resolve();

      // Nine keys, read again on the second call — and each read once per call.
      expect(settingsService.findOne).toHaveBeenCalledTimes(18);
    });
  });

  it("never logs a setting value", async () => {
    overrideSetting(PricingSettingKey.FUEL_PERCENTAGE, { value: "abc" });

    await expect(resolver.resolve()).rejects.toBeInstanceOf(
      InvalidPricingSettingException,
    );

    const logged = JSON.stringify([
      ...logger.warn.mock.calls,
      ...logger.log.mock.calls,
    ]);

    expect(logged).not.toContain("abc");
    expect(logged).toContain(PricingSettingKey.FUEL_PERCENTAGE);
  });
});
