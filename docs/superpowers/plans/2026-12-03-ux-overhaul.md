# LiteMap UX Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix LiteMap's data-loss and correctness bugs, then redesign its shell around "address → template → adjust → share" with task-replication features.

**Architecture:** Zero-dependency Node server plus vanilla ES-module frontend, unchanged. Stage 0 hardens server and client. Stage 1 replaces the shell (top bar, rail, contextual panel, drawer) in `index.html`/`app.css` and a new `public/js/shell.js`. Stage 2 adds templates (server API + `public/js/replicate.js`), multi-select, redo and duplicate site. Stage 3 updates docs.

**Tech Stack:** Node 26 (`node --test`), vanilla JS ES modules, Mapbox GL JS v3.9.4, no build step.

**Spec:** `docs/superpowers/specs/2026-12-03-ux-overhaul-design.md`

## Global Constraints

- No framework, build step, or new runtime dependency.
- Work in a git worktree on branch `ux-overhaul`; never edit `D:\JW\Dev\LiteMap` live tree until a stage is verified and merged.
- All 66 existing tests keep passing; each server fix adds a regression test. Run with `npm test`.
- Test instances use `PORT=18787` and a temp `DATA_DIR`; never ports 8787/8788 or the real `data/`.
- Embed/REST API stays backward compatible: `If-Match` is opt-in; embeds without `origin=` keep working (new embed codes include `origin=` and `readonly=1`).
- Property names unchanged: `hidden`, `showTitle`, `showLabel`, `showMeasurements`, kinds `reference`/`marker`. UI renames only: "Skins"→"Models", "Measurements"→"Items".
- Keep every existing keyboard shortcut (V D A P R T B G I F E U, Ctrl+Z, Ctrl+S, Esc, Backspace/Delete).
- Mapbox proxy mode must keep working; browser never sees the real token.
- Dark theme is the base; add a system-following light theme. Toolbar text ≥ 12 px.
- Commits end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

- Corrupt/empty `sites.json` at startup → recovers from `.bak` or starts empty with a clear log, never crashes (Task 1).
- `null`/array JSON body or `%E0` in a path → 4xx, never 500 (Task 2).
- Save while editing: edit made mid-save survives and site stays dirty (Task 3).
- Old saved sites (no `showTitle`, `showLabel:false` on objects) render exactly as before (Task 3, Task 6).
- Template applied where a referenced `objectId` no longer exists → plain outline + toast, no throw (Task 9/10).
- Phone width: every top-bar function reachable (Sites, map type, rename) (Task 8).

---

## Stage 0 — reliability

### Task 1: Store durability and concurrency
**Files:** Modify `server/store.js`, `server/objects.js`, `server/models.js`, `server/app.js` (handlers at PUT/PATCH/DELETE/feature POST and the startup address backfill); Test `test/store.test.js` (new), `test/api.test.js`.
**Interfaces:** Produces `Store.put(site)` that rejects and rolls back memory if the write fails; sites keep `updatedAt`; PUT/PATCH honour `If-Match: <updatedAt>` (409 `{error:{code:'conflict'}}` on mismatch, absent header = today's behaviour).
- [ ] Write failing tests: (a) after one injected write failure the next `put` reaches disk and memory equals disk; (b) corrupt `sites.json` with a valid `.bak` loads from `.bak`; corrupt with no `.bak` starts empty and logs; (c) DELETE during a delayed PUT leaves the site deleted; (d) stale `If-Match` → 409; no header → 200.
- [ ] Run them; expect FAIL.
- [ ] Implement: `this.chain = this.chain.catch(() => {}).then(write)`; fsync tmp file then rename; copy previous file to `.bak` before rename; roll back the in-memory change on failure (same pattern in objects/models); handlers re-read `store.get(id)` after each await and 404/skip if gone; backfill re-reads before putting.
- [ ] `npm test` all pass. Commit.

### Task 2: Input hardening and API docs
**Files:** Modify `server/app.js`, `server/imagery.js`, `server/mapbox.js`, `server/objects.js`, `server/openapi.js`, `server/index.js`; Test `test/api.test.js`.
- [ ] Failing tests: `null` and `[]` bodies on `/measure`, `/fit`, `/footprint`, `/pack`, `/imagery/skyfi/archives` → 400; `/sites/%E0` and static `/%E0` → 400; non-numeric `rotation` on `/fit` → 400; 501-vertex polygon to `/fit` → 400; `ObjectLibrary.update({name:'X',width:-1})` → 400 and name unchanged; `HEAD /health` → 200; 413 response carries `Connection: close`; snapshot with `mapType=city` returns a satellite style and openapi lists `city`.
- [ ] Implement: `readJson` rejects non-plain-object bodies; wrap `decodeURIComponent` → 400; 500-vertex cap on analysis routes; `AbortSignal.timeout(8000)` on geocode fetch; HEAD treated as GET in routing; `update` validates into a copy; size regex rejects zero; `process.on('uncaughtException'|'unhandledRejection')` log then `exit(1)`; fix OpenAPI (`View.mapType` includes `city`, document 409/413/400 snapshot errors, `q` also searches address).
- [ ] `npm test` all pass. Commit.

### Task 3: Client reliability bugs
**Files:** Modify `public/js/app.js`, `public/js/object-upload.js`, `public/js/enhance-worker.js` (n/a if unchanged), `public/index.html` (add `hide-readonly` to Sites); Test `test/ui-reliability.test.js` (new, jsdom-free: extract pure helpers into `public/js/logic.js` and test those).
**Interfaces:** Produces pure helpers in `public/js/logic.js`: `resizeFromCorner(...)` (no clearance subtraction), `nextImportName(kind, existingCount, addedCount)`, `titleVisibleAfterLabelToggle(p)`.
- [ ] Failing tests for the pure helpers (10×20 m with 2 m clearance stays 10×20 on first drag; three unnamed imports → "Area 1/2/3"; hiding an object's size keeps title shown after normalize).
- [ ] Implement fixes from spec Stage 0 "Client": single-flight `saving` guard; keep mid-save edits (adopt id/metadata only, stay dirty) and send `If-Match`; 409 toast "This site changed elsewhere. Reload it or save as a copy."; list click doesn't rebuild when already selected so double-click rename/zoom works; resize jump; `showTitle` set explicitly when `showLabel` toggles and in duplicate; `snap()` skips hidden; company catalog tent copies `tent`; failed delete keeps site id; `loadSite`/`newSite` call `cancelDraft()`; upload dialog clears re-cut timer; tent-builder edit re-fetches by id; `sync3d` only on feature change; imagery panel not rebuilt on `moveend`; drafts keyed per site id; embed messages `setFeatures`/`save`/`getState` refused when cross-origin parent and no `origin=` **only for new embed codes** (keep old behaviour when param absent but warn in console) — escape Wayback id; guard `a.captured`.
- [ ] Run `npm test`, then serve a throwaway instance and check key flows by DOM/`readPixels`. Commit.

## Stage 1 — new shell

### Task 4: Top bar, site menu, View and Share popovers, save status
**Files:** Modify `public/index.html`, `public/css/app.css`, `public/js/app.js`; Create `public/js/shell.js`.
**Interfaces:** Produces `shell.popover(buttonEl, panelEl)` (toggle, Esc/outside-click close, `aria-expanded`); `shell.setSaveStatus('saved'|'unsaved'|'saving'|'conflict')`; View popover holds map type, units, Labels/Models/Ballast/3D switches and theme; Site menu holds rename, address, New, Open…, Duplicate (stub until Task 10), Import, Export; Share holds copy link, view-only link, embed code (with `readonly=1&origin=`), Modeler, Docs.
- [ ] Implement per spec Stage 1 top-bar section; keep element ids that app.js binds or update the bindings; remove `#btn-new`, `#btn-sites`, `#units`, `#map-type`, `#btn-more` and the list-header toggles.
- [ ] Verify with a DOM test page: every old control id has a new home; Save status text changes with state. Commit.

### Task 5: Left rail, Add palette, armed tools
**Files:** Modify `public/index.html`, `public/css/app.css`, `public/js/app.js`, `public/js/shell.js`.
- [ ] Rail: Select, Add, Undo, Redo (disabled until Task 11), Fit, Imagery. Add palette grouped Measure / Place / Note / AI with shortcut hints; Add button shows armed tool icon.
- [ ] Tools stay armed after placing (Esc or V → Select); `litemap:setTool` from embeds keeps place-once; hint reads "Click to place another · Esc when done"; all letter shortcuts still work. `aria-pressed` on tools.
- [ ] Verify: shortcuts arm the same tools; placing two distance lines in a row without re-arming. Commit.

### Task 6: Contextual panel, Items drawer, inspector
**Files:** Modify `public/index.html`, `public/css/app.css`, `public/js/app.js`.
- [ ] Panel shows (precedence) active tool card → inspector → collapsed. Items list becomes a bottom-right drawer "Items (n)" grouped by type with totals; rows focusable.
- [ ] Inspector: basics (title, size/type, rotation, colour, duplicate/delete/zoom), an **On map** row of three switches (Item · Title · Measurement) writing `hidden`/`showTitle`/`showLabel|showMeasurements`, rest under **More**. Named colour swatches.
- [ ] Verify with a fixture site: old sites render identically; each switch independent. Commit.

### Task 7: First-run card, catalog search, Recent, light theme
**Files:** Modify `public/index.html`, `public/css/app.css`, `public/js/app.js`, `public/js/references.js`.
**Interfaces:** Produces `catalogMatch(item, query)` in `public/js/logic.js` (normalises `x`/`×`, spaces, case).
- [ ] Failing test: `catalogMatch({name:'Tent 30×40 ft'}, '30x40')` true; `'30 x 40'` true; `'40x30'` false.
- [ ] Implement helper, Recent group (last 6 in localStorage, try/catch), first-run card (hidden after first search/item), light theme via `prefers-color-scheme` + manual toggle, spacing/radius tokens, `:focus-visible` rings. Commit.

### Task 8: Mobile and accessibility
**Files:** Modify `public/css/app.css`, `public/index.html`, `public/js/app.js`.
- [ ] ≤ 820 px: top bar = site menu + search + ⋯ (View/Share inside); rail becomes bottom bar with safe-area padding and `dvh`; panel is a bottom sheet collapsing when a placing tool is armed; draft chip "Done · Undo point · Cancel"; larger touch handles; delete buttons always visible; second pointer cancels Draw stroke so pinch-zoom works.
- [ ] Accessibility sweep per spec. Verify at 390×844 by DOM: every top-bar function reachable. Commit.

## Stage 2 — task replication

### Task 9: Templates API
**Files:** Create `server/templates.js`; Modify `server/app.js`, `server/openapi.js`, `server/config.js`; Test `test/templates.test.js`.
**Interfaces:** Produces `GET/POST /api/v1/templates`, `GET/PUT/DELETE /api/v1/templates/:id`; template `{id,name,createdAt,updatedAt,features}` with geometry as metres east/north of the layout centroid; durable store identical to Task 1's.
- [ ] Failing tests: create/list/get/update/delete; auth required when API key set; rejects empty name and >2000 features; round-trips relative coordinates.
- [ ] Implement; add to OpenAPI. Commit.

### Task 10: Templates UI and Duplicate site
**Files:** Create `public/js/replicate.js`; Modify `public/js/app.js`, `public/js/shell.js`, `public/js/demo-api.js` (hide in demo), `server/app.js` (`POST /sites/:id/duplicate`); Test `test/templates.test.js`, `test/api.test.js`.
**Interfaces:** Produces `toRelative(features)`, `fromRelative(rel, anchorLngLat, rotationDeg)` (pure, tested); `POST /sites/:id/duplicate` → new site "<name> copy".
- [ ] Failing tests for the pure helpers (round-trip at two anchors, rotation by 90°) and the duplicate route.
- [ ] Implement Save as template (site or selection), Apply template ghost following cursor (Shift+wheel/R rotates 15°, click places as one undo step, selected after), first-run "Use a template" button, Duplicate site in the Site menu and Open-site list; missing `objectId` → plain outline of saved size + toast. Commit.

### Task 11: Multi-select, clipboard, redo
**Files:** Modify `public/js/app.js`, `public/css/app.css`, `public/js/shell.js`; extend `public/js/logic.js`; Test `test/ui-reliability.test.js`.
**Interfaces:** Produces `state.selection: Set<id>`; `rotateGroup(features, deg, centre)`; redo stack cleared on new edit.
- [ ] Failing tests: `rotateGroup` 90° about the centroid; redo restores the exact feature array; new edit clears redo.
- [ ] Implement per spec: Shift+click toggles, Shift+drag box-select (Mapbox `boxZoom` disabled; Shift on a handle keeps rotation snap/aspect toggle), group move/rotate/duplicate/delete/hide, Ctrl+C/V/D/A, Ctrl+Shift+Z/Ctrl+Y and rail Redo. Commit.

### Task 12: Place-the-fit and save built tents
**Files:** Modify `public/js/app.js`, `public/js/tent-builder.js`.
- [ ] "How many fit" gets **Place them** (one undo step); tent builder gets **Save to My models**. Verify manually via DOM and a saved model reload. Commit.

## Stage 3 — docs

### Task 13: Docs, changelog, demo
**Files:** Modify `README.md`, `CHANGELOG.md`, `docs/index.html`, `scripts/build-pages.mjs`, `public/js/app.js` (enhance worker path via `import.meta.url`, reject pending on `onerror`).
- [ ] Update README (config table incl. `MAPBOX_PROXY`, security, using-the-app, postMessage tools, layout), CHANGELOG, landing-page facts; demo hides Upload/Enhance/Imagine/templates when `/health` says `demo:true`; shortcut sheet (`?`). Commit.

---

## Self-review notes
- Spec coverage: every spec section maps to Tasks 1–13. Embed hardening is the softer variant approved in conversation.
- Tasks are sequential; all touch `app.js`, so none run in parallel.
