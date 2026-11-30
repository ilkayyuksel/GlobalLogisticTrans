# Pricing Rules

## Purpose

This document defines the business rules governing how transport pricing is calculated.

It intentionally does **not** define actual prices, percentages or monetary values.

All configurable values must be stored in the application's Settings.

The Pricing Engine reads the current Settings during every calculation.

This document only defines:

- when pricing is calculated
- which pricing components exist
- the calculation order
- business constraints
- recalculation behaviour

Actual monetary values are documented elsewhere.

---

# Design Principles

The Pricing Engine must be:

- deterministic
- configurable
- reproducible
- auditable
- extensible

Pricing calculations should never contain hardcoded business values.

Every configurable value must come from Settings.

---

# Pricing Lifecycle

Pricing is **not** calculated continuously.

Pricing is only calculated when one of the following events occurs.

## Event 1

Trip is marked as **Finished**.

↓

Pricing Engine executes.

↓

Pricing is stored.

---

## Event 2

Administrator selects:

**Actions → Reprocess Pricing**

↓

Pricing Engine executes again.

↓

Existing pricing is replaced by a newly calculated result.

---

No other action should trigger pricing calculations.

---

# Immutable Pricing

Once pricing has been calculated, the result remains unchanged.

Changing application settings must **never** modify existing pricing automatically.

Historical pricing must remain reproducible.

Example

Trip finished today.

Fuel percentage = 15%.

Tomorrow the Administrator changes Fuel percentage to 18%.

The finished Trip keeps using 15%.

Only a manual **Reprocess Pricing** recalculates using the latest Settings.

---

# Pricing Method: route-based only (owner, November 2026)

Trano prices on configured routes, and only on configured routes:

- an ordinary Trip on its ordinary route configuration;
- a grouped Trip on its leg of a Combination route configuration.

Distance-based pricing is retired. There is no strategy to choose: nothing
reads `PRICING.PRICING_STRATEGY` or `PRICING.DISTANCE_RATE_PER_KM` any more,
the pricing catalog no longer offers them, the Settings API refuses to create
or change them (409), and the migration `20261130120000_distance_pricing_retired`
made existing rows inactive — kept as history, never deleted.

A Trip whose route matches no configuration is priced with route components of
zero and a warning, as before (`route_pricing_id` NULL). It is never priced on
its kilometres or any other estimate. `trip.distance_km` is still recorded, for
information only.

Historical snapshots are not recalculated by this change; only new
calculations and explicit recalculations follow it.

---

# Route-Based Pricing

The base transport price is determined by a configured transport route.

Example

Terminal A

↓

Destination B

↓

Configured Base Price

The actual prices are stored in the database.

They are not hardcoded.

---

# Pricing Order

Pricing components must always be calculated in the following order.

1. Base Route Price

2. Combination Surcharge

3. Fuel Surcharge

4. Waiting Time

5. Toll Costs

6. Tunnel Costs

7. Custom Properties

8. Manual Adjustments

9. Final Total

Changing this order may produce different pricing results.

The Pricing Engine must always follow this sequence.

---

# Base Price

Every Trip begins with exactly one Base Price.

The Base Price is the price of the route configuration matched for the Trip.

The Base Price forms the foundation of the pricing calculation.

---

# Combination Surcharge

The Combination Surcharge — the Backload — is charged to every Trip that belongs
to a TripGroup: its own surcharge, on its own pricing snapshot. An imported
Combination and a group an operator made by hand are treated alike, and so is a
Trip left alone in its group after its partner was unlinked. A Trip in no group
is charged none.

The surcharge is configurable. The amount is determined through Settings
(`COMBINATION_SURCHARGE`).

A group of two therefore carries two surcharges, one per Trip. Nothing depends on
the partner Trip — its status, its planning date, or whether it is in the same
export.

Group membership is a pricing input. Grouping and unlinking reprice every CLOSED
Trip whose group changed at once, replacing its snapshot: a Trip that joins a
group has exactly one surcharge line afterwards, however often it is repriced,
and a Trip that leaves has none. An OPEN Trip is priced when it closes, from the
group it is in by then. The Ritten list and the BASIS export only show the stored
line; neither decides it. In BASIS the amount comes first in COMBI EN KOST
(`50.00`, or `50.00 + 55.00` with other costs) and INFO says `COMBI` — both
read from that line, so a Trip without it shows neither.

This replaces an earlier rule under which only a genuine Combination — one
document, two legs — carried the surcharge. The genuine rule still decides where
TAR belongs; see below.

---

# Fuel Surcharge

Fuel is calculated as a percentage.

The percentage is configurable.

Fuel is calculated **only on the Base Price**.

Fuel must never be calculated on:

- Waiting Time
- Toll
- Tunnel
- Manual Adjustments
- Custom Property additions

## The percentage each Trip keeps (November 2026)

Every calculation stores the percentage it used on the Trip's fuel line
(`trip_pricing_item.unit_price` of the FUEL_SURCHARGE line — no separate
column). The Rittenlijst shows it beside Brandstof, e.g. `26.00 (13%)`. It is
the stored rate, never the current setting: moving FUEL_PERCENTAGE from 13% to
15% leaves every existing Trip at 13% until its fuel or its whole price is
calculated again. A snapshot written before the rate was recorded has none,
and none is shown — it is never derived or guessed.

"Brandstof herberekenen" recalculates only the fuel of the selected Trips at
the current percentage (see `pricing_engine.md`, Manual recalculation). It uses
the same formula and rounding as a full calculation (`toFuelSurchargeLine`):
on the stored Tarief, Over ST and its surcharge included; a Tarief of 0,00
gives Brandstof 0,00. A corrected Tarief keeps its override and the fuel
follows it at the stored percentage, as always.

---

# Waiting Time

Waiting Time is entered manually by the Administrator.

The Pricing Engine never calculates waiting time automatically.

Waiting time is charged only once it reaches a configured **threshold**. Below
that threshold nothing is charged at all.

From the threshold upwards, a configured **free allowance** is deducted and only
what remains is billable.

Billable waiting time is charged in configurable time blocks.

## Which minutes are waiting time

The waiting time the rules below apply to is the COUNTED time of the window the
operator entered: only the part inside 06:00 → 20:00 on each day the window
touches. A window may end the next day ("Volgende dag").

| Window | Counted |
|---|---:|
| 10:00 → 12:00, same day | 120 min |
| 05:00 → 07:00, same day | 60 min |
| 10:00 → 08:00, next day | 720 min |
| 10:00 → 12:00, next day | 960 min |
| 22:00 → 02:00, next day | 0 min |

The 06:00 → 20:00 window is fixed and is not a Setting. It decides how long the
truck waited, never what that costs: the counted minutes are stored as
`waiting_time_minutes` when the Trip is written, and the Pricing Engine prices
that value with the threshold, allowance and blocks below, exactly as before.
See `database_model.md`, "Waiting Time".

## Settings

Four Settings govern the calculation. All four live in the PRICING category.

| Key | Value type | Unit | Meaning |
|---|---|---|---|
| `WAITING_TIME_THRESHOLD_MINUTES` | INTEGER | minutes | The wait at which charging begins. A shorter wait is never charged. |
| `WAITING_TIME_FREE_MINUTES` | INTEGER | minutes | The allowance deducted from the total wait once the threshold is reached. |
| `WAITING_TIME_BLOCK_MINUTES` | INTEGER | minutes | The size of one billable block. |
| `WAITING_TIME_BLOCK_PRICE` | DECIMAL | EUR per block | The price charged for one billable block. |

`WAITING_TIME_THRESHOLD_MINUTES` is zero or greater. A value of zero means there
is no threshold, and charging begins as soon as the free allowance is exceeded.

## The configured rule

The business currently configures:

| Setting | Value |
|---|---|
| `WAITING_TIME_THRESHOLD_MINUTES` | `150` (2h30) |
| `WAITING_TIME_FREE_MINUTES` | `120` (2h00) |
| `WAITING_TIME_BLOCK_MINUTES` | `15` |
| `WAITING_TIME_BLOCK_PRICE` | `13.75` |

which is EUR 55.00 per chargeable hour, stated as a quarter-hour block price.

In words:

**Below 150 minutes there is no Waiting Time line at all.** A wait of 2h15 is
entirely free even though it already exceeds the two-hour allowance.

**From 150 minutes upwards**, the chargeable minutes are the total wait less the
120-minute allowance, and those minutes are then charged by the block rule
below.

| Waiting | Chargeable minutes | Amount |
|---:|---:|---:|
| 0:00 – 2:29 | — | no line |
| 2:30 | 30 | 27.50 |
| 2:45 | 45 | 41.25 |
| 3:00 | 60 | 55.00 |
| 3:15 | 75 | 68.75 |
| 3:30 | 90 | 82.50 |

## The threshold and the allowance are two different rules

The threshold decides **whether** waiting is charged. The allowance decides
**how much** of it is chargeable once it is. Both apply, in that order, and
neither can express the other:

- without the threshold, 2h15 would cost one block;
- without the allowance, 2h30 would be charged for its full two and a half
  hours rather than for the thirty minutes past the allowance.

`WAITING_TIME_FREE_MINUTES` is zero or greater. A value of zero means no free
allowance: waiting is billable from the first minute.

`WAITING_TIME_BLOCK_PRICE` is zero or greater, because negative pricing is not
supported. A value of zero means waiting time is recorded and reported but never
charged.

`WAITING_TIME_BLOCK_MINUTES` must be **greater than zero**. This is a
configuration validation rule rather than a business rule: the value is the
divisor that converts billable minutes into blocks, so zero leaves the
calculation undefined. The application rejects it when the Setting is updated,
and the Pricing Engine refuses to calculate if such a value somehow reaches it.

## How the free period interacts with the blocks

The free allowance is applied **first**, and only what remains is divided into
blocks. The two Settings are applied in that order and never the reverse.

The free allowance is a deduction. Waiting time that exceeds it is charged only
for the excess; the allowance itself is never billed, however long the total
wait becomes.

The threshold is separate and is applied first: a wait short of it produces
nothing billable even when it exceeds the allowance.

Waiting time equal to or below the free allowance produces nothing billable.

## How a partial block is charged

Every block that is **started** is charged in full.

Billable minutes that do not fill a whole block still cost one whole block. One
minute beyond the free allowance therefore costs the same as a full block.

## When a Waiting Time line is produced

A Waiting Time pricing line is produced only when at least one billable block
exists.

A Trip with no recorded waiting time, with waiting time below the threshold, or
with waiting time within the free allowance, carries no Waiting Time line at
all — the component did not apply.

A Trip with at least one billable block always carries a line, including when
`WAITING_TIME_BLOCK_PRICE` is zero. That line records an amount of zero: the
waiting time was charged, at nothing.

The line also records €0 when the Trip's Cost Confirmations add up to more:
EK is the higher of the two (November 2026, see `businessrules.md`), and the
lower source is stored at €0 so the total counts EK once. Its quantity and unit
price still state the charge.

## Recorded values

The pricing line records the number of blocks as its quantity and the configured
block price as its unit price, so the charge can be read back without
recalculating it.

Waiting time that is not recorded on a Trip counts as zero minutes.

The formula is defined in `pricing_formula.md` and worked through in
`pricing_examples.md`.

---

# Which Configured Route a Trip Prices Against

A road may be configured **twice**:

- as an **ordinary route**, and
- as a **leg of a Combination route**, priced for itself because a Combination's
  outbound and return are their own transports and legitimately cost different
  amounts.

Both are legitimate and neither is a duplicate of the other. A Combination route
configuration is always exactly two legs, each with its own Tarief, distance and
tunnel, held together by a `combination_route_group` row — see
`database_schema.md` §8.1 and §8.1.1.

> This is route **configuration**. It is not a `trip_group`: that decides which
> Trips carry the €50 Backload, and nothing in it is read here.

## How a road is matched

One matcher — `route-pricing/route-matcher.ts` — for every trigger: closing,
closing again, every repricing edit, (un)grouping, a planning-date change and an
explicit reprocess all price through the Engine, and the Engine asks the matcher.
There is no per-trigger route selection.

**The road** is the Trip's real driving direction (`toTripRoute`): a DELIVERY
drives terminal → city, a COLLECTION city → terminal, a Trip without a direction
terminal → city. A route is configured the way it is driven, so a collection's
route is configured city → terminal. **The direction is never reversed** to find
a match: the reverse road is a different transport.

The layers, in order — the first that answers wins:

| Layer | Recorded as | What it accepts |
|---|---|---|
| Exact | `EXACT` | both ends equal, the terminal compared canonically (the PSA-before-Quay rule — the only configured equivalent) |
| Safe normalisation | `NORMALIZED` | equal after: canonical terminal, accents removed, lower case, `- _ . , ' / ( ) [ ]` read as a space, whitespace collapsed |
| Optional qualifier | `NORMALIZED` | only when the whole city name matched nothing: the same name with a qualifier in brackets on ONE side only (`Melsele` = `Melsele (Beveren)`); two different qualifiers never match; several compatible roads are `AMBIGUOUS` |
| One trusted typo | `FUZZY` | the terminal end equal (through its aliases); at the city end a typo by **both** calibrated scores ≥ **0.85** — similarity `1 − edits ÷ longer length` and ordered similarity `2 × LCS ÷ both lengths` — the same first letter, no digits; and no other road on the same terminal within **0.10** similarity of it (else `AMBIGUOUS`) |
| Nothing reliable | `NOT_FOUND` | the route components are priced at zero |
| More than one | `AMBIGUOUS` | never chosen between; the route components are priced at zero |

Why those thresholds (`route-pricing/name-similarity.ts`): across the 90
different real place names in the customer's price list, the planning sheets,
the Ritten export, the captures and the documents, the two closest DIFFERENT
places score 0.750 (`evergem`/`wevelgem`, `genk`/`gent`), the next 0.714; known
one-letter typos score 0.857 (`lokren`) to 0.938 (`sint gilis waas`). 0.85
keeps 0.10 between the closest real pair and a trusted typo: one edit is
trusted from seven letters, two only from fourteen. The calibration test
re-checks every pair of real names.

**Confirmed city equivalents** (`common/city-aliases.ts`, owner-confirmed
October 2026), at the CITY end only: `Antwerp` = `Antwerpen` (whole value);
`St` = `Saint` (a word inside a city name — `St Martin au Laert`); a qualifier
in brackets optional as above.

**Confirmed terminal aliases** (`common/terminal-aliases.ts`, owner-confirmed
October 2026): `Quay`, `PSA Quay`, `PSA Quay 869`, `Kaai` and `K869` name **`Quay 869`**.
Compared as WHOLE values after safe normalisation (case, spaces, harmless
punctuation), and only at the TERMINAL end of the Trip's road — the departure
of a delivery, the destination of a collection — never at the city end, never
as a word inside a longer value (`Kaaistraat`, `Quay 869 Noord`), never for
another quay (`Quay 170`, `Quay 1742`). A match through an alias is recorded as
`NORMALIZED` (`PSA Quay 869` was already `EXACT` through the canonical-terminal
rule). Two configurations that are one road through an alias are AMBIGUOUS —
neither is chosen. A new alias is added to that one list, only once confirmed.

**The place in brackets is a name of the end** (owner, 15 October 2026 —
reversing the rule of 11 October). At the city end a Trip's `Rumbeke` matches a
configured `ROESELARE (RUMBEKE)`, and a Trip's `Roeselare (Rumbeke)` a configured
`Rumbeke` — exactly after safe normalisation, never by a typo, and only when
neither the whole name nor the optional qualifier matched. The bracket is never
dropped: `Roeselare (Rumbeke)` and `Roeselare (Oekene)` stay two places, and the
same place bracketed in two towns is AMBIGUOUS. Recorded as `NORMALIZED`.

**No other aliases are invented.** `Sint` and `St`, `MPET 1742` and
`Quay 1742` are different spellings to the matcher (a scored typo aside —
`St Niklaas` is one letter from `Sint Niklaas` and so may be `FUZZY`); making
them equal is a business decision, to be confirmed, never guessed.

**No match is not a zero price.** Every snapshot records which configuration
priced it and how — `trip_pricing.route_pricing_id` and `trip_pricing.route_match`
— so a Tarief of zero from `NOT_FOUND` is never mistaken for a route configured
at zero (`EXACT`, with its id). Nothing reliable is logged as a **warning** with
the Trip, the road, the layers tried and the three nearest configurations with
their edit scores; a trusted typo is logged as such. Amounts are never logged.

**Which route a stored price came from is visible.** Every snapshot also keeps
the road(s) it matched as they were configured then (`trip_pricing_route_leg`)
and, for a Combination, the selected pair (`trip_pricing.combination_route_group_id`).
The API returns this as `routeMatch` — on the snapshot read
(`GET /trip-pricing/snapshots`, the Trip detail panel) and on the effective
pricing of every Trip (`GET /trips`, the Ritten Tarief cell) — read from the
stored calculation, never matched again for display. A changed or removed
configuration therefore does not change what a stored price says about itself;
an older snapshot reports `method: null` ("not recorded") rather than a guess;
an OPEN Trip has no current price and therefore no current route. For a
Combination, `routeMatch.overSt` reports the Over ST and the surcharge the
calculation applied, read from its own lines.

**Configuration never reprices.** Changing, adding or removing a route or a
Combination changes no stored price; it is read by the next calculation of a
Trip (an edit while CLOSED, closing again, or an explicit reprocess).

## Two kinds of group

- **Operational group** — `trip_group`, referenced by `trip.trip_group_id`. Made
  by the importer from one transport-order document, or by an operator by hand
  (`POST /trip-groups`, `PATCH /trips/:id/group`). Membership decides the €50
  Backload of every member.
- **Combination configuration** — `combination_route_group` with its two legs
  (`route_pricing.combination_group_id`, `combination_leg_position` 1 or 2) and
  its Over ST. Route-price configuration only; it has no relation to any Trip or
  `trip_group`.

The two meet only through the pair match below, and the snapshot records the
outcome. Nothing links them in the database.

## The rule that decides (October 2026)

A Trip in an operational group may be priced as a leg of a Combination. Only
**OPEN and CLOSED** Trips are pricing partners: CANCELLED and DELETED members
are filtered out of the group FIRST, before any rule below reads it — so no
rule or fallback can pick one, and a group counts its ACTIVE members (three
with one cancelled is a group of two). An OPEN partner has no price of its own,
but the CLOSED leg is priced on the pair. Its **pricing partner**
(`pricingPartnerOf`, `combination-leg.ts`) is:

| The group | Pricing partner |
|---|---|
| a genuine pair from one document (`combinationLegOf`: one DELIVERY and one COLLECTION), in a group of any size | the other leg of that document |
| otherwise, a group of **exactly two** Trips — imported or made by hand, any documents, any directions | the other member |
| anything else — three or more Trips with no genuine pair among them, or a Trip alone in its group | none |

With a partner, both roads — each in its own driving direction — are matched
against every configured leg (`matchCombinationPair`). When exactly **one**
Combination holds both, each Trip prices on its own leg of it; the leg
POSITION (1 or 2) is the configuration's, and decides Over ST. A single road
never picks a Combination.

**A grouped Trip never uses an ordinary route configuration** (owner's rule,
October 2026 — it replaces the earlier fallback to the ordinary route). With no
partner, a leg not recognised, a pair not configured or several candidates, the
Trip prices **no route**: Tarief, Toll and Tunnel are € 0, no Over ST and no
€ 70 surcharge apply, a warning is logged, and the snapshot stores
`route_pricing_id = NULL` with the `combination_match` reason — so a route
configured at € 0 (`MATCHED`, an id) stays distinguishable from no match. The
Backload, Custom Values, fuel, EK, waiting time and CC are untouched by this:
the Backload follows membership. Closing is never blocked by it. Ungrouping
prices the Trip on its ordinary route again at its next pricing.

The outcome is stored on every grouped Trip's snapshot as
`trip_pricing.combination_match`:

| Outcome | Meaning |
|---|---|
| `MATCHED` | the pair is one configured Combination (`combination_route_group_id`, both legs in `trip_pricing_route_leg`) |
| `NO_PAIR` | no pricing partner (larger group, Trip left alone, partner without a road) |
| `LEG_NOT_IDENTIFIED` | a road of the pair is no configured leg |
| `PAIR_NOT_CONFIGURED` | both roads are legs, but of different Combinations |
| `AMBIGUOUS` | more than one Combination holds the pair — none is chosen |

`NULL` for a Trip in no group, and on snapshots written before it was recorded.

The **TAR** allocation does not read this outcome. It uses the same pricing
partner: in a DELIVERY/COLLECTION pair only the COLLECTION may owe the automatic
TAR — see "The automatic Custom Property (TAR)".

### What reprices when the pair changes

| Change | Repriced (CLOSED only) |
|---|---|
| grouping (`createGroup`) | every Trip that joins |
| ungrouping (`removeFromGroup`) | the Trip taken out, and every member whose TAR leg **or pricing partner** changed — e.g. the member left alone in a group of two, or the two left behind when a third leaves |
| a leg's terminal, destination or direction | the Trip, its same-document group members and its pricing partner |
| either leg's `planningDate` | both legs of the pair (Over ST follows the later day) |
| reopen → close again | the Trip, on the group, roads and dates it has then |
| a member cancelled or deleted, or reopened / restored (`changeStatus`, `softDelete`, `restore`, a CANCEL document, a NEW/UPDATE document reopening it) | every CLOSED member whose pricing partner changed (`repriceAfterPartnerStatusChange`) — nothing when the change keeps the Trip on the same side (OPEN ↔ CLOSED) |

A Combination configuration changed or removed reprices nothing by itself; the
next pricing of a leg reads the configuration as it is then.

## One match, read three times

The configured route is matched **once** per calculation, and the Tarief, the
road's length and the road's tunnel all come from that one row. Three independent
lookups could each match a different row now that a road can be configured twice,
and the Trip would be priced with a mixture of the two.

Concretely, from the matched row:

| Amount | Source |
|---|---|
| Tarief | `route_pricing.base_price` of the matched row |
| Toll | the TOLL `route_cost` of the matched row's owner — the LEG for a Combination leg, the matched row's own (configured) road otherwise |
| Tunnel | the TUNNEL `route_cost` of the matched row's owner — the LEG for a Combination leg, the matched row's own (configured) road otherwise |

The ordinary route's costs are read by the **configured** spelling of the matched
row, not the Trip's: a Trip matched despite a difference in letter case or a
trusted typo finds the Toll and Tunnel of the route that priced its Tarief. With
no match there are no route costs at all — the Toll and Tunnel follow the Tarief
to zero rather than come from a lookup the Tarief was refused.

A Combination leg **owns** its route costs (`route_cost.route_pricing_id`), which
is what stops the two configurations of one road sharing a toll or tunnel
amount: editing the Combination's can no longer change what every ordinary Trip
on that road pays.

## A route price still awaiting its check

The Ritten list warns ("Prijscontrole nodig voor deze routeprijs") beside a
price that came from a configuration nobody has checked yet on the Routeprijzen
page. The answer is that page's own `reviewed` mark — of the ordinary route, or
of the Combination as a whole (`combination_route_group.reviewed`, never a
leg's) — for the configuration the snapshot RECORDED (`route_pricing_id`,
`combination_route_group_id`), read live on every read of the price
(`trip-pricing/route-review.repository.ts`). It is bookkeeping only: nothing is
recalculated, ticking or unticking the mark changes the warning on the next
read, and a Trip priced on no route (NOT_FOUND, AMBIGUOUS) or on a configuration
since removed carries no such warning — the route marker already says what is
wrong there.

---

# Toll and Tunnel Costs

Toll and Tunnel are both **route-dependent**, and the route decides both whether
they apply and how much they cost. Both are configured the same way: an
**amount** per route, stored as a RouteCost.

## Toll and Tunnel: an amount for the road

Trip

↓

Route (Terminal → Destination City)

↓

RouteCost — the configured amount for the TOLL, and for the TUNNEL, component

↓

TripPricingItem

The amount is charged as configured: no rate, no quantity, no rounding. A route
with no TOLL (or TUNNEL) cost produces no line, as against a line of zero; a
route configured **as** zero is a decision and produces a line of zero.

Each leg of a Combination carries its **own** toll and tunnel, stored as
RouteCosts owned by that leg rather than by the road. A leg's costs are read only
through the leg, and the road's only through the road, so the ordinary route and
the Combination leg on the same road have independent amounts.

## History: the toll was briefly kilometres × a rate

For a period the toll was derived as `route_pricing.kilometres` ×
`PRICING.TOLL_RATE_PER_KM`. The business returned to a toll amount per route:

- the Engine reads the TOLL route costs again — the ones stored before that
  period were never deleted and are used again as they are;
- `route_pricing.kilometres` is kept in the database, unused, so no entered
  distance is lost; it is not converted into any amount;
- `PRICING.TOLL_RATE_PER_KM` is switched off (not deleted) and no longer read or
  offered;
- a Trip priced in that period keeps its stored toll line, which records the
  distance (`quantity`) and the rate (`unit_price`) it was charged with. No
  snapshot is changed.

## Over ST: the leg on the later day

A Combination carries **Over ST** — its own Tarief, Toll and Tunnel — beside its
two legs, stored on `combination_route_group`. Owner's rule, 19 October 2026
(it replaces "Leg 2 by configured position, only when Over ST is configured"):

- it is charged on the **second leg in time**: the leg whose `planningDate` is
  **later** than its partner's. The configured leg POSITION plays no part — a
  pair configured with its return road as Leg 1 still charges the leg driven on
  the later day. The earlier leg never carries any of it;
- on the **same day**, neither leg owes it (`SAME_DAY`). A leg or partner with
  no `planningDate` owes none either (`DATE_MISSING`): which leg is later is
  never guessed. The original planning date, a document date or a creation
  date play no part;
- the **Over ST surcharge** — the Setting `PRICING.OVER_ST_SURCHARGE`, 70.00 by
  default — is added **once** to the later leg's Tarief, **always**, whether or
  not the Combination has Over ST amounts configured;
- **component by component**, the configured amounts: Tarief + Over ST Tarief,
  Toll + Over ST Toll, Tunnel + Over ST Tunnel. An unstated or zero component
  adds nothing.

| Leg 1 date | Leg 2 date | Leg 1 (100 / 20 / 10) | Leg 2 (80 / 15 / 5) — Over ST 50 / 10 / 3 |
|---|---|---|---|
| 2026-10-06 | 2026-10-06 | 100 / 20 / 10 | 80 / 15 / 5 |
| 2026-10-06 | 2026-10-07 | 100 / 20 / 10 | 200 (80 + 50 + 70) / 25 / 8 |
| 2026-10-08 | 2026-10-07 | 220 (100 + 50 + 70) / 30 / 13 | 80 / 15 / 5 |
| 2026-10-06 | 2026-10-07, no Over ST configured | 100 / 20 / 10 | 150 (80 + 70) / 15 / 5 |

The additions are written as lines of their own — BASE_PRICE, TOLL and TUNNEL
described "Over ST", and a BASE_PRICE line "Over ST toeslag" for the surcharge —
so the Tarief, Tol and Tunnel columns, the exports and the invoice check read
the later leg's effective amounts from the snapshot, and nothing recalculates them.
**Fuel** is charged on the effective Tarief (Over ST and the surcharge
included), as decided by the business. The €50 Backload, the waiting time, the
Cost Confirmations and the EK rule are unaffected.

Every calculation produces these lines **from scratch** — never on top of a
stored snapshot — so recalculating twice adds nothing twice, and a calculation
after the dates are equal again carries none of it.

### Which Combination

A road may be a leg of many Combinations, so a Combination Trip is matched by
the **pair** of roads its two Trips drive (the same identity, `isSameCombination`,
that keeps a pair from being configured twice, matched with the layers above).
Tarief, Toll, Tunnel and Over ST all come from that one configuration. When the
pair is not identified, the leg prices no route at all — never the ordinary
route of its road — and owes no Over ST.

Over ST reaches a Trip only when it is priced (closed or repriced); stored
snapshots do not change until then. A CLOSED Trip priced before the rule of
19 October 2026 keeps its old answer until it is repriced.

**Why a later leg has no €70** — `over-st-diagnose.sql` (read-only) lists every
CLOSED grouped Trip on a later day than its partner whose Tarief lacks the €70,
with the cause: a missing date, never priced, no Combination recognised, or
an old snapshot that needs "Prijs herberekenen".

**A manual correction never removes it** (owner, 19 October 2026). An operator's
Tarief, Toll or Tunnel override replaces only the ROUTE part of that component;
the Engine's "Over ST" and "Over ST toeslag" lines of it stay on top
(`resolveEffectivePricing`). The editor offers that route part
(`correctableAmount`), so the total is never retyped and Over ST never counted
twice. Example: route 80 + Over ST 50 + €70 = 200; corrected to 100 → 220.

### A date change reprices both legs automatically

Because Over ST reads both legs' `planningDate`, moving **either** leg to
another day can switch it on or off, or move it from one leg to the other. So a
`planningDate` change reprices both CLOSED legs by itself, without "Prijs
opnieuw berekenen":

| Change | Repriced |
|---|---|
| either leg's date | both legs (Over ST may appear, disappear or change leg) |
| a date in a pair priced on an operator's Combination choice | both legs |
| An ordinary Trip's date | nothing — its pricing does not read the date |

- **Who decides which Trips:** the pricing domain —
  `PricingRecalculationService.tripsAffectedByPlanningDate`, answered by the
  resolver's own pair lookup (`legsPricedByPlanningDate`), so the Trips named
  are exactly the ones whose price would move. Same pattern as
  `tripsAffectedByRegrouping`.
- **When:** after the write has committed, only on a real change of the stored
  date (re-saving the same Datum asks nothing), through the same `recalculate`
  as every other repricing — so it never throws, and a Trip that cannot be
  priced answers with a reason code.
- **Which status:** CLOSED Trips only. An OPEN Trip has no snapshot; it is
  priced when it closes, with the dates it has then.
- **Write paths:** the Trip edit (`TripService.update`), and a revised or
  repeated NEW document (`TripRevisionService`) — a document rewrites only OPEN
  Trips, but may date one whose partner is CLOSED. Shared helper:
  `trips/planning-date-change.ts`.
- `originalPlanningDate` triggers nothing: Over ST does not read it.

### A road change reprices the pair

A leg's road — terminal, destination city or direction — decides which
configured PAIR both legs are priced on. So a real change of it (an edit of a
CLOSED Trip, or a document revising an OPEN leg whose partner is CLOSED)
reprices the Trip, every CLOSED member of its group from the same document and
its pricing partner (`PricingRecalculationService.tripsAffectedByRoadChange` →
`PricingComponentResolver.tripsPricedByRoadOf`), deliberately whether or not
the pair is genuine right now: a direction change can make it malformed, and
the partner's price moves either way. A date and a road changed by one write
reprice each Trip once (`trips/planning-date-change.ts`,
`repriceAfterCombinationInputChange`).
- Not in `changesPricingInput`: that list names a Trip's OWN inputs, while a
  date change may reprice the partner and must leave an ordinary Trip alone.

## Applicability

A route-dependent cost applies to every Trip whose route has that cost
configured. A toll is a property of the road, not of the load: if the
route is tolled, the Trip driving it pays.

Nothing is assigned, ticked or selected per Trip. This changed: applicability
used to come from a Custom Property linked to the component, so a real charge
depended on somebody remembering to tick a box, and a Trip on a tolled route was
silently priced without its toll whenever the box was missed.

A route with NO cost configured for a component produces no line at all —
different from a route configured AS zero, which is somebody's decision and does
produce a line of zero.

An operator who disagrees with the amount corrects the Tol or Tunnel column on
the Ritten row; those overrides are unchanged.

The Custom Properties that link to the TOLL and TUNNEL components still exist,
because `route_cost` may only be stored for a component some property links to.
They are no longer applicability switches, and they are no longer offered for
manual assignment — see "Automatic and manual properties" below.

## Amount

The amount comes from the RouteCost configured for the Trip's route and that
Pricing Component.

The route is the Trip's Terminal and Destination City. Its Base Price, Toll
and Tunnel all come from the one route configuration matched for the Trip.

# Automatic and manual properties

Two different things share the `custom_property` table, and the system tells
them apart from the model rather than from a list of names.

A property is **system-managed** when any of these holds:

| Reason | Which | Who decides |
|---|---|---|
| It references a Pricing Component | Toll, Tunnel | the route configuration |
| It is the configured automatic property | TAR | the Pricing Engine |
| It is the container-type property | Flat | the Trip's container type |

System-managed properties are not offered in "Custom waarden beheren", and the
API refuses an attempt to assign one by hand. Existing assignments are
untouched: the rule governs what may be assigned NEXT, and a historical
breakdown keeps every amount it was priced with.

Everything else is **manual** — a genuine per-Trip decision such as
Aan/Afkoppelen, Over/EX or Ashcco. Carrying a price does not make a property
automatic; all of these have one.

Tarief, Brandstof, Backload and the Cost Confirmation appear nowhere in that
table because they are not Custom Properties at all. Each is a Pricing Component
with its own calculator, so there is nothing for an operator to select.

Waiting time is the one that looks like both and is neither: it is a Trip FIELD
the operator types in, and the Engine prices it from the configured free period,
threshold, block size and block price. **Manual input, automatic amount.** It is
edited on the Ritten row and is not part of the property picker.

The amount is never taken from the Custom Property, which carries none.

## Missing Configuration

If a route-dependent cost is assigned to a Trip and no active RouteCost exists
for that route and component, the calculation **fails**.

The cost is never skipped and never priced as zero.

The Administrator stated the cost applies; pricing the Trip without it would
understate the total with no visible cause. A missing amount is missing
configuration, not a price of zero.

The same applies when the Trip has no resolvable route.

## Classification

Each route-dependent cost is classified by its own Pricing Component and appears
at that component's position in the pricing sequence — Toll at 5 and Tunnel at
6, never at the Custom Property position.

Route-dependent costs are added directly to the total. Fuel is never calculated
on them.

The formula is defined in `pricing_formula.md` and worked through in
`pricing_examples.md`.

---

# Custom Properties

Trips may contain zero or more Custom Properties.

Each Custom Property may define an additional pricing component.

Examples include:

- TAR
- Flat
- Over Sint-Niklaas

The Pricing Engine should never hardcode these properties.

Instead:

Trip

↓

TripCustomProperty

↓

CustomProperty

↓

Configured Pricing

The engine simply processes every assigned Custom Property.

---

## The automatic Custom Property (TAR)

One Custom Property is applied by the Pricing Engine **without anyone assigning
it**. In this business that property is TAR.

Which property it is, is configuration, not code: the PRICING Setting
`AUTOMATIC_CUSTOM_PROPERTY_ID` holds the property's id. The engine never
recognises it by name, and the amount charged is the property's own
`default_price` — changing that price changes what new calculations charge, with
no code change.

### Which Trips pay it

The automatic charge needs a stated `tar_nummer` on the Trip itself
(`hasTarNummer`; whitespace is absence) — the number is what the charge refers
to. Then:

| Trip | Automatic TAR |
|---|---|
| An ordinary Trip | charged |
| The **first** Trip of a pair — its DELIVERY | **never** charged, even when it states a number |
| The **second** Trip of a pair — its COLLECTION | charged |
| Any other grouped Trip | charged, as an ordinary Trip |

**A pair** (owner, November 2026) is `pricingPartnerOf`'s: a genuine
same-document Combination, or a group of exactly two ACTIVE (OPEN or CLOSED)
Trips, manual or imported. Which Trip is first is its **direction**: the
DELIVERY (out) is first, the COLLECTION (return) second. Never a date, a row
order or when a Trip was created. Only a pair of one DELIVERY and one COLLECTION
has a first Trip. A pair of two of one direction, or with a direction missing, a
group of three or more without a genuine pair, a Trip left alone in its group and
a Trip whose partner is CANCELLED or DELETED all keep the ordinary rule
(`isFirstTripOfTarPair` in `combination-leg.ts`, applied in
`withAutomaticProperty` in `pricing-component.resolver.ts`).

The first Trip's TAR-nummer is no claim on the automatic charge: it neither
holds nor blocks the day's charge. This **reverses** the earlier allocation, under
which a genuine Combination's DELIVERY owed the TAR and its COLLECTION never
did. A manual TAR is untouched by it (see "A manual TAR is an extra").

### What counts as a genuine Combination

Both of the following, from persisted data only:

- the Trips share a `trip_group_id`, **and**
- they were created from the **same** `pdf_document_id` — one transport order
  printed both legs.

Trips an operator grouped by hand come from different documents, or from none,
and are therefore not a Combination. Nothing is inferred from planning dates,
booking numbers or the order rows appear in.

It decides the pricing partner inside a larger group. The Combination Surcharge
follows plain group membership — see Combination Surcharge above.

If the Trips of one document are grouped but do **not** form exactly one
DELIVERY and one COLLECTION, they are not a genuine Combination and have no
first Trip. Each owes TAR under the ordinary rule, on its own stated number.
The shape is logged as the data fault it is.

### One number, once a day

A TAR-nummer is charged once per operational day (`planning_date`): the first
Trip priced with it holds the charge, and the others stating it that day are
priced without it (`TarChargeReadRepository.hasBeenChargedToday`; who holds it
is decided in `tar-charge-holders.ts`). Holding it means an **automatic** TAR
line on the Trip's snapshot — `trip_pricing_item.is_automatic`, written by the
calculation that produced the line:

- a **manual** TAR line is never the automatic charge, so an operator's extra
  TAR — added, changed or removed, on any Trip, reopened or not — never takes,
  blocks or hands over the automatic one. (Until 20 October 2026 the two were
  told apart by comparing the snapshot with the Trip's CURRENT assignments,
  which went wrong while a reopened Trip was not repriced.)
- a CANCELLED or DELETED Trip holds nothing;
- a snapshot marked FAILED holds nothing (see "A failed calculation" below);
- a reopened Trip still holds its charge **until something replaces it**: a
  CLOSED Trip charged LATER than the reopened Trip's snapshot. That can only
  happen while the reopened Trip did not hold it — it was cancelled or deleted
  and came back, or let the number go — so its old charge does not revive and
  the Trip that rightly took it keeps it (owner, 20 October 2026).

**Every change that moves the charge settles it at once** (owner, 20 October
2026), so it is always on exactly one CLOSED Trip that owes it:

| Change | What is repriced |
|---|---|
| the holder's TAR-nummer changes or is cleared, it moves to another day, it is cancelled or deleted | every other CLOSED Trip stating the number that day (`trips/tar-charge-release.ts`) |
| any pricing of a Trip that held the automatic charge and no longer does — it became the first Trip (DELIVERY) of a pair by a group change, or anything else withdrew it | every other CLOSED Trip stating the number that day (`TarChargeSettlement`) |
| two Trips priced at the same moment both took it | all but the first priced (earliest `calculated_at`, then Trip id) give it up (`TarChargeSettlement`) |
| a cancelled or deleted Trip becomes active again (any path: status change, restore, a document) | nothing — the Trip that took the charge keeps it; the returning Trip finds it taken when it closes |

`TarChargeSettlement` runs after every store in `PairedPricingService`, which
every pricing trigger goes through; the Trips it reprices are priced with their
partner leg and do not settle again. Only the Trips sharing the number and day
are ever touched.

**Under real concurrency** (20 October 2026). Whether a number is free is
decided while a Trip is calculated; the charge is written later. So the write
that carries an automatic TAR line decides again INSIDE its own transaction,
first of all: a transaction-scoped advisory lock on the number and day
(`pg_advisory_xact_lock`), then the day's holders read under it — held by
another Trip, and the write is rolled back, nothing of it stored
(`TarChargeGuard`, through `TripPricingService`'s `beforeWrite`). The refused
Trip is calculated again and stored without the TAR (`PairedPricingService`,
at most three attempts). Two sessions therefore never both commit the charge:
the one that stores first keeps it. Writes of other numbers or days never
wait. Proven with two real database sessions in
`tar-charge-concurrency.db.spec.ts`.

What stays after a commit: moving a RELEASED charge to the next Trip
(`TarChargeSettlement`) runs after the write. If the process stops between the
two, that Trip has no TAR until it is priced again — never a double charge.
`tar-diagnose.sql` (query B) lists such Trips.

**Snapshots stored before the mark existed** were classified by migration
`20261020120000` from what the rows hold: two lines → one automatic; one line
with the manual assignment created before the calculation → manual; created
after → automatic; no assignment → automatic. The last is certain only for a
CLOSED Trip with a current snapshot; a reopened, cancelled or deleted Trip or a
FAILED snapshot may have lost a manual assignment without trace. Those are
listed by `tar-diagnose.sql` (query A) and resolved by pricing the Trip again.

### A manual TAR is an extra

An operator may assign TAR by hand. It is priced as its own line BESIDE any
automatic charge, never instead of it:

| Situation | TAR lines |
|---|---|
| number stated, nobody assigned it | 1 automatic |
| number stated, also assigned by hand | 2 — automatic + manual |
| no number, assigned by hand | 1 manual |
| number already charged that day, assigned by hand | 1 manual |

### Other priced Custom Properties (Flat, Genset, …)

Every assigned property with its own `default_price` is one CUSTOM_PROPERTY
line of that price (`CustomPropertyCalculator`); together they are **Others**,
never part of the Tarief or the Fuel. A property without a price adds no line
and logs a warning; a price of `0.00` adds a line of 0,00. A property linked to
a pricing component carries no price of its own (enforced on configuration) and
is charged through that component's route cost. Flat is assigned automatically
for a flat-rack container type when the Trip is created
(`AutomaticFlatPropertyService`) and is then priced like any other.

### Historical pricing is never rewritten

A stored snapshot records what was charged and is left alone. The rule applies to
**new** calculations only — a Trip closing, or an administrator asking for a
reprocess.

### A failed calculation leaves no old price on screen

When a Trip is priced again — on closing (also after reopening), after an edit
while CLOSED, on any automatic trigger or an explicit reprocess — and that
calculation fails, the stored snapshot describes the Trip as it WAS. It is kept
as history and marked `calculation_status = FAILED`
(`PairedPricingService` → `TripPricingRepository.markFailed`), and no screen,
export or invoice check shows it as the Trip's price
(`current-pricing.ts`). The next successful calculation stores CALCULATED
again. Only a snapshot older than the failed calculation is marked, so a newer
successful one is never touched.

Two failures mark nothing, because they change nothing about the Trip: an
operator's route choice that cannot price the pair (the choice is refused and
the stored prices stand), and a Trip that is not CLOSED or does not exist.

---

# Manual Adjustments

The Administrator may manually add pricing adjustments.

Each adjustment contains:

- Description
- Amount

Manual Adjustments are always positive amounts.

Negative pricing adjustments are currently not supported.

Every Manual Adjustment becomes its own Pricing Item.

---

# Pricing Components

Every pricing component is stored individually.

Examples include:

- Base Price
- Fuel
- Waiting Time
- Toll
- Tunnel
- Custom Property
- Manual Adjustment

The Final Total is the sum of all Pricing Components.

---

# Trip Pricing

Each Trip has exactly one active pricing result.

The pricing result contains:

- Total Price
- Calculation Timestamp
- Pricing Version
- Calculation Status

Detailed calculation steps are stored separately.

---

# Trip Pricing Items

Every pricing component is stored as an individual Pricing Item.

This provides:

- transparency
- auditing
- debugging
- reporting

New pricing components should not require database changes.

---

# Settings

The following values are configurable through Settings.

Examples include:

- Fuel Percentage
- Waiting Time Free Period
- Waiting Time Billing Interval
- Waiting Time Block Price
- Combination Surcharge
- Over ST Surcharge (the leg on the later day)
- Route Prices
- Route Costs (Toll, Tunnel)
- Custom Property Prices
- Pricing Rule Version

Actual values are intentionally excluded from this document.

## Configuring a new environment

Migrations create the tables; they do not configure the business. A freshly
migrated database therefore has no pricing Settings at all, and the Pricing
Engine refuses every calculation until they exist — no snapshot is written and
the Ritten pricing screen is empty.

The Backend closes that gap itself. The pricing bootstrap ensures the whole
foundation in one idempotent operation, and it runs automatically as the
application starts, so a deployment is configured without anyone remembering a
step. The same operation is available on demand from Settings → Prijzen, and
through `POST /api/v1/settings/pricing/bootstrap`.

It has three layers, and the order is not arbitrary:

1. **The `pricing_component` catalog.** Every `trip_pricing_item` carries a
   foreign key into it, so a breakdown cannot be STORED without it however
   correctly it was calculated. Absent rows are created; an existing component
   is left untouched, including one somebody has renamed.
2. **The TAR Custom Property.** An ordinary Custom Property, created only when
   no ACTIVE property already bears that name, priced at the standing €20. It
   is editable and deactivatable afterwards like any other.
3. **The Setting rows.** Created only where no row exists — an existing value is
   somebody's decision and is never overwritten.

Layer 3 depends on layer 2: `AUTOMATIC_CUSTOM_PROPERTY_ID` holds the id of a
Custom Property row in the database it lives in, so it is resolved from that
database by name rather than carried in the application, where an id from
another environment would point at nothing — or at some unrelated property,
which would silently charge the wrong amount on every Trip. Running the layers
the other way round leaves that setting with nothing to point at.

The report always precedes the write: the screen shows what would be created
before anything is created, and creating is idempotent — a second run, and every
subsequent restart, finds nothing missing and writes nothing.

A setting that EXISTS but has been switched off is reported as blocked rather
than repaired. The Engine treats it exactly as missing, but somebody disabled it
deliberately and reactivating it is their decision.

### Why the seed is no longer the mechanism

`prisma/seed.ts` still creates the component catalog and is still idempotent,
but the deployment never ran it: compose runs `migrate deploy`, and
`prisma db seed` invokes `tsx prisma/seed.ts` while `tsx` is a devDependency
that `pnpm install --prod` strips from the runtime image. A deployed database
therefore had its schema, an empty catalog, and no way to price anything — the
Engine calculated a Trip correctly and then failed to store the result against a
missing foreign key. Whether the database holds what the Engine requires is a
Backend invariant, so the Backend is where it is now ensured. The seed remains a
developer convenience for a database with no API running.

Route prices are configuration too, and have their own prerequisite: a pricing
component may only carry route costs once a Custom Property links to it (see
`database_model.md` §4.12). Until a property is linked to the TOLL and TUNNEL
components, a route's Toll and Tunnel cannot be stored.

Configuration becomes effective for the NEXT calculation. Creating or changing
a setting prices no Trip and alters no existing snapshot; a Trip already closed
keeps the amounts, and the rates, it was priced with. Only an explicit
Reprocess Pricing produces a new snapshot.

## Pricing Rule Version

`PRICING_RULE_VERSION` (STRING, PRICING category) records which version of the
ruleset a calculation ran against. It is stamped onto every stored snapshot as
`trip_pricing.pricing_rule_version`.

It is configuration rather than code: an administrator bumps it when the pricing
Settings change, so it travels with the rules it describes. It is distinct from
`trip_pricing.pricing_engine_version`, which records the version of the Pricing
Engine code that produced the snapshot and is maintained in the source. Two
snapshots may share an engine version and differ in rule version, or the
reverse; keeping the two apart is what makes a disputed calculation explainable.

Changing this Setting never alters an existing snapshot. Only an explicit
Reprocess Pricing produces a new one.

---

# Export

Exported Excel files should contain:

- Base Price
- Fuel
- Waiting Time
- Toll
- Tunnel
- Every Custom Property
- Manual Adjustments
- Final Total

The exported pricing should match the stored pricing exactly.

---

# Reprocessing

When the Administrator selects:

Actions → Reprocess Pricing

The Pricing Engine should:

1. Read the latest Settings.
2. Recalculate the pricing.
3. Replace the previous pricing result.
4. Preserve the previous pricing in history (future extension).

No Trip planning information should be modified.

---

# Business Constraints

Pricing is always calculated in EUR.

Negative pricing is not supported.

Pricing is never calculated automatically after Settings change.

Historical pricing remains unchanged until manually reprocessed.

The Pricing Engine should never modify:

- Driver
- Vehicle
- Planning Date
- Waiting Time
- Notes
- Container Number

Pricing only produces pricing data.

---

# Future Extensions

The Pricing Engine should remain compatible with future features such as:

- Customer-specific pricing
- Customer discounts
- Country surcharges
- Weekend surcharges
- Night surcharges
- Holiday pricing
- Automatic route pricing
- Dynamic fuel index
- Multiple currencies
- VAT support
- Invoice generation
- Pricing history
- Pricing approval workflow