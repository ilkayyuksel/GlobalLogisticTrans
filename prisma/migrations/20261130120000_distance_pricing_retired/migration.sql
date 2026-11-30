-- Retires distance-based pricing (owner's decision, 30 November 2026).
--
-- Every Base Price now comes from a configured route: an ordinary route for an
-- ordinary Trip, a Combination route for a grouped one. The Pricing Engine no
-- longer reads PRICING.PRICING_STRATEGY or PRICING.DISTANCE_RATE_PER_KM, the
-- pricing catalog no longer offers them, and the Settings API refuses to
-- create or change them again.
--
-- DATA ONLY, and NON-DESTRUCTIVE on purpose. No table or column changes, and
-- no row is deleted: an existing database keeps both rows, with their values,
-- as history. They are only made inactive, so nothing that lists active
-- settings presents them as configuration. A database that never had them is
-- untouched. No pricing snapshot is read, recalculated or changed.

UPDATE "setting"
SET "is_active" = false,
    "updated_at" = now()
WHERE "category" = 'PRICING'
  AND "key" IN ('PRICING_STRATEGY', 'DISTANCE_RATE_PER_KM')
  AND "is_active" = true;
