# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.4.0] - 2026-12-18

### Added
- Dance floor sizing from guest count and clear space, alternate layouts, four finishes, checkerboards and an optional silver ramp. Installed dimensions include the 6-inch ramp on each side.
- Chair groups, expandable black subfloor and modular staging with selectable rear stairs and skirting.
- One or two ballast blocks per tent leg, optional plates, and an address overlay in 3D.
- Per-object titles and visibility, a New site action and an optional Mapbox proxy.
- **AI Imagine** tool (<kbd>G</kbd>): choose 1×1 to 4×4 map tiles, enter a prompt, and an AI (OpenAI `gpt-image-1`) redraws that area in place of what's there. The result is a to-scale object you can fade, move, delete and save with the site. New `POST /api/v1/imagine`; needs `OPENAI_API_KEY` on the server (off otherwise, and not in the online demo).
- **Avant 630 loader** in Vehicles & equipment, with a top-down skin drawn to the manufacturer's dimensions (100.3 in long, 50.8 in wide on wide tyres; axle positions, boom and canopy to scale).
- 3D models for the Avant 630 and 17 more catalog objects (cars, pickups, box trucks, tractor-trailers, containers, forklifts, boom lifts, dumpsters, generators, restrooms, banquet and round tables, people, stages and dance floors). They stand up on the map when **3D** is on, with the flat sprite reduced to a ground shadow.
- **3D city** map type (Mapbox Standard): detailed 3D buildings, landmarks and trees with proper lighting. Picking it turns 3D on and tilts the map, and tents and equipment stand in the scene.

### Changed
- Grouped placement tools under Add, simplified navigation through Items and reduced repeated 3D mesh builds.
- Updated plan and 3D graphics and expanded the OpenAPI schemas for equipment options.

### Fixed
- Aligned 3D objects with their footprints and improved selection of overlapping tents.
- Protected unsaved edits, hardened request validation and improved recovery from failed or overlapping writes.

## [1.3.1] - 2026-11-11

### Fixed
- Turning on **3D** could leave tents flat on slow connections: the 3D layer waited for every imagery tile to finish downloading and was skipped if they had not. It now goes in as soon as the map's own layers are ready, and retries when the map settles.

## [1.3.0] - 2026-11-11

### Added
- **Live demo on the website** at https://248tech.github.io/litemap/app/: the real map tool and 3D Modeler running in the browser. Its sites and models are kept in the visitor's browser (localStorage), a sample event layout opens on the first visit, and uploads, imagery capture dates and snapshots explain that they need a LiteMap server. The landing page shows the map tool and the modeler side by side in a new *Try it live* section.
- `scripts/build-pages.mjs` builds the website into `_site/` and `.github/workflows/pages.yml` deploys it. The demo reuses the server's own validation (`server/features.js`) through `public/js/demo-api.js`. The Mapbox token comes from the `MAPBOX_TOKEN` repository secret and is never committed.

### Fixed
- 3D tents no longer flicker or glitch at different angles and zoom levels. No two surfaces share a plane any more, see-through walls and window panes are drawn back to front from the actual camera, panes get a depth offset, and the builder and Modeler previews use a real depth buffer (WebGL; the old 2D renderer stays as a fallback).

### Changed
- More realistic structures, based on the Grandchamp and Aztec engineering drawings:
  - legs and rafters use the real aluminium sections (Medium 2.4″×7.9″ up to 67 ft wide, XL 4.5″×12″ above that, 2.5″ pipe on frame tents);
  - every bay line has a rafter, with purlins every 8 ft up the slope, a ridge purlin and posts on the gable ends;
  - legs stand on 12″ base plates, and cable X-bracing runs in the end bays;
  - window walls are French-window panels (two 3×6-pane windows per bay), and clear walls have a white header and kick band.
- Structure defaults follow the same drawings: 10 ft legs, 4/12 roof pitch (peak = leg + width/6), and 15 ft bays from 30 ft wide.

## [1.1.0] - 2026-11-11

### Added
- Top-down model skins for every built-in catalog object: tents (pyramid, hip and gable clearspan roofs with bays and legs to scale), stages, dance floors, cars, pickups, box trucks, tractor-trailers, containers, forklifts, boom lifts, dumpsters, generators, parking stalls, restrooms, banquet and round tables with chairs, people, and courts and fields with regulation markings.
- Skins are drawn in the browser at real size, follow rotation and resizing, take the object's colour as a tint, and also show in the ghost preview, the *How many fit?* layout and the catalog thumbnails. A **Skins** toggle switches back to flat footprints.
- Tent ballast: every tent skin shows one galvanized ballast plate per leg (angle-iron curbs, end stops, D-ring tie-downs) carrying two 2.5 ft concrete blocks side by side, drawn to scale just outside the wall line. A **Ballast** toggle next to **Skins** turns it off.
- Per-object labels: untick **Label → Show on map** in the inspector to hide one object's label while the others stay visible. Stored as `showLabel: false` and accepted by the REST API.
- **Show measurements** button in the inspector: keeps every side length (areas, distances, rectangular objects), the diameter (circles) or the length (drawings) on the map without selecting the feature. Stored as `showMeasurements: true` and accepted by the REST API.
- Site addresses: every site shows its street address under the name and in the Sites list (where it is also searchable). It is looked up from the site location with Mapbox reverse geocoding when you save, follows the site if it moves, and can be typed over by clicking it; clear it to go back to automatic. Existing sites are filled in at startup. The API exposes `address` and `addressAuto`. Set `LITEMAP_AUTO_ADDRESS=0` to turn lookups off.
- 3D tent builder: **Build a tent…** in the Tents section of the object catalog, and **Open tent builder…** in the inspector for any placed tent. Set width and length, roof style (pyramid, hip or gable), leg and peak heights, bay spacing, sidewalls per side (open, solid, windows or clear) and fabric colour in a 3D preview you can orbit and zoom. The builder also works out footprint, roof fabric area, sidewall length and area, leg and ballast block counts, and interior volume. Unchanged settings follow the tent size automatically.
- **3D** switch: stands every tent up on the map (roof, sidewalls, legs and ballast blocks), tilts the map, and lets you tilt it further by right-dragging.
- Tent skins now use the builder settings, so the top-down plan shows the same roof style, bays and legs as the 3D model, plus a band along each sidewall.
- 90 stock tent sizes in three catalog groups: frame and canopy tents (10×10 to 40×160 ft), clearspan structures (50×50 to 120×300 ft) and metric clearspans (10×10 to 40×100 m). Existing tent ids are unchanged. Stages and dance floors move to their own **Stages & floors** group. The builder's stock size list is grouped the same way.
- Clearspans from 10 m (33 ft) wide default to 5 m bays, and tents over 80 ft wide to 14 ft legs.
- **3D Modeler** page at `/modeler`: the tent builder as a full workspace with a ballast switch and an export pipeline. **Save to LiteMap** keeps the model in a library, **Place on map** puts it on a site as a 3D-capable tent reference (also listed under **My models**), and **Download .glb** exports a glTF binary for other 3D tools with the editable recipe embedded so it can be imported again. New REST endpoints `/api/v1/models` (CRUD) and `/api/v1/models/{id}/glb`.
- New `tent-custom` catalog template, for tents of any size. Placed tents accept `reference.tent` (`roof`, `eave`, `peak`, `bay`, `walls`) in the REST API, and it is validated.
- Local catalog: put your own objects (for example your company's tent line, with roof style, heights and walls) in `data/catalog.json` and they appear first in the object list and the builder's stock sizes, and are accepted by the API. The `data/` folder is git-ignored, so the list stays private.
- Online demo of the 3D Modeler at https://248tech.github.io/litemap/modeler/ (editing and file export; saving and placing need a LiteMap server). Rebuild it with `node scripts/build-pages.mjs`.

### Changed
- Map labels shrink as you zoom out, and fade away when the object they belong to is too small on screen to hold them. The selected object keeps its label.

## [1.0.0] - 2026-11-09

First public release.

### Measuring and layout
- Distance and area tools with per-segment labels, running totals, vertex snapping and undo.
- To-scale reference catalog: tents from 10×10 to 100×200 ft, stages, vehicles, trailers, containers, equipment, site furniture, sports courts and fields, and custom shapes, each with a clearance setting.
- Site fit: *Will it fit?*, *Largest fit*, and *How many fit?* (grid packing).
- Pins, text boxes, freehand drawing, notes and labels.

### Uploaded objects
- Upload, paste or drop an image. The object is isolated and cropped in the browser: U²-Net AI for photos (multi-threaded, with a mirrored pass and guided-filter edge snapping), colour keying for plain backgrounds, or the image's existing transparency.
- Click to pick the object or drag a box around it; set a real width or length, or stretch to exact dimensions.
- Saved to an object library and reusable on any site.

### Imagery
- Overlays: Esri World Imagery and Wayback, USDA NAIP, 3-inch county aerials, NASA GIBS, and custom XYZ or ArcGIS layers.
- Capture-date lookup that ranks sources newest-first at the map center.
- Optional SkyFi commercial archive search.
- Enhance: artifact-free sharpening, or in-browser AI super-resolution.

### Platform
- OpenAPI 3.1 REST API with Swagger UI, API-key auth and CORS.
- Embeddable iframe with read-only mode and a `postMessage` API.
- Saved sites showing their last-saved date; GeoJSON and CSV export; static satellite snapshots.
- Zero runtime dependencies, Node ≥ 22.9, Dockerfile included.

[Unreleased]: https://github.com/248Tech/litemap/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/248Tech/litemap/releases/tag/v1.4.0
[1.3.1]: https://github.com/248Tech/litemap/releases/tag/v1.3.1
[1.3.0]: https://github.com/248Tech/litemap/releases/tag/v1.3.0
[1.1.0]: https://github.com/248Tech/litemap/releases/tag/v1.1.0
[1.0.0]: https://github.com/248Tech/litemap/releases/tag/v1.0.0
