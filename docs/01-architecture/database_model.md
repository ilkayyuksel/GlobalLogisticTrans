# Database Model

## Purpose

This document defines the conceptual database model for the Transport Management System.

It serves as the single source of truth for the application's data architecture.

The purpose of this document is to define:

- Business entities
- Entity responsibilities
- Relationships
- Ownership
- Business constraints
- Lifecycle
- Future extensibility

This document intentionally does **not** describe PostgreSQL implementation details.

Database implementation details belong in:

- database_schema.md
- Prisma schema
- SQL migrations

---

# Design Principles

The database should be designed around the business, not around the user interface.

Every table should represent one business concept.

Every entity should have one clear responsibility.

The model should remain understandable, scalable and maintainable.

---

## Single Responsibility

Every entity should own exactly one responsibility.

Example

Trip

Represents one transport trip.

It should never contain:

Pricing logic

Parser logic

Import logic

Excel logic

---

## Separation of Concerns

Business domains should remain separated.

Planning should never contain pricing configuration.

Pricing should never contain parser information.

Parser should never contain planning information.

Maintenance should never contain trip information.

---

## Normalization

Avoid duplicated information whenever possible.

Store every business object only once.

Relationships should be represented using foreign keys.

---

## Auditability

Every important business action should remain traceable.

Historical information should never be lost.

The system should always allow administrators to determine:

Who changed something.

When it changed.

What changed.

---

## Soft Deletes

Business data should almost never be physically removed.

Instead,

records should become inactive.

Examples

Cancelled Trips

Deleted Trips

Inactive Drivers

Inactive Vehicles

Historical PDFs

Historical Emails

---

## Extensibility

The model should allow future extensions without breaking existing functionality.

Examples

Additional PDF layouts

Additional pricing rules

Multiple customers

Multiple companies

Multiple depots

Additional import sources

Future mobile application

---

## Ownership

Every entity has exactly one owning module.

Only the owner may modify the entity.

Other modules interact through services.

Example

Trip

Owner

Backend

Parser

Creates ParsedTrip only.

Pricing Engine

Reads Trip.

Never modifies Trip.

Frontend

Displays Trip.

Never modifies database directly.

---

## Configuration

Business configuration belongs in dedicated configuration entities.

Configuration should never be hardcoded.

Examples

Fuel Percentage

Custom Properties

Planning Defaults

Export Defaults

---

## Immutable Data

Certain values should never change after creation.

Examples

Imported Email

Original PDF

Original Import Timestamp

Original Planning Date

Parser Version

These values preserve history.

---

## Manual Overrides

Some fields may be edited by the Administrator.

Parser updates must never overwrite these values.

Examples

Planning Date

Driver Override

Assigned Vehicle

Waiting Time

Distance

Container Number entered manually

Notes

Custom Properties

---

## Versioning

Future versions of the application should remain compatible with existing data.

Database migrations should always preserve historical records whenever possible.

---

# Database Domains

The database is divided into logical business domains.

Each domain owns its own entities.

Cross-domain communication should remain minimal.

---

## Planning Domain

Purpose

Represents all transport planning.

Entities

Trip

TripGroup

TripHistory

This is the central domain of the application.

Every business process eventually results in one or more Trips.

---

## Import Domain

Purpose

Represents incoming transport orders.

Entities

ImportedEmail

PdfDocument

ParserRun

The Import Domain is responsible for tracking where transport orders originate.

A PdfDocument may originate from an ImportedEmail, a manual dashboard upload, or a future API import.

ImportedEmail only exists for email-based imports.

It never performs planning.

It never calculates pricing.

---

## Fleet Domain

Purpose

Represents company vehicles.

Entities

Vehicle

Trailer

Maintenance

VehicleAssignment

The Fleet Domain manages company assets.

VehicleAssignment records which Driver operates which Vehicle over time.

Trailers are used only for maintenance.

Trailers are not linked directly to Trips.

---

## People Domain

Purpose

Represents company personnel.

Entities

Driver

Vacation

Drivers are linked to Vehicles over time through VehicleAssignment.

A Trip may optionally override the derived Driver directly.

Vacation periods prevent driver assignment.

---

## Pricing Domain

Purpose

Stores calculated pricing information.

Entities

TripPricing

TripPricingItem

Pricing calculations belong exclusively to the Pricing Engine.

Pricing configuration belongs to Settings.

The Pricing Domain stores results, not business rules.

---

## Settings Domain

Purpose

Stores configurable business settings.

Entities

Setting

CustomProperty

Settings are stored as a single generic entity, organized by category (General, Planning, Import, Export, Pricing, ...).

These entities define system behaviour.

Changing settings should never require code changes.

---

## Calendar Domain

Purpose

Represents administrator planning.

Entities

CalendarEvent

Note

Calendar events are independent from transport Trips.

The calendar is intended for internal planning.

---

## Authentication

Authentication is managed externally using Auth0.

The application does not store user passwords.

Authentication data should remain outside the business database.

Future role management may introduce additional entities.

# 4. Entity Definitions

---

# 4.1 Trip

## Purpose

The Trip entity represents a single transport operation.

A Trip is the central entity of the entire Transport Management System.

Nearly every business process eventually creates, modifies or references one or more Trips.

Examples:

- Importing a new PDF
- Updating a planning
- Cancelling a transport
- Assigning a driver
- Assigning a vehicle
- Calculating pricing
- Exporting to Excel

All operate on Trips.

A Trip always represents one physical transport movement.

A Combination consists of two separate Trips linked together.

---

# Responsibilities

The Trip entity is responsible for storing:

- planning information
- transport information
- assignment information
- execution status
- parser results
- manual changes
- references to pricing
- references to PDFs

The Trip entity must never contain:

- pricing formulas
- parser logic
- import logic
- authentication
- UI information

---

# Entity Owner

Owner

Backend Service

Only the Backend Service may modify Trips.

Parser Service

May create new Trips.

May update parser-controlled fields.

May never modify manual fields.

Pricing Engine

Read-only.

May create pricing results.

Frontend

Read-only.

Requests modifications through Backend APIs.

---

# Lifecycle

A Trip progresses through the following lifecycle.

OPEN

↓

CLOSED

or

CANCELLED

or

DELETED (soft delete)

CANCELLED represents a business cancellation, normally triggered by a CANCEL: email.

DELETED represents an administrative soft delete, used when a Trip was created incorrectly or is a duplicate.

CANCELLED and DELETED are distinct states and must never be treated as the same value.

A DELETED Trip may be restored.

Trips are never physically deleted.

---

# Identity

Every Trip has exactly one unique identifier.

The identifier never changes.

It is independent from:

Booking Number

Container Number

PDF

Group

Driver

Vehicle

---

# Required Information

Every Trip should eventually contain:

Original Planning Date

Planning Date

Start Time

End Time

Status

Booking Number

Container Type

Terminal

Destination City

Destination Country

PDF Reference

Creation Timestamp

Start Time and End Time represent the planned time interval and are required to detect overlapping Vehicle assignments.

Original Planning Date preserves the date extracted at import and never changes.

Import Source is not stored on Trip. It is resolved through the PdfDocument.

Some information may temporarily be unavailable.

Example

Container Number

This may remain empty until the driver has collected the container.

---

# Optional Information

A Trip may contain:

Container Number

Driver Override

Vehicle

Waiting Time

Distance

Custom Properties

Internal Notes

Execution Date and Time

Parser Metadata

Pricing Result

Waiting Time is expressed in minutes.

Distance is expressed in kilometres and is manually entered per Trip. It is recorded for information only: no price is derived from it (route-based pricing only, November 2026).

Execution Date and Time records when the Trip was actually completed. It may differ from the Planning Date.

Internal Notes is a single free-text field. "Notes", "Manual Remarks" and "Internal Notes" all describe the same business concept and are stored only once.

Parser Metadata is parser-controlled and is described below.

---

# Manual Fields

Certain fields may be edited manually.

These values always have priority over parser updates.

Manual fields include:

Container Number

Planning Date

Driver Override

Vehicle

Waiting Time

Distance

Custom Properties

Internal Notes

Parser updates must never overwrite manual values.

---

# Immutable Fields

The following values should never change after creation.

Original Planning Date

Booking Number

PDF Reference

Creation Timestamp

These values preserve historical accuracy.

The following historical values are **not** stored on Trip. They are resolved through relationships:

Original PDF — through the PDF Reference

Original Email — through the PdfDocument

Original Import Date — through the ImportedEmail

Original Parser Version — through the ParserRun

Original Booking Reference — identical to the Booking Number

No duplicate storage should exist.

---

# Trip Status

Supported statuses:

OPEN

CLOSED

CANCELLED

DELETED

CANCELLED represents a business cancellation of the underlying transport.

DELETED represents an administrative soft delete of the Trip record.

A DELETED Trip may be restored to its previous status.

Status transitions should follow the business workflow.

Invalid transitions should be rejected.

Example

CLOSED

↓

CANCELLED

is not allowed. A closed Trip is reopened first; cancelling it afterwards is a
second, separate decision made from OPEN.

The supported transitions are exactly:

OPEN → CLOSED

OPEN → CANCELLED

CANCELLED → OPEN

CLOSED → OPEN

CLOSED is NOT terminal. It was, on the reasoning that a pricing snapshot exists
from that point on and reopening would invalidate it. That reasoning does not
hold: reopening writes the status column and nothing else. The snapshot is
neither read, rewritten nor recalculated — the Pricing Engine is notified only
when a Trip BECOMES closed — so the amounts a Trip was charged stay exactly as
they were. A closed transport that turns out to be unfinished is an ordinary
operational fact, and the alternative was to leave the record permanently wrong.

DELETED has no outgoing transition through the status endpoint. A DELETED Trip
returns through restoration, which is its own operation.

A Trip may be soft-deleted from OPEN, CANCELLED and CLOSED. Restoration always
returns it to OPEN, because the status it held before deletion is recorded
nowhere — so a Trip deleted from CLOSED comes back OPEN and can be closed again
in one step.

The document revision rules are SEPARATE from this state machine and unchanged:
a transport document arriving later never reopens or rewrites a CLOSED Trip.
Reopening is an operator action, not a consequence of a document.

---

# LOSRIT

A Trip may be marked LOSRIT: a loose trip, as the operator classifies it.

LOSRIT is NOT a status.

It is a separate boolean column, is_loose_trip, defaulting to false.

The two are independent. A Trip is LOSRIT and OPEN, or LOSRIT and CLOSED, or
LOSRIT and CANCELLED. Folding it into TripStatus would have made those
combinations unrepresentable and would have dragged an informational label into
every transition rule.

LOSRIT is informational. It changes no lifecycle rule, no pricing, no planning
and no document handling. The action a Trip is offered follows from its STATUS
alone.

It is operator-controlled. No parser writes it and no document clears it: a
transport order states what the transport is, not how the planner files it. A
manually created LOSRIT that later receives a matching PDF stays a LOSRIT.

It is never inferred. An absent PDF or an empty booking number describes a
manual Trip, which is a different fact.

## LOSRIT and TripGroup

The DATA MODEL permits both at once. is_loose_trip and trip_group_id are
independent columns and no constraint relates them, so a Trip that was already
classified before it joined a group keeps its classification and keeps its
badge.

The BULK ACTION refuses it. A losrit is a loose trip, and a leg of a
Combination is by definition not loose, so POST /trips/loose rejects a
selection containing a grouped Trip - all of it, never the qualifying half.

The distinction matters: this is a rule of one operation, not an invariant of
the data. Enforcing it in the database would retroactively invalidate rows that
were written legitimately, and would have to decide what grouping a LOSRIT
means, which nobody has asked for.

Taking the classification off is a single-Trip edit through PATCH /trips/:id.
There is no bulk counterpart.

---

# Combination Trips

A Trip may belong to a TripGroup.

If a Trip belongs to a TripGroup:

it remains an independent Trip.

Both Trips may:

move independently

receive different drivers

receive different planning dates

receive different waiting times

receive different pricing

Both Trips simply share a common group.

---

# Document-Stated Fields An Operator May Correct

A transport order states these fields, and the operator may correct each of
them on ANY Trip, imported or created by hand:

terminal

destination city and country

transport start and end time

## The address: terminal and destination

The address was once refused on an imported Trip, because the document is the
authority for it. The business decided otherwise: an operator must be able to
correct where a Trip starts and where it goes, whatever its source.

The consequence is accepted knowingly. A later UPDATE document of the same
order is a revision, and a revision writes the address the document states —
replacing a manual correction made in the meantime. The edit UI says so.

The terminal and the destination CITY are pricing inputs: RoutePricing and the
route costs (toll, tunnel) are matched on them. Changing either goes through
the ordinary update recalculation (`changesPricingInput`), exactly like a
waiting-time or TAR-nummer edit:

- a CLOSED Trip is repriced and its current snapshot replaced; operator
  overrides live apart and survive;
- an OPEN Trip is not priced; its price is produced when it closes.

The destination COUNTRY is read by nothing in pricing and reprices nothing.

The Trip's canonical route is derived from the terminal and the city on every
read, so the Ritten list, the detail page and the Excel exports show the
corrected address at once. Nothing else is copied or rewritten.

An address edit is an operator edit and writes NO revision history.

## Who may edit the transport times

Anyone. start_time and end_time are planning an operator adjusts as a day
unfolds, exactly like the planning date beside them, on an imported Trip as much
as on a manual one.

A later UPDATE document may still revise them — that is what a revision is for —
and until one does, the operator's value stands.

An operator's edit writes NO revision history. Only a document's revision does
that, through TripRevisionService.

The address works the same way; see above.

## The transport times have no ordering rule

The end is not required to follow the start.

An end BEFORE the start is a transport running past midnight.

An end EQUAL to the start is what a single-time order produces: a document
stating "21/08/2026 15:00" stores 15:00 in both fields.

Each field moves independently. Refusing either combination would refuse
planning the parser itself produces.

These are NOT the waiting time. Waiting time is entered as its own two clock
times and stored as waiting_time_minutes, and nothing about the transport
window reads or writes it.

---

# Matching An Incoming UPDATE Or CANCEL

The stored Trip identity is unchanged: (booking_number, container_number), with
NULLS NOT DISTINCT, WHERE status <> 'DELETED'.

How an incoming DOCUMENT finds that Trip is a separate rule, and it is
CONDITIONAL on what the document prints:

If the PDF prints a container:

    match on booking number AND container number, strictly.

    No fallback. A booking whose container names no Trip means that transport
    is not here; cancelling the booking's other container instead would cancel
    a transport nobody called off.

If the PDF prints NO container:

    match on the booking number alone.

    A COLLECTION order is written before anyone knows which container will be
    picked up, so it prints none - and the operator may enter one by hand
    afterwards. Six of the eight real CANCEL fixtures are exactly this.

If booking-only matching finds more than one Trip:

    AMBIGUOUS_BOOKING_MATCH. Nothing is chosen.

    Not the newest, not the oldest, not the latest document, not by planning
    date, vehicle, driver or destination. A booking legitimately carries one
    Trip per container and only a person knows which the document means.

An ambiguous UPDATE creates NOTHING. That is the difference between it and
NO_MATCHING_TRIP, which does create the Trip the document describes: creating
one for an ambiguous booking would add a third Trip and make the ambiguity
permanently worse.

A NEW order is NOT affected. It continues to use the exact stored identity,
including its NULL semantics.

A Cost Confirmation is NOT affected. It matches on the booking number alone and
refuses when that booking is held by more than one Trip.

The rule lives in ONE place, `document-trip-matching.ts`. Nothing in a
controller, a repository or the IMAP path decides identity.

## Container numbers are canonical

A container number is stored and compared as the identifier alone:

EUCU 145129/5 -> EUCU1451295

Spaces, forward slashes and backslashes are formatting a document prints for a
human. Letters and digits are the identity, and nothing else is altered - not
case, not length, and no new validation format is imposed.

The rule is ONE function, normalizeContainerNumber, exported from the parser
package because that is where a container number first appears and because the
Backend already depends on it. It is applied when the parser reads a document,
when an operator types a container by hand, and when an incoming document is
matched. There is deliberately no second copy in an importer, a repository, a
DTO or the browser.

The value AS PRINTED survives in parser metadata (rawContainerNumber), for
diagnostics only. No business decision reads it.

Absence stays absence: null, empty and whitespace-only all mean the document
printed no container.

BOOKING NUMBERS ARE NOT NORMALISED. One prints as ANRDUB2794719 /67036944,
where the slash separates the booking from the TRIP number; removing it would
fuse two identifiers into a third that means nothing. Containers and bookings
are different things that happen to share a punctuation mark.

## An email is retried while today still offers it

The scan asks the mailbox for SINCE today and nothing else. Whether a message it
returns is worked on is decided from the imported_email row holding its
Message-ID:

PROCESSED   skip. Importing again would create the Trips twice.

IGNORED     skip. Set aside deliberately - untrusted sender, unrecognised
            subject.

FAILED      RETRY. A failure describes the state of our records, not a verdict
            on the sender's document.

PROCESSING  skip while the attempt is recent; retry once it is stale. The row's
            updatedAt is when the attempt began, and polling runs every five
            minutes, so a row untouched for fifteen belongs to no live scan.

RECEIVED    retry. Nothing writes it; a row carrying it describes work recorded
            and never begun.

ONE ROW PER MESSAGE. message_id is unique and a retry reopens the existing row
rather than creating a second.

There is no attempt counter and no back-off. What limits the retries is the
SCAN WINDOW: a message is offered while it is in today's search and stops being
offered tomorrow. A counter would be a second, invisible limit that could
strand a message the window still offers.

RETRYING NEVER REACHES INTO HISTORY. There is no recovery mode and no widened
search. A message that failed yesterday is not returned by today's scan, so it
is not retried - which is why the failures recorded in earlier months stay
exactly where they are.

---

## A cancellation that applied nothing is not "processed"

A CANCEL whose booking matches no Trip, or whose booking is ambiguous, leaves
its email IGNORED rather than PROCESSED - this product's existing word for
"read, understood, deliberately did nothing". Not FAILED: nothing went wrong and
a retry would change nothing.

The document itself is kept either way, following the existing retention rule
for refused documents.

---

# PDF Relationship

Every Trip originates from exactly one PDF.

One PDF may generate:

one Trip

or

two Trips

Example

Single Transport

PDF

↓

Trip

Combination

PDF

↓

Trip A

Trip B

---

# Trip Grouping Across Days

A TripGroup does NOT require its Trips to share a planning date.

One movement often spans two days: the container is delivered on the 25th and
the empty is collected on the 26th. Both belong to one group.

Grouping changes nothing about the Trips themselves. Each keeps its own
planningDate, its own vehicle, its own driver resolution and its own operational
data. No planning date is ever copied from one Trip onto another.

Combination recognition is unaffected: a Combination is identified by the shared
source PdfDocument and the two directions, never by a shared date. A cross-day
Combination is priced exactly as a same-day one.

The export is unaffected: one row per Trip, each with its own Datum, Begin,
Eind, Bookingnr and Container. The group appears only as the shared Combination
label.

---

# Waiting Time

A waiting time is FOUR columns describing one fact:

waiting_time_start

waiting_time_end

waiting_time_ends_next_day

waiting_time_minutes

The DURATION is what pricing bills from and stays authoritative for money. The
two times say where that figure came from, which was not recoverable when only
the total was kept.

The Backend DERIVES the minutes from the two times whenever both are given.
waitingTimeMinutes is not accepted on an update at all, so the money and the
evidence for it cannot disagree.

A window is BOTH times or NEITHER. Both null removes the entry, clearing all
the columns. A start with no end is refused: it is an incomplete entry, and
guessing would bill something nobody measured.

Historical Trips keep their duration and have NO times. Nothing is backfilled
and no begin/end is ever reconstructed from a stored duration — 135 minutes has
unlimited begin/end pairs, and inventing one would put hours on screen that
nobody ever read off a clock.

## Which day the end is on

Both times are a time of day, so `waiting_time_ends_next_day` (BOOLEAN, NOT
NULL, default false) states whether the end is on the day after the begin. The
operator sets it with "Volgende dag".

- next-day flag set: the end is on the following calendar day
- end before begin: also the following day — a same-day window cannot run
  backwards — and it is STORED as next day, so the flag always states the
  effective day
- otherwise the same day; end equal to begin is ZERO, never twenty-four hours

The flag is part of the window: it is accepted only together with both times.
Sent on its own it is refused, like a half window.

## Only 06:00 → 20:00 counts

`waiting_time_minutes` holds the COUNTED minutes: only the part of the window
inside the fixed daily window 06:00 → 20:00, on each day the window touches.
The night is not waiting time. The window is fixed; it is not a Setting.

| Window | Counted |
|---|---:|
| 10:00 → 12:00, same day | 2 h |
| 05:00 → 07:00, same day | 1 h |
| 06:00 → 20:00, same day | 14 h |
| 10:00 → 08:00, next day | 12 h (10–20, then 06–08) |
| 10:00 → 12:00, next day | 16 h (10–20, then 06–12) |
| 22:00 → 02:00, next day | 0 |

The rule is applied in ONE place, where the Backend derives the minutes
(`apps/backend/src/trips/waiting-window.ts`). The browser mirrors it only to
preview a duration while typing.

Pricing is unchanged. It continues to receive waitingTimeMinutes and applies the
configured free allowance, threshold and billing blocks to it.

## Existing Trips

The counting rule applies to every window written from the moment it was
introduced. Stored `waiting_time_minutes` are historical data and are NOT
recalculated: a Trip keeps its figure until its window is edited, which then
derives the minutes again and reprices it through the ordinary waiting-time
recalculation — a CLOSED Trip included. The migration only set the next-day
flag on windows whose end lay before their begin, which is how those windows
were already read; it changed no minutes.

---

# Trip Identity

A Trip is identified by:

bookingNumber + containerNumber

One booking may carry several containers, and each is its own Trip with its own
truck, its own day and its own lifecycle.

An ABSENT container number is part of the identity, not a missing value. A
COLLECTION fetches an empty container the document cannot name, so
(bookingNumber, none) identifies exactly one Trip and every later document for
that collection finds it.

Matching therefore compares the container with IS NOT DISTINCT FROM, never with
equality. The database enforces the same rule through `trip_identity_key`, a
partial unique index declared NULLS NOT DISTINCT.

A DELETED Trip releases its identity, which is why the index is partial.

## Correcting the booking number (October 2026)

The booking number is editable on every Trip (`PATCH /trips/:id` with
`bookingNumber`, the pencil beside it in the Ritten list). An edit that changes
the booking, the container or the planning date is refused (409) when another
Trip that is not DELETED would then share:

- booking + container + original planning date — the identity above; or
- booking + container + planning date — the same day after re-planning.

An absent container is a value in both checks, and the Trip never conflicts
with itself. The second rule is checked by `TripService` only; no index backs
it, so two simultaneous edits could in theory both pass. Accepted consequence of
an editable booking number: a later UPDATE or CANCEL document names the OLD
number and no longer finds the corrected Trip.

---

# Document Lifecycle

The LATEST document decides what a Trip looks like.

Documents do not arrive in the order they were sent, so the current state
follows the last document that arrived for the Trip's identity — not the order
they were processed in.

Arrival order is ImportedEmail.receivedAt, falling back to PdfDocument.uploadedAt
for a document uploaded by hand.

A CANCELLED Trip is reopened by a later NEW or UPDATE for the same identity, and
that document's parser-controlled fields are applied.

A CLOSED Trip refuses every document. Finished, priced work is never rewritten.

A NEW arriving for an identity that already exists is applied to that Trip
rather than refused: it restates the order. It writes no field-level change set
and never becomes the Trip's latest update.

An UPDATE naming a DIFFERENT container is a different identity. It never
rewrites the container number of the Trip it did not name; with no Trip for that
identity it creates one, by the existing UPDATE-creates-a-Trip rule.

Every accepted document is retained. Exactly one is EFFECTIVE: the latest
applied transport document by arrival time. A refused document and a Cost
Confirmation are never effective.

---

# Cost Confirmation Matching

A Cost Confirmation is matched by exact bookingNumber only.

Its container reference is printed in a different format from a transport
order's, and some confirmations print none, so it cannot identify a Trip.

When more than one non-deleted Trip holds the booking number, the confirmation
is REFUSED rather than attached to one of them. It carries money, and the wrong
leg of a booking is a silent invoicing error.

---

# Driver Assignment

The Driver of a Trip is primarily resolved from the active VehicleAssignment for the Trip's assigned Vehicle on the Trip's planning date.

A Trip may optionally define a Driver override.

If the override is set, it takes precedence over the derived Driver for that Trip only.

The override never changes the underlying VehicleAssignment.

One Driver may perform many Trips, whether derived or through override.

## Changing the Driver of a Vehicle

A Vehicle carries different Drivers over time.

Changing the Driver is never an edit of the existing VehicleAssignment.

It creates a NEW VehicleAssignment starting on the date the Administrator gives.

The Backend closes the previous open-ended assignment on the day before that date.

The previous assignment keeps its own Driver and its own period.

Because the Driver of a Trip is resolved against the Trip's planning date, every
Trip planned before the handover keeps the Driver who actually performed it.

## Linking from the management page (October 2026)

The Vehicles & Drivers page links a Driver to a Vehicle in one step
(`POST /vehicle-assignments/links`): from today, open-ended. The Backend first
ends whatever stands in the way — the Vehicle's other Driver, the Driver's
other Vehicle, or both, and any assignment of either planned to start later —
and then creates the link, all in one transaction. Linking the pair that is
already linked changes nothing (`ALREADY_LINKED`).

"Toewijzing beëindigen" ends an assignment as of TODAY: yesterday becomes its
last day. "Today" is `todayUtc`, the convention every assignment lookup uses.

An assignment ended or replaced on the day it starts is kept with
`valid_to = valid_from − 1`: history, in effect on no day. Nothing is deleted.

The database refuses a second open-ended assignment for a Vehicle AND for a
Driver (two partial unique indexes), so two concurrent links cannot both win;
the loser gets a 409 and its transaction rolls back.

## A Trip keeps the Driver it was planned with

Three different things:

- the CURRENT Driver of a Vehicle — the assignment in effect today;
- the Driver OF A TRIP — `trip.driver_id`;
- the ASSIGNMENT HISTORY — every `vehicle_assignment` row.

A Trip storing no Driver shows its Vehicle's Driver on its planning date, but
that answer would move with the assignment or the date. So the Driver is
stored on the Trip (`TripDriverPinningService`, `cutOffAssignment`):

- a Trip created with a Vehicle and a date stores that Vehicle's Driver on
  that date;
- a Trip whose Vehicle or planning date changes — by hand, by a PDF revision or
  an import — and that stores no Driver yet first stores the Driver it showed
  until then;
- before an assignment is ended, shortened or replaced, every Trip of that
  Vehicle on the days it gives up that stores no Driver stores it.

A stored Driver is never replaced by any of this: every write is a
compare-and-set on `driver_id IS NULL`.

**One exception — another truck chosen on the Trip (14 October 2026).** When an
operator explicitly changes a Trip's Vehicle (`PATCH /trips/:id` with a
different `vehicleId` and no `driverId`), the Driver is RE-DETERMINED: the
Driver assigned to the new Vehicle on the Trip's planning date (the new date if
the same request moves it), or `NULL` when nobody is — never the old truck's
Driver merely because it was stored. The lookup happens before the write and
Vehicle and Driver are written in one statement. A `driverId` sent in the same
request wins. A date change alone, a document, and a change of the truck's
assignment on the fleet page still keep the Trip's Driver.

> 13–14 October 2026: a variant in which only finished Trips stored their
> Driver (with a `driver_source` of MANUAL, AUTOMATIC or UNKNOWN) was introduced
> and withdrawn the next day by the owner. The rule above is the one in force.
> The `trip.driver_source` column remains in the database, unused. Only an explicit change of the Trip's own
Driver changes it. Trips are not backfilled in bulk; a past Trip storing no
Driver keeps resolving through the history, which is never rewritten.

An existing VehicleAssignment therefore exposes only its end date and its notes
for editing. Its Vehicle, its Driver and its start date define which period the
record represents, and changing them would rewrite history rather than record a
decision.

Drivers cannot be assigned, derived or overridden, while marked as unavailable.

---

# Vehicle Assignment

A Trip may have exactly one Vehicle.

Vehicles are assigned manually.

Vehicles are selected from active vehicles.

Inactive vehicles cannot be assigned.

A Vehicle cannot be assigned to two Trips whose planned time intervals overlap.

---

# Container Number

Container Number is optional.

Reason:

Loading transports often do not yet know the container number.

The Administrator enters the container manually after receiving it from the driver.

Parser updates must never erase manually entered container numbers.

---

# Address

The stored address represents the operational destination.

Only:

City

Country

are stored, as two separate values.

Street information is intentionally discarded.

The raw address text extracted from the PDF is preserved in Parser Metadata.

Example

FR-59166 Bousbecque, France

Belgium

NL-3047 Rotterdam

The parser performs address normalization.

---

# Waiting Time

Waiting Time is entered manually.

Waiting Time is expressed in minutes.

The parser never determines waiting time.

Waiting time contributes to pricing.

Waiting time is stored separately from pricing calculations.

---

# Cost Confirmation

A cost Eucon has confirmed for a Trip.

Its own entity rather than a trip_history event: it is not a record of something
we did, it is money a third party agreed to pay, with its own identifier, its
own document and its own lifetime.

It holds:

- the Trip it belongs to
- the confirmation document
- Eucon's number (digits only; `CC` is a display prefix)
- the cost code (`WAIT` for waiting time)
- the amount and its currency, as NUMERIC(12,2)
- when the confirmation was received

A Trip holds at most ONE. `trip_id` is unique, so a second confirmation cannot
exist for a Trip whatever path the code takes — the service refuses it first,
and the constraint is what makes that refusal a guarantee rather than a check.

The same confirmation arriving again is recognised by its number and written
once. A different one is refused, and the first stays authoritative.

Cost Confirmation is NOT waiting time. Waiting Time is minutes an operator
enters and the Pricing Engine prices. A confirmation is the amount Eucon pays
for them. Recording one changes no field of the Trip.

There is no update and no delete. An external confirmation an administrator
could rewrite would no longer be a confirmation.

---

# Custom Properties

Trips may contain multiple custom properties.

Examples

TAR

Flat

Over Sint-Niklaas

Future custom properties

Custom properties are configurable.

The Pricing Engine uses these values.

---

# Parser Metadata

A Trip may store the raw values extracted by the parser for that specific Trip.

Its only purpose is to explain **why** the Trip contains the business values it contains.

Examples

Raw Terminal text

Raw Destination text

Raw Address text

Raw Booking Number

Raw Container Number

Raw Date

Matched Labels

Parser Metadata is parser-controlled.

It is replaced whenever the PDF is reprocessed.

It is never a manual field.

The following information must **never** be stored in the Trip's Parser Metadata:

Parser Confidence

Detected Layout

Parser Warnings

Execution Statistics

Parser Timing

Parser Version

Those values belong exclusively to ParserRun.

Parser Metadata exists only for diagnostics, debugging and transparency.

The application must never make business decisions based on it.

If a value inside Parser Metadata becomes part of business logic, filtering, reporting or pricing, it must be promoted to a dedicated field.

---

# Pricing

Pricing is not stored directly inside Trip.

Trip references exactly one pricing result.

Historical pricing must remain reproducible.

---

# Notes

Trips may contain administrator notes.

Notes never affect pricing.

Notes never affect parser behaviour.

Notes are intended for internal communication.

---

# Audit

Every important modification should create a TripHistory record.

Examples

Driver changed

Vehicle changed

Planning date changed

Container entered

Status changed

Waiting time modified

Custom Property modified

Trip reopened

Trip cancelled

---

# Soft Delete

Trips are never physically removed.

Deleted Trips remain available for:

historical exports

auditing

pricing history

parser comparison

Deleted Trips should not appear in normal planning views.

---

# Business Constraints

A Trip always belongs to exactly one PDF.

A Trip may belong to zero or one TripGroup.

A Trip's Driver is derived from the active VehicleAssignment for its Vehicle, unless a Driver override is set directly on the Trip.

A Trip may have zero or one Vehicle.

A Trip always has exactly one Status.

A Trip may have zero or one Pricing Result. A Pricing Result only exists once the Trip reaches CLOSED status.

A Trip may have many History records.

A Trip may contain multiple Custom Properties.

Booking Number is unique per Trip, with no exception for a TripGroup: the two Trips of a Combination carry different Booking Numbers and are linked by the group instead.

A Vehicle cannot be assigned to two Trips with overlapping planned time intervals.

---

# Future Expansion

The Trip entity should support future features without structural redesign.

Examples

GPS Tracking

Live Driver Status

Digital Signatures

Photos

WhatsApp Integration

Customer Portal

Multiple Stops

Automatic ETA Calculation

Live Vehicle Position

The database design should remain compatible with these future extensions.

---

# 4.2 TripGroup

## Purpose

The TripGroup entity represents a logical relationship between multiple Trips.

Its primary purpose is to support Combination transports.

A TripGroup never represents a transport itself.

It only groups Trips that originate from the same business operation.

Currently a TripGroup contains a maximum of two Trips.

Future versions may support more than two Trips without requiring database changes.

---

## Responsibilities

The TripGroup is responsible for:

- grouping related Trips
- identifying Combination transports
- maintaining the relationship between Trips
- allowing group operations
- preserving independent planning of each Trip

The TripGroup must never store:

- planning information
- pricing
- driver assignments
- vehicle assignments
- addresses
- terminals

Those belong to the individual Trips.

---

## Entity Owner

Owner

Backend Service

The Backend creates TripGroups during import.

The Frontend may request group operations through Backend APIs.

Parser Service never creates groups directly.

Parser only indicates whether a Combination exists.

---

## Creation

A TripGroup is automatically created when:

A Combination PDF is imported.

Example

PDF

↓

TripGroup

↓

Trip A

Trip B

Single transports never receive a TripGroup.

---

## Relationship with Trips

One TripGroup

↓

contains

↓

One or Two Trips

Each Trip belongs to:

zero or one TripGroup

A Trip can never belong to multiple groups.

---

## Independent Trips

Grouping must never reduce the independence of Trips.

Every Trip may have:

Different planning date

Different driver

Different vehicle

Different waiting time

Different pricing

Different status

Different completion time

Only the logical relationship remains.

---

## Group Operations

The Administrator may:

View Group

Collapse Group

Expand Group

Move entire Group

Ungroup Trips

Group operations should never merge Trip data.

---

## Moving Trips

Trips inside a TripGroup may be moved independently.

Example

Trip A

Monday

Trip B

Tuesday

This is a valid situation.

The group relationship remains intact.

---

## Removing a Group

Removing a group does not remove Trips.

It simply removes the relationship.

Trip A

↓

Independent Trip

Trip B

↓

Independent Trip

Historical information should remain available.

---

## Business Constraints

A TripGroup must contain at least two Trips.

A TripGroup currently supports a maximum of two Trips.

If a TripGroup would be reduced to one Trip, the TripGroup must be dissolved rather than persisted with a single Trip.

Trips inside a group must originate from the same imported PDF.

Trips inside a group each keep their OWN original Booking Number.

Booking Number is still not enforced unique by the database, but for a different
reason: a DELETED Trip releases its Booking Number so it can be re-entered, and
that condition cannot be expressed as a database constraint. Uniqueness among
the statuses that hold a Booking Number is enforced by the Backend.

Trips may have different Container Numbers.

---

## Future Considerations

The TripGroup entity should support future extensions such as:

Multi-stop transports

Three or more linked Trips

Automatic route optimization

Shared customer references

Shared invoice references

Shared planning operations

---

# 4.3 TripHistory

## Purpose

The TripHistory entity records every important change made to a Trip.

Its purpose is to provide a complete audit trail of the Trip lifecycle.

TripHistory should allow administrators to understand:

- what changed
- who changed it
- when it changed
- why it changed (optional)

TripHistory is append-only.

Records should never be edited or deleted.

---

## Responsibilities

TripHistory stores historical events only.

It never stores the current state of a Trip.

The current state always belongs to the Trip entity.

---

## Link to the causing document

A history event may name the PDF that caused it, through the nullable

pdf_document_id

foreign key. It is how an UPDATE or a CANCEL document is reached from the Trip
it concerned: the Trip's own pdf_document_id holds the ORIGINAL order only.

The link lives here rather than on PdfDocument because one document may concern
several Trips — a Combination names two bookings — and a single foreign key on
the document could not express that. The file itself is stored once; each
affected Trip receives its own event pointing at it.

Null means no document caused the event, which is the case for anything an
operator did by hand.

---

## The change set of one update

An applied UPDATE writes ONE ROW PER FIELD it moved, all sharing the same
pdf_document_id. Each row carries the field name as the key of previous_value
and new_value, so the field, its old value and its new value are all readable
from the row itself.

An update that moved nothing writes a single row with neither value. That is a
different fact from no update at all, and both must stay distinguishable.

The most recent applied update is what the interface highlights.

---

## Entity Owner

Owner

Backend Service

Every important modification performed through the Backend should automatically generate a TripHistory record.

No other service should create history records directly.

---

## Recorded Events

Examples include:

- Trip imported
- Trip updated from PDF
- Trip cancelled
- Trip reopened
- Planning date changed
- Driver assigned
- Driver changed
- Vehicle assigned
- Vehicle changed
- Waiting time modified
- Container number entered manually
- Container number modified
- Custom Properties changed
- Status changed
- Pricing recalculated
- Trip removed from group
- Trip added to group

The list should remain extensible.

---

## Relationships

One Trip

↓

has many

↓

TripHistory records.

A TripHistory record always belongs to exactly one Trip.

---

## Stored Information

Each history record should contain:

- Trip Reference
- Event Type
- Timestamp
- Performed By
- Previous Value (optional)
- New Value (optional)
- Description (optional)

This information allows reconstruction of every important business action.

---

## Business Constraints

TripHistory records are immutable.

History records should never be updated.

History records should never be deleted.

History should survive Trip status changes.

Deleted Trips still keep their history.

Cancelled Trips still keep their history.

---

## Future Considerations

Future versions may include:

- API caller information
- Device information
- IP address
- Automatic rollback support
- Activity timeline visualization

---

# 4.4 PdfDocument 

## Purpose

The PdfDocument entity represents one imported PDF document.

Every imported PDF is stored exactly once.

The PdfDocument serves as the original source for one or more Trips.

The original PDF should always remain available for:

- viewing
- downloading
- reparsing
- auditing
- troubleshooting

The PDF itself is immutable.

---

## Responsibilities

The PdfDocument entity is responsible for storing:

- file metadata
- storage location
- parser information
- import timestamps
- file integrity information
- relationships with Trips

The PdfDocument does not contain extracted business data.

Business information belongs to the Trip entity.

---

## Entity Owner

Owner

Backend Service

The IMAP Service downloads the PDF.

The Parser Service reads the PDF.

The Backend stores the PdfDocument metadata.

The Frontend may only request viewing or downloading.

---

## Creation

A PdfDocument is created whenever a valid email containing a PDF attachment is processed.

One email creates exactly one PdfDocument.

One PdfDocument may generate:

- one Trip
- two Trips (Combination)

---

## Relationships

Zero or One ImportedEmail

↓

may contain

↓

One PdfDocument

A PdfDocument may instead originate directly from a manual upload or a future API import, without an ImportedEmail.

One PdfDocument

↓

creates

↓

One or More Trips

ParserRun records also reference the PdfDocument.

---

## Stored Information

A PdfDocument should contain metadata such as:

- Original Filename
- Storage Path
- File Size
- File Hash
- MIME Type
- Upload Timestamp
- Parser Version
- Import Source

Import Source identifies how the document entered the system.

Supported values:

- EMAIL
- MANUAL_UPLOAD
- API (future)

The actual extracted transport data should never be stored inside PdfDocument.

---

## File Storage

The physical PDF is stored on disk.

The PDF file itself is never stored inside the database.

The database only stores metadata and a reference to the file location.

The storage location should be configurable.

Example

/uploads/pdfs/2026/08/booking123.pdf

The application should never depend on the original email attachment after import.

---

## File Integrity

Every PDF should receive a unique file hash.

The hash is used for:

- duplicate detection
- integrity verification
- troubleshooting

The hash should never change.

---

## Viewing

The Administrator should be able to:

- view the PDF
- download the PDF

Viewing always uses the stored PDF.

Never regenerate the PDF.

---

## Reprocessing

The Administrator may request that a PDF be processed again.

Reprocessing should:

- use the latest Parser version
- compare extracted data with existing Trips
- update parser-controlled fields only

Manual fields must remain untouched.

Examples of manual fields:

- Planning Date
- Driver
- Vehicle
- Waiting Time
- Custom Properties
- Notes
- Manually entered Container Number

---

## Business Constraints

A PdfDocument may optionally belong to one ImportedEmail (zero or one).

A PdfDocument without an ImportedEmail originates from a manual upload or another supported import source.

A PdfDocument always exists before any Trip is created.

A PdfDocument may create multiple Trips.

A PdfDocument is immutable.

The original file should never be replaced.

---

## Future Considerations

The PdfDocument entity should support future extensions such as:

- OCR processing
- parser confidence scores
- parser warnings
- image previews
- archived documents
- digital signatures
- document versioning

---

# 4.5 ImportedEmail 

## Purpose

The ImportedEmail entity represents a single email received by the IMAP Service.

Its purpose is to track the complete import lifecycle of transport orders received by email.

Every processed email should remain traceable, even if parsing fails.

The ImportedEmail entity is the starting point of the email import path only.

Import Flow (Email)

Email

↓

ImportedEmail

↓

PdfDocument

↓

Trip(s)

PdfDocuments originating from a manual upload or a future API import follow the same PdfDocument → Trip(s) flow without an ImportedEmail.

---

## Responsibilities

The ImportedEmail entity is responsible for storing:

- sender information
- subject
- received timestamp
- processing status
- email metadata
- relationship with the imported PDF

It never stores parsed transport information.

That belongs to the Trip entity.

---

## Entity Owner

Owner

IMAP Service

The IMAP Service creates ImportedEmail records.

The Backend may update processing status.

Other services should only read this entity.

---

## Creation

A new ImportedEmail is created whenever an email matches the configured import rules.

An email is processed when:

- sender is allowed
- subject starts with:

NEW:

UPDATE:

CANCEL:

- exactly one PDF attachment exists

Emails that do not satisfy these rules should not create Trips.

---

## Relationships

One ImportedEmail

↓

contains

↓

Exactly One PdfDocument

One ImportedEmail

↓

creates

↓

One or More Trips

---

## Processing Status

Every ImportedEmail should contain a processing status.

Suggested statuses:

RECEIVED

PROCESSING

PROCESSED

FAILED

IGNORED

These statuses help administrators troubleshoot import issues.

---

## Duplicate Detection

Every email should contain a unique Message-ID.

Duplicate Message-IDs should never be processed twice.

If a duplicate email is detected:

- no new Trips are created
- no new PdfDocument is created
- the duplicate should be logged

---

## UPDATE Emails

When the subject starts with:

UPDATE:

The system should:

- locate the existing Trip(s)
- compare parser-controlled fields
- update changed information
- preserve all manual planning data

The original ImportedEmail remains stored.

---

## CANCEL Emails

When the subject starts with:

CANCEL:

The related Trip(s) should receive:

Status = CANCELLED

Trips are never physically deleted.

The ImportedEmail remains stored.

---

## NEW Emails

When the subject starts with:

NEW:

The system creates:

ImportedEmail

↓

PdfDocument

↓

Trip(s)

This is the normal import flow.

---

## Stored Information

The ImportedEmail entity should contain metadata such as:

- Sender Email
- Subject
- Message ID
- Received Timestamp
- Processing Timestamp
- Processing Status
- Import Type (NEW / UPDATE / CANCEL)

The email body is optional.

Only store it if needed for debugging.

---

## Business Constraints

Each ImportedEmail represents exactly one received email.

Each ImportedEmail references exactly one PdfDocument.

Message-ID must be unique.

ImportedEmail records are immutable after successful processing, except for Processing Status.

ImportedEmail records should never be deleted.

---

## Future Considerations

The ImportedEmail entity should support future extensions such as:

- Outlook integration
- Gmail integration
- WhatsApp imports
- Manual uploads
- API imports
- Multiple attachments
- Email retry queue
- Import statistics

---

# 4.6 ParserRun

## Purpose

The ParserRun entity records every execution of the PDF Parser.

Its purpose is to provide diagnostics, debugging information and parser history.

ParserRun exists independently from the Trip entity.

A parser may fail before any Trip has been created.

---

## Responsibilities

The ParserRun entity stores information about:

- parser execution
- parser version
- execution duration
- parser result
- parser warnings
- parser errors

ParserRun does not store business information.

Business information belongs to the Trip entity.

---

## Entity Owner

Owner

Parser Service

Only the Parser Service may create ParserRun records.

ParserRun records are immutable.

---

## Creation

A ParserRun is created whenever a PDF is processed.

This includes:

- NEW imports
- UPDATE imports
- Manual reprocessing
- Parser retries

Every parser execution creates a new ParserRun.

---

## Relationships

One PdfDocument

↓

may have many

↓

ParserRuns

A ParserRun always belongs to exactly one PdfDocument.

ParserRuns are independent from Trips.

---

## Stored Information

ParserRun should store:

- Parser Version
- Started At
- Finished At
- Execution Duration
- Result
- Warning Count
- Error Count
- Error Code (optional)
- Error Message (optional)
- Metadata (optional)

---

## Metadata

ParserRun owns all **technical** parser diagnostics.

Examples

Detected Layout

Parser Confidence

Detected Sections

Warnings

Execution Statistics

Debug Information

Parser-specific metadata

Because every parser execution creates a new ParserRun, this metadata is never overwritten.

The complete diagnostic history of a PdfDocument therefore remains available across parser versions, which makes parser comparison possible.

Metadata is intended only for debugging, diagnostics and parser comparison.

It must **never** be used for business logic.

Raw extracted values belonging to one specific Trip are not stored here.

Those belong to the Trip's Parser Metadata.

---

## Parser Result

Supported results:

SUCCESS

WARNING

FAILED

PARTIAL_SUCCESS

These results simplify debugging and monitoring.

---

## Business Constraints

ParserRuns are append-only.

ParserRuns should never be modified.

ParserRuns should never be deleted.

Manual reprocessing always creates a new ParserRun.

---

## Future Considerations

The ParserRun entity should support future extensions such as:

- parser confidence score
- parser performance metrics
- OCR statistics
- extracted layout information
- parser comparison reports

---

# 4.7 Driver

## Purpose

The Driver entity represents a company driver that can be assigned to transport Trips.

Drivers are managed manually by the Administrator.

The Driver entity stores planning-related information only.

Authentication is managed separately through Auth0 and is not linked to Drivers.

---

## Responsibilities

The Driver entity is responsible for:

- driver identification
- trip assignments
- planning availability
- vacation management
- contact information (optional)

The Driver entity must never contain:

- authentication
- pricing
- maintenance information
- parser information

---

## Entity Owner

Owner

Backend Service

The Administrator manages Drivers through the Settings page.

Drivers cannot modify their own information.

---

## Creation

Drivers are created manually.

The system never creates Drivers automatically.

A Driver should exist before Trips can be assigned.

---

## Relationships

One Driver

↓

may perform

↓

Many Trips

(derived through VehicleAssignment, or through a direct Trip override)

One Driver

↓

may have

↓

Many Vacation periods

One Driver

↓

may have

↓

Many VehicleAssignment periods over time

(only one active at a time)

---

## Assignment

A Driver may be assigned to many Trips.

A Trip can only have one Driver.

Driver assignment is always performed manually by the Administrator.

Changing the assigned Driver should create a TripHistory record.

---

## Vehicle Assignment

A Driver is linked to a Vehicle through the VehicleAssignment entity.

VehicleAssignment records are historized, using a Valid From and Valid To date.

This allows a Vehicle to be reassigned to a different Driver over time, while preserving which Driver was assigned during any historical period.

The current Driver of a Vehicle is the VehicleAssignment record with no Valid To date.

Historical Trips resolve their Driver using the VehicleAssignment that was active on the Trip's Planning Date, unless a Driver override is set directly on the Trip.

---

## Vacation

Drivers may have one or more Vacation periods.

During vacation:

- the Driver should remain visible
- the Driver should not be selectable for new planning
- historical Trips remain unchanged

Vacation management is handled through the Vacation entity.

---

## Active Status

Drivers should support an Active flag.

Inactive Drivers:

- cannot be assigned to new Trips
- remain linked to historical Trips
- remain available for reports

Drivers should never be deleted.

---

## Contact Information

The Driver entity may optionally contain:

- phone number
- email address
- emergency contact
- notes

These fields are optional.

---

## Stored Information

The Driver entity should contain:

- Name
- Licence Number (optional)
- Active Status
- Phone Number (optional)
- Email (optional)
- Emergency Contact (optional)
- Notes (optional)

The current and historical Vehicle assignments of a Driver are stored through VehicleAssignment, not directly on Driver.

---

## Licence Number

A Driver may have a driving licence number.

It is optional, because a Driver record may be created before the licence details are available.

When present, the Licence Number must be unique among **active** Drivers.

Uniqueness is scoped to active Drivers only, for the same reason as Vehicle and Trailer licence plates:

a deactivated Driver keeps its historical value, but the number becomes available again should it ever need to be reused.

The Licence Number is never used to identify a Driver inside the application.

The Driver identifier remains the only identity.

---

## Business Constraints

Driver names do not have to be unique.

A Licence Number, when present, must be unique among active Drivers.

Each Driver has exactly one Active Status.

Drivers are never physically deleted.

Historical Trips must always retain their original Driver.

---

## Future Considerations

The Driver entity should support future extensions such as:

- WhatsApp integration
- Driver mobile application
- Licence expiry dates and categories
- Driver documents
- GPS tracking
- Driver statistics
- Working hours
- Performance reports

---

# 4.8 Vehicle

## Purpose

The Vehicle entity represents a company truck that can be assigned to transport Trips.

Vehicles are managed manually by the Administrator through the Settings page.

A Vehicle is primarily used for planning and maintenance.

---

## Responsibilities

The Vehicle entity is responsible for:

- vehicle identification
- trip assignment
- maintenance tracking
- planning availability
- storing basic vehicle information

The Vehicle entity must never contain:

- pricing information
- parser information
- authentication
- planning history

---

## Entity Owner

Owner

Backend Service

Vehicles are created, updated and archived by the Administrator.

Vehicles are never created automatically.

---

## Creation

Vehicles are created manually.

Each vehicle should have a unique license plate.

A vehicle should exist before it can be assigned to Trips.

---

## Relationships

One Vehicle

↓

may be assigned to

↓

Many Trips

One Vehicle

↓

may have

↓

Many Maintenance records

One Vehicle

↓

may have

↓

Many VehicleAssignment periods over time

(only one active at a time, linking the Vehicle to one Driver)

---

## Assignment

A Vehicle may be assigned to many Trips.

A Trip may have exactly one Vehicle.

Vehicle assignment is performed manually by the Administrator.

Changing the assigned Vehicle should create a TripHistory record.

---

## Maintenance

Every Vehicle can have multiple Maintenance records.

Maintenance history should remain available permanently.

Maintenance does not prevent historical Trips from being viewed.

Future versions may prevent planning during scheduled maintenance.

---

## Active Status

Vehicles should support an Active flag.

Inactive Vehicles:

- cannot be assigned to new Trips
- remain linked to historical Trips
- remain available in reports

Vehicles should never be physically deleted.

---

## License Plate

The license plate uniquely identifies a Vehicle.

License plates should be unique among active Vehicles.

Changing a license plate should be rare and should preserve historical references.

---

## Display Color

Each Vehicle receives one unique planning color.

This color is used throughout the planning dashboard, including on Trips assigned to the Vehicle.

The color should remain stable over time.

Changing the color affects only the user interface and has no business impact.

---

## Stored Information

The Vehicle entity should contain:

- License Plate
- Display Color
- Description (optional)
- Brand (optional)
- Model (optional)
- Year (optional)
- Active Status
- Notes (optional)

Future technical information may be added without affecting existing functionality.

---

## Business Constraints

A Vehicle must have a unique license plate among active Vehicles.

A Vehicle may have many Trips.

A Vehicle may have many Maintenance records.

A Vehicle may have many VehicleAssignment periods, but only one active at a time.

A Vehicle cannot be assigned to two Trips with overlapping planned time intervals.

Inactive Vehicles cannot be assigned to new Trips.

Vehicles are never physically deleted.

---

## Future Considerations

The Vehicle entity should support future extensions such as:

- Fuel Type
- VIN Number
- Mileage
- Purchase Date
- Insurance Information
- Registration Expiry
- GPS Device
- Tachograph Information
- Fuel Consumption Statistics

---

# 4.9 Trailer

## Purpose

The Trailer entity represents a company trailer (Römork).

Trailers are managed separately from Vehicles.

Unlike Vehicles, Trailers are **not assigned to Trips**.

Their primary purpose is maintenance management and fleet administration.

---

## Responsibilities

The Trailer entity is responsible for:

- trailer identification
- maintenance tracking
- storing trailer information
- availability within the fleet

The Trailer entity must never contain:

- trip assignments
- driver assignments
- pricing information
- parser information

---

## Entity Owner

Owner

Backend Service

Trailers are created and managed manually by the Administrator.

The system never creates Trailers automatically.

---

## Creation

Trailers are added manually through the Settings page.

Each Trailer should have a unique license plate.

---

## Relationships

One Trailer

↓

may have

↓

Many Maintenance records

Trailers have no direct relationship with Trips.

---

## Active Status

Trailers support an Active flag.

Inactive Trailers:

- cannot receive new maintenance planning
- remain visible in historical maintenance records

Trailers should never be physically deleted.

---

## Maintenance

Maintenance is managed through the Maintenance entity.

A Trailer may have unlimited maintenance records.

Maintenance history should always remain available.

---

## Stored Information

The Trailer entity should contain:

- License Plate
- Description (optional)
- Brand (optional)
- Model (optional)
- Year (optional)
- Active Status
- Notes (optional)

---

## Business Constraints

A Trailer must have a unique license plate among active Trailers.

A Trailer may have many Maintenance records.

Trailers are never assigned to Trips.

Trailers are never physically deleted.

---

## Future Considerations

The Trailer entity should support future extensions such as:

- VIN Number
- Registration Information
- Insurance Expiry
- Inspection Dates
- Tire Information
- Axle Configuration
- GPS Tracking

---

# 4.10 Maintenance

## Purpose

The Maintenance entity represents a maintenance event for a Vehicle or Trailer.

Maintenance records allow the Administrator to track the complete maintenance history of the fleet.

Maintenance is independent from planning.

It only records maintenance activities.

---

## Responsibilities

The Maintenance entity is responsible for storing:

- maintenance history
- scheduled maintenance
- maintenance costs
- maintenance status
- maintenance notes

The Maintenance entity must never contain:

- trip information
- driver assignments
- pricing information
- parser information

---

## Entity Owner

Owner

Backend Service

Maintenance records are created and managed manually by the Administrator.

The system never creates Maintenance records automatically.

---

## Supported Assets

A Maintenance record always belongs to exactly one asset.

Supported asset types:

- Vehicle
- Trailer

A Maintenance record can never belong to both.

---

## Relationships

One Vehicle

↓

may have

↓

Many Maintenance records

One Trailer

↓

may have

↓

Many Maintenance records

Every Maintenance record belongs to exactly one asset.

---

## Maintenance Status

Supported statuses:

PLANNED

IN_PROGRESS

COMPLETED

CANCELLED

The status represents the current maintenance lifecycle.

---

## Scheduling

Maintenance may be scheduled in advance.

Future maintenance should remain visible.

Completed maintenance remains available for historical reference.

---

## Stored Information

A Maintenance record should contain:

- Asset Type
- Asset Reference
- Status
- Maintenance Type (optional, free text)
- Maintenance Date
- Description
- Mileage (optional)
- Cost (optional)
- Workshop (optional)
- Next Maintenance Date (optional)
- Next Maintenance Mileage (optional)
- Notes (optional)

Mileage and Next Maintenance Mileage are entered by the Administrator. The system
does not track a vehicle's current mileage, so Mileage records what the odometer read
at that maintenance and nothing more.

## Maintenance Urgency

Only a PLANNED record is outstanding work, and its Maintenance Date is its current
planning:

- planned before today: TE LAAT, by the number of calendar days in between;
- planned for today: VANDAAG;
- planned after today: GEPLAND.

COMPLETED, CANCELLED and IN_PROGRESS records carry no warning. Next Maintenance Date is
not read: on a PLANNED record it is the plan for the cycle after this one.

The Dashboard shows at most five PLANNED records: the late ones from the oldest date,
then today's, then the upcoming ones in date order.

Mileage and Next Maintenance Mileage are administrative. No current mileage exists for a
vehicle, so no kilometre value ever produces a warning or a priority.

---

## Completing Maintenance

Completing does not create a new Maintenance record. The same record is planned again
on the next maintenance date the Administrator chooses and returns to PLANNED, so there
is always exactly one current planning per maintenance cycle.

The cycle that ended is appended to the record's history (Maintenance Completion): the
date it was planned for, the day it was done, the extra information entered, and the
next date chosen. History entries are never changed or removed.

A completion names the planned date of the cycle it completes. A request whose planned
date the record no longer has — a double submit, or a second open screen after the
cycle was already completed — is refused with a conflict and writes nothing, so one
service visit can never be recorded twice.

---

## Maintenance History

Maintenance history should never be removed.

Historical maintenance allows:

- maintenance overview
- cost tracking
- repair history
- warranty tracking

---

## Business Constraints

Every Maintenance record belongs to exactly one asset.

Maintenance records are never reassigned to another asset.

Completed maintenance should never be deleted.

Historical maintenance must always remain available.

---

## Future Considerations

The Maintenance entity should support future extensions such as:

- invoice attachments
- maintenance reminders
- recurring maintenance
- mileage-based maintenance
- inspection reminders
- document uploads
- maintenance categories
- supplier management

---

# 4.11 Vacation

## Purpose

The Vacation entity represents a period during which a Driver is unavailable for planning.

Vacation records prevent Drivers from being assigned to new Trips during the specified period.

Vacation only affects future planning.

Historical Trips remain unchanged.

---

## Responsibilities

The Vacation entity is responsible for:

- storing driver availability
- blocking planning during vacation
- maintaining vacation history

The Vacation entity must never contain:

- trip information
- pricing
- maintenance
- parser information

---

## Entity Owner

Owner

Backend Service

Vacation periods are managed manually by the Administrator.

The system never creates Vacation records automatically.

---

## Relationships

One Driver

↓

may have

↓

Many Vacation periods

Every Vacation period belongs to exactly one Driver.

---

## Vacation Period

A Vacation consists of:

- Start Date
- End Date

The vacation period is inclusive.

The Driver is considered unavailable during the entire period.

---

## Planning Behaviour

When planning Trips:

- Drivers on vacation should not appear in the assignment dropdown.
- Existing Trip assignments remain unchanged.
- Historical Trips are never modified.

The Administrator may still override this restriction if explicitly allowed in future versions.

---

## Stored Information

A Vacation should contain:

- Driver
- Start Date
- End Date
- Reason (optional)
- Notes (optional)

---

## Business Constraints

Every Vacation belongs to exactly one Driver.

Vacation periods should not overlap for the same Driver.

Vacation records should never be physically deleted.

Historical vacation periods remain available for reporting.

---

## Future Considerations

The Vacation entity should support future extensions such as:

- Sick leave
- Public holidays
- Training
- Temporary unavailability
- Half-day absences
- Recurring vacations

---

# 4.12 CustomProperty

## Purpose

The CustomProperty entity represents configurable properties that can be assigned to Trips.

Custom Properties allow the Administrator to dynamically extend Trip behaviour without modifying the application.

Most Custom Properties influence pricing, but they may also be used for filtering, reporting or planning.

Examples:

- TAR
- Flat
- Over Sint-Niklaas

Future properties can be added without requiring code changes.

---

## Responsibilities

The CustomProperty entity is responsible for:

- storing configurable Trip properties
- defining optional pricing values
- allowing dynamic business configuration

The entity must never contain Trip-specific information.

---

## Entity Owner

Owner

Backend Service

Custom Properties are managed through the Settings page.

Only the Administrator may create, modify or deactivate Custom Properties.

---

## Relationships

One CustomProperty

↓

may belong to

↓

Many Trips

One Trip

↓

may contain

↓

Many CustomProperties

This is a many-to-many relationship, implemented through TripCustomProperty.

---

## Assignment

Custom Properties are assigned manually by the Administrator.

One property is also assigned automatically. See "Automatic Flat assignment"
below.

Multiple Custom Properties may be assigned to the same Trip.

Example

Trip

↓

TAR

↓

Flat

↓

Over Sint-Niklaas

---

## Pricing

A Custom Property determines **whether** a charge applies to a Trip.

How much that charge is depends on the kind of property.

### Fixed-price Custom Properties

A fixed-price Custom Property defines its own pricing value.

The Pricing Engine includes this value during price calculation.

The amount is the same for every Trip, independent of the route.

Examples

TAR

Flat

Over Sint-Niklaas

### Route-priced Custom Properties

A Custom Property may instead reference a PricingComponent.

When it does, the property no longer carries its own price.

It determines **only** whether the component applies to a Trip.

The amount comes from the RouteCost configuration for the Trip's route.

Examples

Toll

Tunnel

The Pricing Engine combines the two:

Trip

↓

TripCustomProperty

↓

RouteCost

↓

TripPricingItem

Changing a pricing value does not automatically recalculate historical Trips.

Historical Trips are only recalculated when requested by the Administrator.

---

## Pricing Component Reference

A Custom Property may optionally reference exactly one PricingComponent.

The reference determines how the property is priced and how the resulting
pricing line is classified.

No reference

↓

Fixed price

↓

Classified as the Custom Property component

Reference present

↓

Route price

↓

Classified as the referenced component

A route-priced property therefore appears in the pricing sequence at the
position of its referenced component, not at the position of Custom Properties.

The reference exists so the Pricing Engine never has to recognise a property by
name. Adding a further route-priced property is a configuration change, not a
code change.

---

## Active Status

Every Custom Property supports an Active flag.

Inactive properties:

- cannot be selected for new Trips
- remain visible on historical Trips
- remain available for reporting

---

## Stored Information

A CustomProperty should contain:

- Name
- Description (optional)
- Active Status
- Pricing Component reference (optional)
- Default Price (optional)
- Display Order
- Color (optional)

---

## Business Constraints

Property names should be unique among active properties.

Properties are never physically deleted.

Inactive properties remain linked to historical Trips.

A Trip may contain multiple Custom Properties.

A Custom Property that references a PricingComponent must not define a Default
Price. Its amount comes from the RouteCost configuration, and a value stored
here would never be used.

A PricingComponent may be referenced by at most one active Custom Property.
Otherwise a single component could be assigned to a Trip through two different
properties, and the Pricing Engine would produce two pricing lines for one
charge.

Both constraints apply to active properties. A deactivated property keeps
whatever it held, so historical Trips remain readable.

---

## Future Considerations

The CustomProperty entity should support future extensions such as:

- Categories
- Icons
- Conditional visibility
- Planning-only properties
- Reporting properties
- Customer-specific properties
- Validation rules

---

# 4.13 TripPricing

## Purpose

The TripPricing entity stores the calculated pricing result for a Trip.

It represents the outcome of a pricing calculation performed by the Pricing Engine.

TripPricing contains the pricing summary.

The detailed calculation breakdown is stored in TripPricingItem.

---

## Responsibilities

The TripPricing entity is responsible for:

- storing the calculated total
- storing calculation metadata
- referencing pricing details
- maintaining pricing history

The TripPricing entity must never:

- calculate prices
- contain pricing rules
- contain parser information
- contain planning information

---

## Entity Owner

Owner

Pricing Engine

The Pricing Engine creates and updates TripPricing records.

The Backend may request recalculation.

The Frontend is read-only.

---

## Relationships

One Trip

↓

has zero or one

↓

TripPricing

One TripPricing

↓

contains many

↓

TripPricingItems

---

## Creation

A TripPricing record is created when:

- a Trip reaches CLOSED status
- the Administrator requests a recalculation (Reprocess Pricing) on a CLOSED Trip

A Trip has no TripPricing before it reaches CLOSED status.

---

## Recalculation

The Administrator may request a pricing recalculation.

The Pricing Engine recalculates using:

- current pricing rules
- current fuel percentage
- current custom properties

Recalculation overwrites the existing TripPricing record using the current Settings.

The previous calculated result is not preserved.

Manual planning information is never modified.

---

## Stored Information

TripPricing should contain:

- Total Price
- Currency
- Calculation Timestamp
- Pricing Engine Version
- Pricing Rule Version
- Calculation Status
- Notes (optional)

The calculation breakdown belongs to TripPricingItem.

---

## Calculation Status

Supported statuses:

CALCULATED

FAILED

MANUAL_OVERRIDE

This status reflects the pricing lifecycle.

---

## Business Constraints

A Trip has zero or one TripPricing.

A TripPricing only exists once its Trip has reached CLOSED status.

TripPricing always belongs to one Trip.

TripPricing may contain many TripPricingItems.

Reprocessing pricing overwrites the existing TripPricing; no historical version is retained.

---

## Future Considerations

The TripPricing entity should support future extensions such as:

- multiple currencies
- VAT calculations
- customer discounts
- invoice references
- manual adjustments
- pricing history (versioned recalculation)
- approval workflow

---

# 4.14 TripPricingItem

## Purpose

The TripPricingItem entity represents a single pricing component of a TripPricing calculation.

Instead of storing pricing in multiple database columns, every pricing component is stored as an individual Pricing Item.

This makes the Pricing Engine completely extensible.

New pricing rules can be introduced without requiring database changes.

---

## Responsibilities

The TripPricingItem entity is responsible for storing:

- individual pricing components
- calculation order
- calculation result
- pricing metadata
- optional references to business entities

The entity does not perform calculations.

Calculations are performed exclusively by the Pricing Engine.

---

## Entity Owner

Owner

Pricing Engine

Only the Pricing Engine may create or update TripPricingItems.

The Administrator may manually override values in future versions if allowed.

---

## Relationships

One TripPricing

↓

contains

↓

Many TripPricingItems

Every TripPricingItem belongs to exactly one TripPricing.

Every TripPricingItem references exactly one PricingComponent.

A TripPricingItem may optionally additionally reference:

- CustomProperty
- PricingRule (future)

---

## Pricing Type

Each TripPricingItem is classified through its referenced PricingComponent.

There is no independent Type field on TripPricingItem.

PricingComponent is the single source of truth for what kind of pricing item a TripPricingItem represents.

Additional pricing types may be introduced by adding new PricingComponent records, without changing the database structure.

---

## Stored Information

A TripPricingItem should contain:

- PricingComponent reference
- Description
- Amount
- Currency
- Calculation Order
- Quantity (optional)
- Unit Price (optional)
- Reference Entity (optional)
- Notes (optional)

---

## Calculation Order

Pricing items should preserve the order in which they were calculated.

Example

1 Base Tariff

2 Fuel

3 Waiting Time

4 Custom Properties

5 Manual Adjustment

This improves transparency and debugging.

---

## Reference Entity

A PricingItem may optionally reference another business entity in addition to its PricingComponent, to explain exactly why it exists.

Example

PricingComponent: CUSTOM_PROPERTY

↓

Reference Entity: TAR

or

PricingComponent: CUSTOM_PROPERTY

↓

Reference Entity: Flat

---

## Manual Adjustments

Future versions may allow manual pricing adjustments.

These should be stored as independent PricingItems.

Example

PricingComponent

MANUAL_ADJUSTMENT

Description

Extra Ferry Cost

Amount

€45

This preserves the complete pricing history.

---

## Business Constraints

Every TripPricingItem belongs to exactly one TripPricing.

TripPricingItems are ordered.

Amounts may be positive or negative.

PricingItems are never shared between Trips.

Historical PricingItems should never be removed.

---

## Future Considerations

TripPricingItem should support future extensions such as:

- VAT
- Customer Discounts
- Country Surcharges
- Weekend Surcharges
- Night Surcharges
- CO₂ Charges
- Toll Calculations
- Automatic Route Pricing
- Currency Conversion

---

# 4.15 CalendarEvent

## Purpose

The CalendarEvent entity represents an event in the Administrator's personal planning calendar.

Calendar events are completely independent from transport Trips.

The calendar is intended for internal planning, reminders and appointments.

Calendar events never affect transport planning.

---

## Responsibilities

The CalendarEvent entity is responsible for storing:

- appointments
- reminders
- meetings
- personal planning
- internal events

The entity must never contain Trip information.

---

## Entity Owner

Owner

Backend Service

Calendar Events are created, modified and deleted manually by the Administrator.

---

## Relationships

CalendarEvent has no direct relationship with Trips.

Calendar Events are standalone records.

Future versions may optionally reference a Trip.

---

## Event Types

Suggested event types:

MEETING

REMINDER

PERSONAL

MAINTENANCE

OTHER

Additional event types may be introduced in future versions.

---

## Scheduling

Every Calendar Event contains:

- Start Date
- Start Time
- End Date (optional)
- End Time (optional)

Events may span multiple days.

---

## Stored Information

A CalendarEvent should contain:

- Title
- Description (optional)
- Event Type
- Start Date
- Start Time
- End Date (optional)
- End Time (optional)
- Color (optional)

---

## Business Constraints

Calendar Events are independent from Trips.

Deleting a Calendar Event never affects business data.

Calendar Events may overlap.

---

## The Agenda (Week View)

The Agenda shows and edits Calendar Events a week at a time, Monday to Sunday.

- An Agenda item lies within one day, between 06:00 and 23:00. It is stored as a
  single-day event: Start Date, Start Time and End Time, with no End Date.
- The title is required. The end is optional when creating: without one, the item lasts
  exactly one hour. The end must be after the start.
- Editing changes the title, the day, the start and the end; a new day moves the whole
  item.
- Items have no status. An item is planned until it is changed or deleted; deleting
  removes it.
- The Agenda has no event types yet; every item is stored with Event Type OTHER.
- Overlapping items are allowed and are shown side by side; items on different days
  never affect each other.
- The Agenda is read a range of days at a time, at most seven: the calendar asks for its
  week, and the Dashboard's "Agenda vandaag" asks for today to today — one query, one
  dataset.
- Dates and times are wall-clock values without a timezone, like a Trip's planning date
  and times.

---

## Future Considerations

The CalendarEvent entity should support future extensions such as:

- recurring events
- notifications
- reminders
- attachments
- Trip references
- Outlook synchronization
- Google Calendar synchronization

---

# 4.16 Note

## Purpose

The Note entity represents a free-form note created by the Administrator.

Notes are intended for personal use and internal administration.

They are independent from Trips and Calendar Events.

---

## Responsibilities

The Note entity is responsible for storing:

- free-form text
- reminders
- internal information

Notes do not affect any business logic.

---

## Entity Owner

Owner

Backend Service

Notes are created, modified and deleted manually by the Administrator.

---

## Relationships

Notes are standalone entities.

They currently have no relationship with Trips or other business entities.

Future versions may optionally allow Notes to reference:

- Trips
- Drivers
- Vehicles
- Maintenance

---

## Stored Information

A Note is its text:

- Content — plain text, line breaks kept, never empty
- Created At
- Updated At

A Note has no title, colour, category, tag, priority, deadline or status. (The title and
colour columns the first model had were removed: a note is its text.)

---

## Business Constraints

Notes are independent.

Deleting a Note has no impact on other entities.

The database stores a note of any length; the API accepts up to 50,000 characters per
note, which bounds what a single request can store.

Text that is empty or consists only of whitespace is refused; surrounding whitespace is
removed before saving.

The Notes page lists every note, the most recently changed first. Adding, changing and
deleting — after a confirmation — are the whole of the functionality.

---

## Future Considerations

The Note entity should support future extensions such as:

- attachments
- markdown formatting
- reminders
- pinned notes
- linked business entities

---

# 4.17 Setting

## Purpose

The Setting entity stores all configurable application settings.

The system should be fully configurable without requiring code changes.

Settings are organized into logical categories.

New settings should be introduced by inserting new records instead of modifying the database schema.

---

## Responsibilities

The Setting entity is responsible for storing:

- application configuration
- planning configuration
- pricing configuration
- parser configuration
- import configuration
- export configuration
- feature toggles

Settings are global for the application.

---

## Entity Owner

Owner

Backend Service

Settings are managed manually through the Administrator Settings page.

The Pricing Engine, Import Service, Parser Service and Backend read settings when needed.

---

## Relationships

Settings are standalone entities.

They are referenced by application services but are not directly linked to Trips.

---

## Categories

Every Setting belongs to exactly one category.

Suggested categories include:

GENERAL

PLANNING

PRICING

IMPORT

EXPORT

PARSER

NOTIFICATION

WHATSAPP

Additional categories may be added without changing the database structure.

---

## Value Types

Every Setting has a value type.

Supported types:

STRING

INTEGER

DECIMAL

BOOLEAN

DATE

JSON

This allows the application to validate values correctly.

---

## Stored Information

A Setting should contain:

- Category
- Key
- Value
- Value Type
- Description
- Default Value (optional)
- Active Status

---

## Examples

Examples of Settings include:

Fuel Percentage

Waiting Time Hourly Price

Default Planning View

IMAP Folder

Export Company Name

Parser Confidence Threshold

WhatsApp Enabled

Night Mode Default

Supported Languages

---

## Business Constraints

Every Setting key must be unique within its category.

Inactive Settings are ignored by the application.

Settings should never be physically deleted.

Changing a Setting should not automatically modify historical business data.

---

## Future Considerations

The Setting entity should support future extensions such as:

- encrypted values
- validation rules
- environment overrides
- tenant-specific settings
- version history
- audit logging

---

---

# 4.18 RoutePricing

## Purpose

The RoutePricing entity defines the configured base transport price for a specific route.

Every Base Price comes from it: route-based pricing is the only pricing (November 2026).

The entity allows the Administrator to maintain transport prices without modifying application code.

Every route price is configurable through the application.

---

## Responsibilities

The RoutePricing entity is responsible for:

- storing base prices for routes
- supporting route-based pricing
- allowing pricing maintenance through Settings
- providing pricing information to the Pricing Engine

The entity must never contain calculated pricing.

---

## Entity Owner

Owner

Backend Service

Route Pricing records are created and maintained by the Administrator.

The Pricing Engine only reads Route Pricing.

---

## Relationships

One RoutePricing may be used by many Trips.

Trips do not reference RoutePricing directly.

The Pricing Engine selects the correct RoutePricing during calculation.

---

## Route Definition

A RoutePricing represents one transport route.

A route is typically defined using:

- Departure Location
- Destination Location

Future versions may additionally support:

- Customer
- Terminal
- Country
- Region
- Container Type

---

## Stored Information

A RoutePricing should contain:

- Route Name
- Departure
- Destination
- Base Price
- Toll and Tunnel — amounts per route, stored as RouteCosts (owned by the leg for
  a Combination). The former `kilometres` column is kept unused; see
  pricing_rules.md, "History".
- For a Combination: Over ST — its own Tarief, Toll and Tunnel on the group
  (charged on the leg whose planningDate is later than its partner's).
- Combination Group and Leg Position — the discriminator described below.
  Both are absent for an ordinary route.
- Notes (optional)

There is no Active Status. A route price exists or it is deleted: the flag gave
the configuration screen a second state it had no use for, and produced a route
that looked configured while charging nothing. Deleting one changes no stored
pricing, because a snapshot keeps the amounts it was priced with.

---

## Two Kinds of Configured Route

A RoutePricing is one of two kinds:

- **an ordinary route** — a road configured on its own;
- **a Combination leg** — one of the two legs of a CombinationRouteGroup.

A road may be configured **both** ways at once. That is not a duplicate: the two
are read in different pricing contexts and neither overwrites the other. Which
context a Trip prices against is decided by the rule that already existed —
whether the Trip is a leg of a genuine Combination — and is documented in
`pricing_rules.md`.

> A CombinationRouteGroup is route **configuration**. It is not a TripGroup: a
> TripGroup is two real Trips an operator put together and it decides the €50
> Backload, while this decides what a route COSTS. Neither reads the other.

---

## Business Constraints

A road may hold at most one ordinary RoutePricing and at most one Combination leg.
Pricing selects a row by its road within one context, so a second row in the same
context would make the choice arbitrary.

Historical Trip pricing must never change automatically after RoutePricing modifications.

---

## Future Considerations

RoutePricing should support future extensions such as:

- Customer-specific prices
- Seasonal pricing
- Effective dates

---

# 4.18.1 CombinationRouteGroup

## Purpose

The identity of one Combination route configuration: the parent of exactly two
RoutePricing legs — an outbound and a return, each with its own Tarief, distance
and tunnel, because the two legitimately cost different amounts.

## Why the group is an entity

"Both legs or neither" cannot otherwise be expressed. Legs pointing at each
other, or a shared text key, would both permit a half-configured Combination to
exist — and a Combination with one leg prices one direction while silently
charging nothing for the other.

## Relationships

One CombinationRouteGroup has exactly two RoutePricing legs.

It references no Trip, no TripGroup and no pricing snapshot, and nothing
references it but its legs.

## Business Constraints

Exactly two legs. The database refuses a **third** on its own — only two leg
positions exist and each is unique within its group — while the lower bound is
enforced by the service, which writes the group and both legs in one transaction:
no constraint can require a row to have a sibling.

The two legs must describe different roads.

Removing a CombinationRouteGroup removes both legs and each leg's own route costs.
A single leg cannot be removed on its own.

Historical Trip pricing is untouched by any of it.
- Distance overrides
- Container-type pricing
- Weekend pricing

---

---

# 4.19 PricingComponent

## Purpose

The PricingComponent entity defines the available pricing components used by the Pricing Engine.

Pricing Components describe *what* can contribute to the total Trip price.

The Pricing Engine should never rely on hardcoded pricing component names.

Instead, it reads Pricing Components from the database.

---

## Responsibilities

The PricingComponent entity is responsible for:

- defining available pricing components
- controlling display order
- providing reusable pricing definitions
- supporting reporting and exports

PricingComponent does not store calculated values.

---

## Entity Owner

Owner

Backend Service

Pricing Components are managed by the Administrator.

The Pricing Engine uses them during calculation.

---

## Relationships

One PricingComponent may be referenced by many TripPricingItems.

Every TripPricingItem references exactly one PricingComponent.

---

## Examples

Examples include:

- Base Price
- Fuel Surcharge
- Combination
- Waiting Time
- Toll
- Tunnel
- Custom Property
- Manual Adjustment

Future pricing components may be added without modifying application code.

---

## Stored Information

A PricingComponent should contain:

- Code
- Name
- Description
- Display Order
- Active Status

---

## Business Constraints

Pricing Component codes should be unique among active Pricing Components.

Inactive Pricing Components cannot be used for new calculations.

Historical pricing remains unchanged.

---

## Future Considerations

PricingComponent should support future extensions such as:

- Categories
- Icons
- Reporting Groups
- Export Labels
- Localization

---

# 4.20 VehicleAssignment

## Purpose

The VehicleAssignment entity represents the historized relationship between a Driver and a Vehicle.

It records which Driver operates which Vehicle (license plate) over time.

VehicleAssignment exists so that the Driver of a historical Trip can always be resolved correctly, even after a Vehicle is later reassigned to a different Driver.

---

## Responsibilities

The VehicleAssignment entity is responsible for:

- linking one Driver to one Vehicle for a specific period
- preserving historical Driver/Vehicle pairings
- providing the default Driver for a Trip through its assigned Vehicle

The VehicleAssignment entity must never contain:

- trip information
- pricing information
- parser information

---

## Entity Owner

Owner

Backend Service

VehicleAssignment records are created and maintained manually by the Administrator.

The system never creates VehicleAssignment records automatically.

---

## Creation

A VehicleAssignment is created when the Administrator links a Driver to a Vehicle.

The assignment starts on a Valid From date.

The assignment remains active until a Valid To date is set, typically when the Vehicle is reassigned to another Driver.

---

## Relationships

One Vehicle

↓

may have

↓

Many VehicleAssignment records over time

One Driver

↓

may have

↓

Many VehicleAssignment records over time

Only one VehicleAssignment per Vehicle may be active (no Valid To date) at any point in time.

---

## Resolving a Trip's Driver

The Driver of a Trip is resolved by finding the VehicleAssignment for the Trip's assigned Vehicle where the Trip's Planning Date falls within the Valid From and Valid To period.

If the Trip defines a direct Driver override, the override takes precedence instead.

---

## Stored Information

A VehicleAssignment should contain:

- Vehicle
- Driver
- Valid From
- Valid To (optional, empty while active)
- Notes (optional)

---

## Business Constraints

Every VehicleAssignment belongs to exactly one Vehicle and exactly one Driver.

VehicleAssignment periods for the same Vehicle must not overlap.

VehicleAssignment records are never physically deleted.

Ending an assignment (setting Valid To) never changes the Driver already resolved for historical Trips.

---

## Future Considerations

The VehicleAssignment entity should support future extensions such as:

- multiple simultaneous drivers per Vehicle (team driving)
- assignment reason
- assignment approval workflow

---

# 4.21 TripCustomProperty

## Purpose

The TripCustomProperty entity represents the assignment of one CustomProperty to one Trip.

It implements the many-to-many relationship between Trip and CustomProperty.

---

## Responsibilities

The TripCustomProperty entity is responsible for:

- linking a Trip to a CustomProperty
- allowing a Trip to carry multiple Custom Properties
- allowing a CustomProperty to be reused across many Trips

The TripCustomProperty entity must never contain:

- pricing calculations
- parser information
- planning information

---

## Entity Owner

Owner

Backend Service

Custom Property assignments are managed manually by the Administrator through the Trip.

The Parser Service never creates TripCustomProperty records directly.

---

## Creation

A TripCustomProperty record is created when the Administrator assigns a Custom Property to a Trip.

A TripCustomProperty record is removed when the Administrator removes a Custom Property from a Trip.

A record is also created and removed by the automatic Flat rule described below.

---

## Automatic Flat assignment

A Trip whose containerType is 20FL, 40FL or 45OS — exactly these three
(owner, 22 October 2026) — must carry the Custom Property named Flat. Every
other type, 20ST, 40OS and 45FL included, never receives it automatically.
An automatic Flat a Trip received under the earlier, wider list is left
standing: no migration withdraws it and no price changes. It goes only when the
rule runs again for that Trip (a document revising it), and, no longer
required, an operator may remove it. A manual Flat is never withdrawn.

The comparison trims surrounding whitespace and ignores capitalisation. It is an
exact match on the code: 20FLX, 40FLX, 45OSX and 45PH require nothing.

Trips that already existed when a container type was added receive the same
automatic assignment through a one-time migration
(`20260913140000_backfill_automatic_flat`). Their stored pricing snapshots are
not changed by it: an OPEN Trip is priced with Flat when it closes, and a CLOSED
Trip when it is priced again.

The rule is applied by the Backend on every path that writes a Trip:

- manual Trip creation
- NEW PDF import
- an UPDATE PDF that creates a Trip
- an UPDATE PDF that changes the containerType

The property is resolved by NAME through the Custom Property configuration. No
identifier and no price is held in the source. Its amount continues to come from
CustomProperty.defaultPrice, read by the Pricing Engine at calculation time, and
the Pricing Engine is unchanged: an automatically assigned property is priced
exactly like a manually assigned one.

The assignment is written inside the same transaction as the Trip. A Trip whose
containerType requires Flat is never stored without it; if no active property is
configured under that name, the whole operation is refused.

---

## Manual and automatic assignments

TripCustomProperty.isAutomatic records where an assignment came from.

- true: a domain rule assigned it. Only such an assignment may be withdrawn
  automatically, which happens when the containerType stops requiring it.
- false: a person assigned it. A manual assignment is never withdrawn
  automatically and is never converted into an automatic one, even when a rule
  would have assigned the same property.

An assignment made through the API is always manual.

Because the pair (tripId, customPropertyId) is unique, a Trip carries at most one
Flat assignment. When a manual Flat already exists on a Trip that becomes a flat
rack, it satisfies the rule as it stands and is left manual.

While the containerType requires Flat, the assignment cannot be removed — by the
rule or by the Administrator. Removal is refused by the Backend and the removal
action is not offered in the interface. Changing the containerType is what
releases it.

---

## Relationships

One Trip

↓

may have

↓

Many TripCustomProperty records

One CustomProperty

↓

may have

↓

Many TripCustomProperty records

Every TripCustomProperty belongs to exactly one Trip and exactly one CustomProperty.

---

## Pricing

The Pricing Engine reads the Trip's TripCustomProperty records to determine which Custom Properties to include during calculation.

The pricing value used at calculation time is read from the referenced CustomProperty's current configuration.

Once calculated, the resulting amount is stored independently inside TripPricingItem and no longer depends on TripCustomProperty or CustomProperty.

---

## Stored Information

A TripCustomProperty should contain:

- Trip
- CustomProperty
- Added Timestamp

---

## Business Constraints

Every TripCustomProperty belongs to exactly one Trip and exactly one CustomProperty.

The same CustomProperty should not be assigned twice to the same Trip.

Adding or removing a TripCustomProperty should create a TripHistory record.

---

## Future Considerations

The TripCustomProperty entity should support future extensions such as:

- a Trip-specific price override
- assignment notes

---

# 5. Entity Relationships

This chapter defines the relationships between all business entities.

It serves as the foundation for the PostgreSQL schema, Prisma models and Backend domain model.

Every relationship should be implemented exactly as defined here.

---

# Trip Relationships

## Trip → TripGroup

Relationship

Many-to-One

A Trip may belong to zero or one TripGroup.

A TripGroup contains one or more Trips.

Deleting a TripGroup never deletes Trips.

Removing a Trip from a group only removes the relationship.

---

## Trip → Driver

Relationship

Derived, with optional override

A Trip's Driver is resolved from the active VehicleAssignment of its assigned Vehicle, on the Trip's Planning Date.

A Trip may optionally define a direct Driver override, which takes precedence for that Trip only.

Changing the Driver override should create a TripHistory record.

---

## Trip → Vehicle

Relationship

Many-to-One

A Trip may have zero or one assigned Vehicle.

A Vehicle may be assigned to many Trips, as long as their planned time intervals do not overlap.

Historical assignments should never change.

---

## Trip → PdfDocument

Relationship

Many-to-One

Every Trip originates from exactly one PdfDocument.

A PdfDocument may generate one or multiple Trips.

Trips may never exist without a PdfDocument.

---

## Trip → TripPricing

Relationship

One-to-Zero-or-One

A Trip has at most one active TripPricing, which only exists once the Trip reaches CLOSED status.

TripPricing cannot exist without a Trip.

---

## Trip → TripHistory

Relationship

One-to-Many

A Trip may have many TripHistory records.

History records are immutable.

---

## Trip → CustomProperty

Relationship

Many-to-Many

Implemented through:

TripCustomProperty

Trips may contain multiple Custom Properties.

Custom Properties may belong to multiple Trips.

---

# Driver Relationships

## Driver → Vacation

Relationship

One-to-Many

Drivers may have multiple Vacation periods.

Vacation records never affect historical Trips.

---

## Driver → Vehicle (through VehicleAssignment)

Relationship

Many-to-Many, historized

A Driver may be linked to many Vehicles over time, through VehicleAssignment.

A Vehicle may be linked to many Drivers over time, through VehicleAssignment.

Only one VehicleAssignment per Vehicle may be active at any point in time.

Historical Trips resolve their Driver using the VehicleAssignment valid at the Trip's Planning Date.

---

# Vehicle Relationships

## Vehicle → Maintenance

Relationship

One-to-Many

Vehicles may have multiple Maintenance records.

Maintenance records remain permanently available.

---

## Vehicle → VehicleAssignment

Relationship

One-to-Many, historized

A Vehicle may have multiple VehicleAssignment records over time.

Only one VehicleAssignment per Vehicle may be active (no Valid To date) at any point in time.

---

# Trailer Relationships

## Trailer → Maintenance

Relationship

One-to-Many

Trailers may have multiple Maintenance records.

Maintenance records are never shared.

---

# PdfDocument Relationships

## PdfDocument → ImportedEmail

Relationship

Many-to-One (optional)

A PdfDocument may optionally belong to one ImportedEmail.

When present, one ImportedEmail contains exactly one PdfDocument.

A PdfDocument without an ImportedEmail originates from a manual upload or another supported import source.

---

## PdfDocument → ParserRun

Relationship

One-to-Many

Each parser execution creates a ParserRun.

A PdfDocument may therefore have multiple ParserRuns.

---

# TripPricing Relationships

## TripPricing → TripPricingItem

Relationship

One-to-Many

A TripPricing consists of multiple pricing items.

Pricing items together determine the total Trip price.

---

# CustomProperty Relationships

## CustomProperty → Trip

Relationship

Many-to-Many

Implemented through:

TripCustomProperty

Custom Properties are reusable.

---

# Maintenance Relationships

Maintenance belongs to exactly one asset.

Supported asset types:

Vehicle

Trailer

A Maintenance record can never belong to both.

---

# Calendar Relationships

CalendarEvent is independent.

Calendar Events currently have no mandatory relationships.

Future versions may reference Trips.

---

# Note Relationships

Notes are independent.

Future versions may optionally reference business entities.

---

# Setting Relationships

Settings are global.

They are read by application services.

Settings never belong directly to Trips.

---

# Referential Integrity

The following rules apply to all relationships.

Trips may never exist without:

- PdfDocument

PdfDocument may optionally exist without an ImportedEmail.

TripPricing may never exist without a Trip.

TripPricing may only exist once the Trip has reached CLOSED status.

TripPricingItems may never exist without TripPricing.

Vacation may never exist without Driver.

VehicleAssignment may never exist without a Vehicle and a Driver.

Maintenance may never exist without an Asset.

ParserRun may never exist without PdfDocument.

TripHistory may never exist without Trip.

TripCustomProperty may never exist without a Trip and a CustomProperty.

CustomProperty may exist without being assigned.

Settings are always independent.

---

# Deletion Strategy

Business entities should almost never be physically deleted.

Inactive records should remain available for historical reporting.

Historical relationships should remain intact.

Physical deletion should only occur for temporary system data if explicitly allowed.

---

# Future Relationships

The model should remain compatible with future integrations such as:

- WhatsApp
- OCR
- GPS Tracking
- Customer Portal
- Driver Mobile App
- Route Optimization
- Invoice Generation
- Accounting Integration

---

# 6. Database Constraints

This chapter defines all business constraints that must be enforced by the database and backend services.

These constraints ensure data integrity and prevent invalid business states.

Business constraints should be enforced as early as possible.

Whenever possible, constraints should be implemented at database level.

More complex rules should be implemented by the Backend.

---

# Trip Constraints

A Trip:

- must always belong to exactly one PdfDocument.
- may belong to a PdfDocument that has zero or one ImportedEmail.
- must always have one Status.
- must always have one Planning Date.
- may belong to zero or one TripGroup.
- has a Driver derived from its Vehicle's active VehicleAssignment, unless overridden directly on the Trip.
- may have zero or one Vehicle.
- may have zero or one TripPricing, which only exists once the Trip is CLOSED.
- may have zero or one Container Number.
- may have many History records.
- may have many Custom Properties.

Trips are never physically deleted.

DELETED Trips remain available for historical reporting and may be restored.

---

# Combination Constraints

A Combination consists of exactly two Trips.

Both Trips belong to the same TripGroup.

Both Trips originate from the same PdfDocument.

Each Trip keeps its OWN Booking Number.

The real transport orders give the two legs different numbers — for example
DUBANR2598395 for the Delivery and ANRBEL2603249 for the Collection — so the
TripGroup is what links them, never a shared Booking Number.

Booking Number uniqueness therefore applies to each Trip independently, with no
exception for a Combination.

Container Numbers may differ.

Trips inside a Combination remain completely independent.

The following fields may differ:

- Planning Date
- Driver
- Vehicle
- Status
- Waiting Time
- Pricing
- Completion Time

Removing a Trip from a Combination never deletes the other Trip.

---

# Driver Constraints

Drivers:

- are created manually.
- are never created automatically.
- are never physically deleted.

Inactive Drivers:

- cannot receive new Trips.
- remain linked to historical Trips.

Drivers may have multiple Vacation periods.

Vacation periods may not overlap.

A Driver may have multiple VehicleAssignment periods over time.

VehicleAssignment periods for the same Vehicle may not overlap.

---

# Vehicle Constraints

Vehicles:

- are created manually.
- are never physically deleted.
- must have a unique License Plate among active Vehicles.

Inactive Vehicles:

- cannot receive new Trips.

Historical Trips always preserve the original Vehicle.

A Vehicle cannot be assigned to two Trips with overlapping planned time intervals.

---

# Trailer Constraints

Trailers:

- are created manually.
- are never assigned to Trips.
- are only used for Maintenance.

License Plates must be unique among active Trailers.

---

# Maintenance Constraints

Every Maintenance record belongs to exactly one asset.

Supported assets:

- Vehicle
- Trailer

Maintenance records are immutable after completion.

Maintenance history is never removed.

---

# Pricing Constraints

A Trip has zero or one TripPricing.

A TripPricing only exists once the Trip reaches CLOSED status.

TripPricing contains one or more TripPricingItems.

The Total Price equals the sum of all active PricingItems.

Reprocessing pricing overwrites the existing TripPricing using current Settings.

Reprocessing pricing does not preserve the previous calculated result.

---

# Parser Constraints

Every Parser execution creates one ParserRun.

ParserRuns are immutable.

ParserRuns are never deleted.

ParserRuns never modify manual Trip fields.

---

# Manual Override Constraints

The following fields always take priority over parser updates:

- Planning Date
- Driver Override
- Vehicle
- Waiting Time
- Distance
- Container Number
- Custom Properties
- Internal Notes

Parser updates may only modify parser-controlled fields.

Parser Metadata is parser-controlled and is replaced on every reprocessing.

---

# PDF Constraints

Every PdfDocument:

- may belong to zero or one ImportedEmail.
- may generate one or more Trips.

The original PDF is never modified.

The original PDF is never replaced.

---

# Imported Email Constraints

Only emails with the following subject prefixes are processed:

- NEW:
- UPDATE:
- CANCEL:

Every processed email must contain exactly one PDF.

Duplicate emails must not create duplicate Trips.

Message-ID must be unique.

---

# Soft Delete Constraints

The following entities should support soft delete:

- Trip
- Driver
- Vehicle
- Trailer
- CustomProperty
- RoutePricing
- PricingComponent

Soft deleted entities:

- remain in the database
- remain visible in historical data
- cannot be selected for new operations

Uniqueness constraints on these entities (License Plate, Property Name, Route, Component Code) apply only among active records, allowing the same value to be reused after deactivation.

---

# Audit Constraints

The following actions must create a TripHistory record:

- Driver changed
- Vehicle changed
- Planning Date changed
- Status changed
- Waiting Time changed
- Container Number entered
- Container Number modified
- Custom Property added
- Custom Property removed
- Trip reopened
- Trip cancelled
- Trip restored

---

# Future Compatibility

The database must remain compatible with future features such as:

- Multiple Companies
- Multiple Customers
- GPS Tracking
- WhatsApp Integration
- OCR
- Driver Mobile Application
- Route Optimization
- Invoice Generation
- Accounting Integration


---

# 4.22 RouteCost

## Purpose

The RouteCost entity defines the monetary amount of a route-dependent Pricing
Component for one transport route.

Some charges are not fixed. Their amount depends on the route a Trip takes.

Toll and Tunnel costs are the first examples: whether they apply is a property
of the Trip, but how much they cost is a property of the route.

RouteCost holds that amount.

---

## Responsibilities

The RouteCost entity is responsible for:

- storing route-dependent amounts per Pricing Component
- allowing route costs to be maintained without code changes
- providing amounts to the Pricing Engine

The entity must never contain:

- calculated pricing
- Trip information
- applicability rules

Whether a component applies to a Trip is decided by TripCustomProperty, never
by RouteCost.

---

## Entity Owner

Owner

Backend Service

RouteCost records are created and maintained by the Administrator.

The Pricing Engine only reads RouteCost.

---

## Relationship with RoutePricing

A RouteCost belongs either to a **road** or to one **configured route**.

By default it belongs to the road, independently of RoutePricing. RoutePricing
supplies the base transport price; a toll belongs to the road it is paid on.
(This separation dates from when a distance-based Pricing Strategy existed; it
was retired in November 2026 and every price now comes from a route, but the
road-keyed costs are unchanged.)

Such a RouteCost therefore identifies its route by departure and destination in
its own right, exactly as RoutePricing does, without referencing it. A road may
have a RouteCost without having a RoutePricing, and the reverse.

The exception is a **Combination leg**, which OWNS its route costs. A leg may run
the very road an ordinary route also covers, priced differently, so "the tunnel of
that road" stopped being a single answer: the leg's cost names the leg it was
configured for, and editing it cannot reach the ordinary route's. Such a cost is
read only through its leg, and goes when the leg does — it describes that leg and
nothing else.

No cost recorded before Combination routes existed was converted. Every one of
them belongs to the road and behaves exactly as it did.

---

## Route Definition

A RouteCost applies to one route, defined as:

- Departure Location
- Destination Location

The departure is the Trip's Terminal and the destination is the Trip's
Destination City, resolved the same way for every Pricing Strategy.

Future versions may extend the route definition in the same directions as
RoutePricing.

---

## Relationships

One RouteCost

↓

belongs to

↓

Exactly one PricingComponent

One PricingComponent

↓

may have

↓

Many RouteCosts, one per route

Trips do not reference RouteCost directly.

The Pricing Engine selects the correct RouteCost during calculation.

---

## Stored Information

A RouteCost should contain:

- Departure
- Destination
- Pricing Component
- Amount
- Active Status
- Notes (optional)

---

## Missing Configuration

A Trip may have a route-priced Custom Property assigned while no RouteCost is
configured for its route.

This is missing configuration, not a charge of zero.

The Pricing Engine must fail the calculation with a domain exception. It must
never skip the line silently and never price it as zero: the Administrator
explicitly stated the charge applies, and producing a Trip price without it
would understate the total with no visible cause.

The same applies when a Trip has no resolvable route at all.

---

## Business Constraints

A route is unique per Pricing Component among active RouteCost records.

Amounts are never negative, because negative pricing is not supported.

Only active RouteCost records may be used for new calculations.

Historical Trip pricing must never change automatically after a RouteCost is
modified.

RouteCost records are never physically deleted.

---

## Future Considerations

The RouteCost entity should support future extensions such as:

- Effective dates
- Customer-specific route costs
- Container-type dependent costs
- Vehicle-type dependent costs
- Additional route-dependent components
