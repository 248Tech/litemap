# LiteMap UX overhaul — design

Date: 2026-12-03 · Status: draft for approval · Approach: **B, redesign around the job**

## Intent

LiteMap is used by a tent-rental company to lay out jobs on satellite imagery: find the
site, place to-scale tents and vehicles, measure, annotate, save and share. The owner wants
**modern simplicity**: a newcomer is productive in seconds (low barrier to entry), and repeat
jobs (the same tent setup on a new site) take seconds (quick task replication).

A code review on 2026-12-02 (four parallel reviewers) also found data-loss and correctness
bugs. Those are fixed first, because a redesigned app that loses work is still a failure.

## Goals

1. A first-time user can go from opening LiteMap to a placed, measured tent without help.
2. Re-creating a known layout on a new site is: search the address, apply the template, nudge, save.
3. The screen shows only what the current step needs. The panel appears when it has something
   to say.
4. Works on a phone: open sites, place and edit items, save.
5. No lost work: saves are reliable, concurrent edits don't silently overwrite each other, and
   the server survives bad input and bad data files.

## Non-goals

- No framework, build step or new runtime dependency. Same zero-dependency Node and plain
  HTML/CSS/JS ES modules, same Mapbox GL JS v3.9.4.
- No change to the measurement maths (`geo.js` was verified correct), the tent and vehicle 3D
  models, the imagery sources or AI Imagine internals. Only their entry points move.
- No accounts or permissions system. The login gate stays in front, unchanged.
- The marketing site (`docs/index.html`) is not redesigned. Only its stale facts are corrected.

## Anti-goals (it fails even if it "works")

- Any existing feature becomes unreachable, or needs more clicks for the common path.
- The embed / `postMessage` API or the REST API breaks for existing callers.
- Existing saved sites look different after loading, apart from intended chrome changes.
- Keyboard shortcuts that exist today stop working.
- The app gets visibly slower: first paint, drag frame rate with 3D on.

## Constraints

- Files today: `public/index.html` (142 lines), `public/css/app.css` (428),
  `public/js/app.js` (2,859; tools, rendering, inspector, list, sites, menus, keys, embed),
  `server/*.js`, `test/*.test.js` (66 passing, `node --test`).
- Deployed live from the working tree (`D:\JW\Dev\LiteMap`) behind Tailscale Funnel and a login
  gate. A server restart is needed for server changes; static files are served from disk.
- Mapbox proxy mode (`MAPBOX_PROXY=1`) must keep working. The browser never sees the real token.
- Preview tooling can't screenshot the WebGL canvas. UI verification is by DOM state, plus pixel
  reads where needed.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Tidy the current layout: group toggles, split the inspector, fix mobile, add templates and duplicates | Lowest risk, but keeps today's crowded shell |
| **B** | **Redesign the shell around the job: address → template → adjust → share** | **Biggest visible change and the clearest result; same tech and features. Chosen by the owner.** |
| C | Rebuild in a framework | Ruled out: throws away a working, dependency-free app for no gain toward the goals |

## Delivery: four stages, each shippable and testable on its own

### Stage 0 — reliability fixes (before any UI work)

Server:
- **Store write chain recovers.** A failed write must not poison later writes, and memory must
  not diverge from disk (`store.js:28`, same pattern in `objects.js`, `models.js`). Roll back the
  in-memory change on failure.
- **Durable writes.** fsync the temp file before rename, keep `sites.json.bak`, and fall back to
  it if the main file fails to parse. Log clearly, and never refuse to start because of a
  recoverable file.
- **No lost updates.** Re-read the site after every `await` in handlers (PUT/PATCH/feature POST,
  address backfill). A deleted site stays deleted. Add optimistic concurrency: sites carry
  `updatedAt`; PUT/PATCH accept `If-Match: <updatedAt>` (or a body field) and return **409** on
  mismatch. Callers that omit it keep today's behaviour (API compatibility).
- **Bad input gives 4xx, never 500**: null or array JSON bodies, malformed percent-encoding,
  bad SkyFi dates, non-numeric rotation.
- **Bounded analysis**: cap `/fit`, `/pack` and `/footprint` polygons at 500 vertices (400 above).
- Process-level `uncaughtException` / `unhandledRejection` logging, then exit (the scheduled
  task launcher restarts nothing today; see the note under "Left to the builder").
- Geocode fetch timeout (8 s). HEAD treated as GET. `ObjectLibrary.update` validates into a
  copy before assigning.
- OpenAPI fixes: `mapType` includes `city`; snapshots honour `city` (fall back to satellite
  explicitly and document it); document 409/413; size regex rejects 0.

Client:
- **Saving**: a single-flight `saving` guard (Ctrl+S, button and embed). Edits made during a save
  are kept: only the id and metadata are adopted, and the site stays dirty. Send `If-Match`. On
  409, show "This site changed elsewhere. Reload it or save as a copy."
- The list double-click (rename and zoom) works. The click must not rebuild the list when the
  item is already selected.
- Object resize with clearance doesn't jump. Remove the `- 2 * clearance` terms (`app.js:965-969`).
- Hiding an object's size keeps its title. Set `showTitle` explicitly when `showLabel` is
  toggled. Duplicating keeps title visibility.
- `snap()` skips hidden features. Unnamed imports get sequential names. Switching to a company
  catalog tent copies its `tent` spec. A failed site delete doesn't detach the open site.
  `loadSite` / `newSite` cancel an in-progress draft.
- The upload dialog clears its pending re-cut timer on close. Tent-builder edits re-fetch the
  feature by id after the dialog.
- 3D meshes rebuild on feature changes only, not every frame (`flushShapes` → `sync3d`).
- The imagery panel doesn't reset its form on `moveend`.
- Drafts are keyed per site, so opening another site or a share link doesn't wipe unsaved work.
- Security: read-only links hide Sites. Embed write and read messages (`setFeatures`, `save`,
  `getState`) are refused unless an `origin=` parameter is set or the parent is same-origin.
  Framed pages skip draft restore. Escape the Wayback release id.

Each Stage 0 server fix gets a regression test. Missing tests to add: store recovery after an
injected write failure; DELETE during PUT and PATCH during backfill; 4xx for null and array bodies
and bad encoding; startup with a corrupt `sites.json`; the vertex cap.

### Stage 1 — new shell

Layout, desktop:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ▲ Riverside wedding ▾   [ Search address or lat, lon      ]   View ▾  Share ▾  ● Saved │
├────┬─────────────────────────────────────────────────────────┬───────────────┤
│ ✥  │                                                         │ (contextual)  │
│ ＋  │                       map                               │ Selected item │
│ ── │                                                         │   or catalog  │
│ ↶  │                                                         │   or Items    │
│ ↷  │                                                         │               │
│ ⤢  │                                       [ Items (6) ▴ ]   │               │
└────┴─────────────────────────────────────────────────────────┴───────────────┘
```

- **Site menu** (click the site name ▾): rename inline, address, New site, Open site…, Duplicate
  site, Save as template, Import, Export (GeoJSON, CSV, summary, snapshot image). It replaces
  `+ New site`, `Sites`, and most of the ⋯ menu.
- **Search** stays central. It is the first step.
- **View ▾** popover: map type (including 3D city), units (ft/m), and switches for Labels,
  Models (renamed from "Skins"), Ballast and 3D. This removes four toggles from the list header,
  plus the separate map-type select and units control.
- **Share ▾**: copy link, copy view-only link, copy embed code (which includes `readonly=1` and
  `origin=`), 3D Modeler, API docs.
- **Save status** is a word, not a dot: "Saved", "Unsaved · Save", "Saving…", "Changed elsewhere".
- **Left rail**: Select, **Add** (opens the Add palette), Undo, Redo, Fit, and Imagery (a layers
  icon). Eleven buttons become six.
- **Add palette**: a grouped popover, with keyboard shortcuts shown next to each item.
  - Measure: Distance (D), Area (A)
  - Place: Object (R), Tent builder, Upload object (U), Template (new, see Stage 2)
  - Note: Pin (P), Text (T), Draw (B)
  - AI: Imagine (G)
  - Choosing one arms that tool. The rail's Add button then shows the armed tool's icon, so a
    second click re-arms it.
- **Tools stay armed** after placing (Esc or V returns to Select). This removes the "press Object
  six times" friction. The hint line says "Click to place another · Esc when done".
- **Right panel is contextual.** In order of precedence:
  - the active tool's card (catalog, pen, Imagine, imagery)
  - the selected item's inspector
  - otherwise collapsed
  The **Items** list moves to a collapsible drawer pinned bottom-right of the map ("Items (6)").
  It expands to the panel on click, grouped by type, with totals.
- **Inspector**: basics first, and the rest under **More**.
  - Basics: title, object type or size, rotation, colour, and the actions duplicate, delete and
    zoom.
  - **On map** row: one compact row of switches, Item · Title · Measurement. It replaces the
    "Show measurements" button and the separate Show on map / Show title / Show label switches.
    The underlying properties (`hidden`, `showTitle`, `showLabel`, `showMeasurements`) are
    unchanged.
  - More: clearance, opacity, ballast, notes, Fit check / How many fit, Reset size, and so on.
- **First run / empty site**: a small centred card over the map: "Search an address to start", a
  "Use a template" button (when templates exist), and "Open a saved site". It disappears on the
  first search, template or item.
- **Catalog search** normalises `x`/`×`, spaces and case. A **Recent** group shows the last 6
  objects used, stored per browser.
- **Look**: keep the current dark, Apple-like palette as the base and add a light theme that
  follows the system preference, with a manual toggle in View ▾. Use one spacing scale (4/8/12/16),
  one radius, 13–14 px UI text (toolbar labels no smaller than 12 px), and visible `:focus-visible`
  rings.
- **Mobile (≤ 820 px)**:
  - The top bar becomes site menu + search + ⋯ (View and Share fold into ⋯).
  - The rail becomes a bottom bar of the same six buttons, with safe-area padding and `dvh` sizing.
  - The panel becomes a bottom sheet that collapses when a placing tool is armed.
  - While drafting a line or area, a floating **Done · Undo point · Cancel** chip appears.
  - Handles get larger hit areas on touch, and delete buttons are always visible.
- **Accessibility**: `aria-pressed` on tools, `aria-expanded` on popovers, Esc closes popovers,
  focusable list rows, named colour swatches, and no nested interactive elements.

### Stage 2 — task replication

- **Templates** (shared server-side, so the whole team sees them):
  - New API `GET/POST /api/v1/templates`, `GET/PUT/DELETE /api/v1/templates/:id`, stored in
    `data/templates.json` with the same durable store.
  - A template is `{ id, name, createdAt, updatedAt, features }`. Feature geometry is stored
    **relative to an anchor**, as metres east and north of the layout's centroid, so it can be
    dropped anywhere.
  - The text kind keeps its properties. Measurements are allowed, so a template can carry a fence
    line.
- **Save as template**: from the Site menu (the whole site) or from a multi-selection.
- **Apply template**: from the first-run card, Add → Template, or the Site menu.
  - The layout follows the cursor as a ghost. R or the scroll wheel with Shift rotates it in 15°
    steps; Ctrl/Alt rotates freely.
  - Click places it as normal features. They are grouped in one undo step and selected, so they
    can be nudged together.
- **Duplicate site**: Site menu, and in the Open-site list. It creates a copy named "<name> copy"
  and opens it.
- **Multi-select**: Shift+click to add or remove, or Shift+drag a box. Move, rotate (about the
  group centre), duplicate, delete and hide work on the group. Ctrl+C / Ctrl+V paste at the
  cursor, Ctrl+D duplicates, and Ctrl+A selects all. Copy also writes GeoJSON to the system
  clipboard (best effort).
- **Redo**: Ctrl+Shift+Z / Ctrl+Y, with the redo stack cleared on a new edit.
- **"How many fit" → Place them**: turns the preview into real items in one undo step.
- **Tent builder → Save to My models**, so built tents survive a reload.

### Stage 3 — polish and docs

- A shortcut sheet (`?` key and a View ▾ link).
- README: the Configuration table (`MAPBOX_PROXY`), Security, "Using the app", postMessage tools,
  and the project layout.
- CHANGELOG entry. Landing-page factual fixes: object counts, Imagine, 3D city, and the demo
  limitations.
- Demo build: hide Upload, Enhance and Imagine when `/health` reports `demo:true`. Fix the
  enhance-worker path to use `import.meta.url` (it 404s under `/litemap/app/`).

## Decided by the owner

- Approach B. Four parallel reviews, then fix the errors and wins found.
- Direction: "modern simplicity, low barrier to entry, quick task replication."

## Calls made in this design (owner can override)

- Stage 0 ships first, by itself.
- Templates are stored on the server (team-wide), not per browser.
- Tools stay armed after placing (today they revert to Select).
- The dark theme stays the base, plus a system-following light theme.
- No autosave. Explicit save plus a clear status word stays, because silent saves to a shared
  site are risky without accounts. Drafts still protect against crashes locally.
- "Skins" is renamed "Models" and "Measurements" becomes "Items". Code-level property and kind
  names are unchanged.
- `If-Match` concurrency is opt-in on the API (the UI always sends it), so existing API callers
  keep working.
- **Build and release.** Work happens in a git worktree, not the live tree. Static files there are
  served live from disk, so editing in place would ship half-done UI. Each stage is merged into
  the live tree when it's done and verified, and the live server is restarted then, which means
  a few seconds of downtime. Stage 1 lands as one switch from the old shell to the new one. There
  is no side-by-side flag.
- **Mouse input.** Shift+drag on empty map, in Select mode, is box-select. Mapbox's Shift+drag box
  zoom is turned off, since scroll, pinch and Fit cover zooming. Shift on a handle keeps today's
  meaning: 15° rotation snap and aspect toggle. Shift+click on an item body toggles it in the
  selection.
- **Embeds and armed tools.** Tools set by an embed's `litemap:setTool` keep today's place-once
  behaviour. The tools-stay-armed behaviour applies to the user's own UI only.
- **Templates and library objects.** Templates save each item's full properties, including size
  and `objectId` / model id. If a referenced upload or model was deleted, applying the template
  places a plain outline of the saved size, named after the item, and shows a toast.
- **GitHub Pages demo.** The demo may lag behind. Templates, Duplicate site and the 409 handling
  are hidden in demo mode, unless `demo-api.js` gets them cheaply.

## Left to the builder

- Module split of `app.js`. Recommended: pull the shell (top bar, popovers, rail, panel, drawer)
  and replication (templates, multi-select, clipboard, redo) into new ES modules
  (`public/js/shell.js`, `public/js/replicate.js`). Rendering and tools stay in place.
- Exact icons, colours and spacing within the rules above.
- How UI changes are verified. Use headless Chrome DOM checks, plus a throwaway instance on port
  18787 with a temp `DATA_DIR`. Never use the live port or data.
- Whether the "launcher exits so the scheduled task never restarts" issue is fixed with a watchdog
  task. It's outside this repo (`D:\JW\Dev\LiteMap-gate`), and only with the owner's go-ahead.
