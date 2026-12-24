# UI Guidelines

## Purpose

This document defines the design principles and user interface guidelines for the Transport Management System (TMS).

Every screen, component and interaction should follow these guidelines.

The goal is to create a modern, professional, consistent and maintainable enterprise application.

These guidelines should remain valid throughout the lifetime of the project.

---

# Design Philosophy

The application is intended to be used for several hours every day by planners and administrators.

Therefore the UI must prioritize:

- Productivity
- Clarity
- Speed
- Consistency
- Reliability

The interface should never distract the user.

The software should feel similar to modern enterprise applications such as:

- Linear
- GitHub
- Stripe Dashboard
- Notion
- Vercel Dashboard
- Grafana

Avoid flashy designs.

Avoid unnecessary animations.

Avoid unnecessary colors.

Whitespace is preferred over visual clutter.

---

# General Principles

Always prefer:

- consistency
- simplicity
- readability
- accessibility
- responsiveness

Avoid:

- crowded layouts
- inconsistent spacing
- inconsistent buttons
- inconsistent tables
- different component styles
- duplicated UI patterns

Every screen should feel like it belongs to the same application.

---

# Desktop First

This application is designed for desktop use.

Primary target resolutions:

- 1920x1080
- 2560x1440
- 3440x1440

The desktop experience always has priority.

---

# Tablet Support

The application must also support tablets.

Supported:

- Landscape
- Portrait

The application should remain fully usable on tablets.

Layouts may adapt where necessary.

---

# Mobile Phones

Phone support is NOT required.

The application does not need to be optimized for mobile phones.

---

# Internationalization

The application must support multiple languages.

Initially:

- Dutch
- Turkish

Future languages should be easy to add.

No visible text may be hardcoded.

Always use the translation system.

Examples:

Buttons

Labels

Errors

Notifications

Dialogs

Tables

Sidebar

Menus

Everything must be translatable.

---

# Theme

The application must support:

- Light Mode
- Dark Mode

Both themes should provide an excellent user experience.

No component may only support one theme.

The selected theme should persist between sessions.

---

# Typography

Use one font throughout the application.

Preferred font:

Inter

Fallback:

system-ui

Arial

sans-serif

Typography should remain consistent.

Avoid decorative fonts.

---

# Visual Hierarchy

Every page should have:

Page Title

↓

Description

↓

Primary Actions

↓

Filters

↓

Content

↓

Secondary Actions

The user should immediately understand where to focus.

---

# Layout

Every page should use the same spacing system.

Do not create custom layouts unless necessary.

Pages should align consistently.

---

# White Space

Use generous whitespace.

Whitespace improves readability.

Avoid squeezing too much information onto one screen.

---

# Sidebar

The sidebar is always located on the left.

The sidebar should remain consistent across the application.

Suggested navigation:

Dashboard

Planning

Trips

Fleet

Maintenance

Calendar

Notes

Settings

Logout

Icons should accompany every navigation item.

---

# Header

Every page should contain:

Page title

Optional description

Search

Language selector

Theme toggle

User menu

---

# Cards

Cards should be used to group related information.

Cards should remain visually lightweight.

Cards should never feel heavy or crowded.

Avoid excessive shadows.

---

# Row Actions

A row's actions are DIRECT controls, never a dropdown.

An action an operator performs many times a day must not cost an open, a read
and a click.

The lifecycle action follows from the status and there is at most one:

Open → Afwerken

Geannuleerd → Openen

Afgewerkt → none. It is terminal.

Verwijderd → none. It returns only through restoration.

A row never offers an action the backend would refuse.

In the Ritten list the row actions are compact icon buttons, each in its
action's own colour: a tick for Afwerken, an arrow turning back for Heropenen, a
cross for Verwijderen and an arrow to the upper right for Versturen. An icon is
never the only explanation: every one carries its word as a tooltip (`title`)
and inside its accessible name (`aria-label`).

"Kopieer naar andere dag" is one of these icons. It opens a dialog that asks for
the new date, because a copy cannot be made without one.

The lifecycle action is the ONLY control in its column.

No edit button, no "more", no second menu under another name. Editing a
record's less common fields belongs to its detail page, which the row already
links to.

A read-only value may carry a control that OPENS something - a document viewer
beside a confirmed amount, for instance. That is not an edit control, and it
appears only when there is something to open: never a disabled icon pointing at
a document that does not exist.

An action that is not routine — cancelling, unlinking, deleting — does not
belong in a row. It keeps its confirmation and lives on the detail page, or
beside the thing it affects.

A routine action asks NOTHING. No browser confirmation, no dialog, no warning.
A dialog in front of a routine action is one people learn to dismiss without
reading, which then dismisses the dialogs that matter.

A DESTRUCTIVE action asks, and it asks with the application's own dialog.

A browser confirmation cannot name the record it is about, cannot mark one
button destructive, and looks like every other dialog the browser has ever
shown.

The dialog must say WHICH record, and what the action really does. If a delete
is soft, do not imply that anything is erased; if it is permanent, say so.

The destructive button is never the easy one. Put the way out first, leave
focus on a control that is not destructive, and give the destructive button the
danger tone so it can never be mistaken for the routine action beside it.

Where several rows carry the same action, the accessible name distinguishes
them: the visible label - or, for an icon, the tooltip - stays short, and the
identifier of the row is added to the accessible name.

---

# Tables

An identifier is never wrapped.

A value that reads as one thing - a container number, a booking, a plate - must
occupy one line. Browsers break lines at spaces AND at slashes, so an
identifier like CNEU 452297/0 wraps twice in a narrow column and leaves a line
ending in a bare slash, which reads as a stray escape character. Give the column
the width the format needs - an ordinary value such as CNEU4681606, not the
longest conceivable one - and stop it wrapping; never alter the value to make
it fit. A value far longer than its format is cut off with an ellipsis inside
its cell and shown whole in its tooltip and its editor, rather than widening
the whole table.

Tables are one of the most important components.

Every table should support:

Sorting

Searching

Filtering

Pagination

Sticky header

Hover states

Column resizing (future)

Column visibility (future)

Tables should remain readable with many rows.

A sticky header sticks to the PAGE, like a frozen row in Excel: the page
scrolls the table, down and — when it is wider than the screen — sideways.
Never put a long table in a box with `overflow` or a fixed or maximum height to
make its header stick: any such box becomes the header's scroll container, so
the header either scrolls away or the table is shut in a second scroll area,
cut off at the screen's height. The Ritten list is the reference
(`ritten-scroll-region.tsx`, guarded by `ritten-scroll-layout.spec.tsx`).

---

# Editing In Place

A CHOICE saves itself; typed text does not.

Picking from a dropdown is the whole decision - there is no half-finished state
to protect - so it persists immediately and there is no Save button after it.
Free text is different: somebody typing may still change their mind, so it keeps
its Save.

Nothing is painted optimistically either way. The cell closes only once the
backend has accepted the change, and what appears afterwards is what the
refetched record says. On a refusal the previous value stays on screen, the
editor stays open, and the backend's own words explain why.

---

# Forms

Forms should remain simple.

Every field should contain:

Label

Input

Optional helper text

Validation message

Avoid placeholder-only labels.

---

# Buttons

Buttons should remain consistent throughout the application.

Use only predefined button variants.

Avoid creating custom button styles.

Primary buttons represent the main action.

Secondary buttons represent alternative actions.

Danger buttons represent destructive actions.

Ghost buttons represent subtle actions.

Icon buttons should only be used when the meaning is obvious.

---

# Icons

Use only one icon library.

Preferred:

Lucide Icons

Do not mix icon libraries.

Icons should always have a clear meaning.

---

# Dialogs

Dialogs should contain:

Title

Description

Content

Actions

Avoid confirmation dialogs unless necessary.

---

# Markers That Are Not States

A label that classifies a record is shown BESIDE its status, never instead of
it, and never in a lifecycle colour.

Every filled badge tone already means something in the lifecycle. A
classification that borrowed one would read as a status the record does not
have.

Use the outline tone for these.

---

# Notifications

Every important action should provide feedback.

Examples:

Trip saved

Trip imported

Pricing recalculated

Export completed

Parser failed

Maintenance saved

Notifications should disappear automatically unless action is required.

---

# Loading States

Every asynchronous action should display feedback.

Prefer Skeleton components over loading spinners.

Examples:

Loading trips

Loading dashboard

Loading parser results

Loading maintenance

Loading exports

---

# Empty States

Every page should define an empty state.

Examples:

No trips found

No maintenance planned

No notes available

No calendar events

Empty states should explain what the user can do next.

---

# Error States

Errors should always be understandable.

Avoid technical messages.

Bad:

Unknown Exception

Good:

The PDF could not be parsed.

Please verify the document layout.

---

# Validation

Validation should happen immediately when possible.

Display validation messages below the relevant field.

Avoid popups for validation.

---

# Search

Search should be fast.

Search fields should always remain visible when useful.

Searching should not reload the page.

---

# Filtering

Filtering should be simple.

Filters should remain visible.

Frequently used filters should be easy to access.

A status filter NARROWS.

"All" is the union of every status the screen shows.

It is never a status of its own, and it never shows less than a narrower filter.

Every status the screen can show needs its own choice.

Without one, rows exist that can only ever be seen unfiltered - and the counters
stop adding up, which reads as a filter losing rows even when it is not.

---

# Selection

A selection survives navigation.

Changing the day, the week, the month, the page or a filter does not clear it.

One movement often spans two days, and its two Trips cannot be selected at all
if changing day throws the first tick away.

A selection is keyed by Trip id.

Never by booking number: several Trips may share one.

Never by row position.

"Select all visible rows" ADDS the rows on screen to the selection.

It never replaces it.

Five picked on Monday plus three on Tuesday is eight.

Only the operator clears a selection, or an action that consumes it.

A row is never dropped from a selection for being off screen.

Actions act on the WHOLE selection, including the rows that are not visible.

A bulk action sends ONE request for the whole selection, never one per row.

Whether the selection may be acted on is the backend's answer, and it answers
for all of it at once. A refusal applies to the entire selection: applying an
action to the half that qualifies leaves an operator with a partly-done action
they did not ask for and cannot see the shape of.

---

# Ordering For Display

A view may order what it shows differently from the order it received.

Do it in the view, on a COPY. Never reorder the fetched array in place - other
views read the same objects - and never persist a display order: a refresh
fetches the ordinary data and applies the rule again.

Order only what the rule is about. A broad alphabetical sort would also reorder
the entries the rule says nothing about, whose order carries meaning the rule
was never told about. Use a stable sort so equal entries keep the order they
arrived in.

---

# Sorting

Users should be able to sort large tables.

Current sorting should always be visible.

---

# Pagination

Large datasets should be paginated.

Avoid extremely long pages.

A page should be large enough for the period it shows.

A month holds many times what a day holds. With one page size for both, widening
a filter makes the result larger and pushes rows onto the next page - so a row
that was just visible under a narrow filter disappears under a wider one.

---

# Calendar

The calendar should resemble common planning software.

Support:

Day

Week

Month

Notes

Appointments

Drag & Drop (future)

## Week view

- Seven day columns, Monday to Sunday, each headed by its day and date, with a narrow
  time column on the left and one horizontal block per hour from 06:00 to 23:00; an item
  is a coloured block exactly as tall as it lasts.
- A click (or tap) on an empty hour adds an item on that day, starting at that hour — the
  start can still be adjusted in the form; a click on an item opens it to change its
  title, day, start and end, or to delete it. A narrow strip on the right of every hour
  stays free, so an hour that already holds an item can take another.
- Overlapping items stand side by side and share the day's width; an item widens into
  columns that nothing it overlaps is using. Items are never drawn over each other, and
  items on different days never affect each other.
- Today's column is marked subtly, with a line at the current local time.
- When the week needs more width than there is — a tablet in portrait — it scrolls
  sideways inside its frame, with the day headings and the time column held in place,
  rather than making items too narrow to read or tap. Nothing depends on hover.
- Moving between weeks reuses the Ritten navigator: previous, next, this week and a date
  picker.
- An item reaching outside 06:00–23:00 — which the backend refuses — would be drawn at
  the nearest edge with a dashed border, never hidden.
- The Dashboard shows only today's items, with the same grid for a single day, compact
  and read-only, each item linking to itself in the calendar.

---

# Dashboard

The dashboard should immediately communicate:

Today's planning

Current workload

Finished trips

Cancelled trips

Maintenance reminders

Upcoming appointments

Statistics

---

# PDF Viewer

PDF viewing should happen inside the application.

Users should not need to download the file first.

Support:

Zoom

Download

Open in new tab

## How the viewer draws a PDF

The Ritten viewer (`PdfViewerDialog` → `PdfPages`) draws every page itself
with pdf.js (`pdfjs-dist`, legacy build) on `<canvas>` elements, scaled to the
viewer's width and the screen's pixel density.

It deliberately does not use an `<iframe>`, `<embed>` or `<object>`: those hand
the file to the browser's built-in PDF plugin, which tablet browsers (Android
Chrome, iPad Safari) do not have — the viewer stayed blank there while the
download worked.

- The document is fetched once per opening; the download uses the same bytes.
- Viewing creates no object URL; pdf.js and its worker are loaded only when a
  viewer first opens, and the document is destroyed when the dialog closes.
- A file that cannot be drawn shows a message and keeps the download.

Not provided yet: zoom controls, page navigation controls and "open in new
tab". Pages are shown one below the other, fitted to the viewer's width.

---

# Colors

Colors should communicate meaning.

Never use colors purely for decoration.

Status colors should remain consistent.

Driver colors should remain consistent.

Trip group colors should remain consistent.

---

# Accessibility

Maintain sufficient color contrast.

Support keyboard navigation.

Interactive elements should remain accessible.

Avoid tiny click targets.

---

# Animations

Animations should be subtle.

Never slow down the user.

Prefer:

Fade

Slide

Opacity

A Ritten row that was just changed carries a soft orange wash that fades in
four seconds (`--color-trip-changed`, `useTripHighlights`). Only a change the
backend confirmed starts it: never a refresh, a dialog or a refused edit. With
`prefers-reduced-motion` the wash stands still and then disappears.

Custom Properties are saved one by one while their dialog stays open. The row is
then marked once, after the dialog has closed and the list has been refetched.

Assigning a vehicle moves the row to that vehicle's group, so the page then
scrolls to it once, and only when it is not already fully visible. No other
action scrolls.

Avoid:

Large animations

Bouncing

Excessive movement

---

# Performance

The interface should remain responsive.

Avoid unnecessary renders.

Lazy load large modules where appropriate.

Virtualize large datasets when necessary.

---

# Responsiveness

Desktop layouts should gracefully adapt to tablets.

Tables may collapse less important columns.

Cards may stack vertically.

Navigation may become collapsible.

---

# Consistency

Every component should feel familiar.

Buttons should always behave the same.

Dialogs should always behave the same.

Tables should always behave the same.

Forms should always behave the same.

Consistency is more important than creativity.

---

# Reusability

Before creating a new component:

Search whether an existing component already solves the problem.

Prefer reuse over duplication.

Avoid creating nearly identical components.

---

# Future Expansion

Every new screen should follow these guidelines.

Exceptions should remain extremely rare.

When introducing a new UI pattern:

Ensure it improves the overall design system.

Do not introduce inconsistency.

---

# Final Principle

The application should feel like professional enterprise software.

The interface should never make the user think.

Users should always know:

- where they are
- what they can do
- what happened
- what will happen next

Clarity always wins over visual complexity.