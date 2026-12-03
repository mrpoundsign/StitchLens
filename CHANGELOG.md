# Changelog

All notable changes to **StitchLens** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.0.13] - 2026-12-03

### Fixed
- Fixed flat-row scalloped shell, `chain_space` fan, and V-stitch seeding in `solver.ts` (`seedFlatPiece` and `buildDistanceConstraints`): arches 3+ sibling shells and `chain_space`-anchored rows directly above their parent anchors (with gentle alternating Z-ruffle), fans shared-parent V-stitch legs, caps sequential rest length adjacent to 1-chain spaces (`0.52`), and tightens `chain_space` post compliance (`0.018`) to eliminate stretched horizontal `sl st` / `dc` posts on flat rose strips.
- Improved area-aware row wrapping in `layoutExplodedPiecesGrid` so wide flat strips sit cleanly above smaller companion pieces (such as `Calyx` and `Leaf` in Exploded View), and added regression assertions in `compilerAndPhysics.test.ts` verifying realistic strip width and tight `chain_space` post distances.

## [0.0.12] - 2026-12-03

### Added
- **Exploded View** mode (`solver.ts`, `sim.worker.ts`, `CrochetViewport.ts`, `App.tsx`) for patterns with piece or edge attachments (`@attach`, `@glue`, `@seam`, `@coil`, floral wire `@stem`s, and `tubeSeam` cylindrical joins): lays all pieces out separately in a centered XZ grid with bottoms aligned on `Y = 0`, uncoils rolled strips, unrolls seamed tubes flat, hides wire stems, dynamically scales camera distance and far-plane framing, and exposes an **Exploded** toggle button in the top HUD (and **Exploded View** toggle in the **View** popover) whenever `hasPatternAttachments(compiled)` is true.
- Preserved Exploded View state in shareable `#z=` URLs (`e?: 1` in `shareCodec.ts`), added exploded state to `computeGraphFingerprint` and Web Worker payloads, and added unit tests in `compilerAndPhysics.test.ts` covering attachment detection, disjoint exploded piece layouts, uncoiled rose strips, and flat-unrolled tube-seam beanies.

## [0.0.11] - 2026-12-02

### Added
- Support for traditional North American / Yarnspirations-style printed crochet patterns across `parser.ts` and `syntaxHighlight.tsx`: colon-less and period-ended piece headers (`Body`, `Ears (make 2).`), hard-wrapped PDF continuation line rejoining (mid-clause breaks and wrapped trailing counts), ordinal round/row headers and `to`/`and` ranges (`1 rnd:`, `2nd rnd:`, `3rd to 5th rnds:`, `9th and 10th rnds:`, `1st row:`), yarn/setup-prefixed foundation lines (`With MC, ch 2.`, `Leaving long end..., with MC, ch 6. Join with sl st to first ch...`), period-delimited stitch clauses and bare trailing counts (`. 18 sc.`, `. 12 sts.`), `Rep from * around` repeats, `once`/`twice`/`thrice` multipliers, `2 sc in each sc around` per-parent fans, `1 sc in each of last N sc`, and milestone classification for `Secure safety eyes...` / `With pink yarn, embroider...`.
- Added synthetic compiler, physics, and syntax-highlighting unit test in `compilerAndPhysics.test.ts` covering printed Yarnspirations conventions, `ch 2` ring starts, and tubular joined-round limbs.

### Fixed
- Compiled classic `ch 2` + `N sc in 2nd ch from hook` starts as closed single-chain magic-ring substitutes in round mode (`virtualHook.ts`, centered at `(0, 0, 0)` in `solver.ts`) and as single-chain fans in flat-row mode instead of stacking stitches linearly.
- Prevented decreasing and constant-count multi-round `sc` `joined_rounds` pieces (such as joined foundation-chain legs/tubes) from being flattened as lace motifs in `solver.ts`, placed foundation ring-join slip stitches directly on the foundation chain ring, and enabled upward Y growth enforcement on stitches anchored to unnumbered foundation chains.

## [0.0.10] - 2026-12-02

### Added
- Enriched `"Color: Stitch Type"` mode (`viewportGeometry.ts`) with distinct colors for increases (`inc`), decreases (`dec`), `BLO`/`FLO` loop modifiers, and `FP`/`BP` post stitches (with adjusted `hdc`/`tr` contrast) and updated the in-viewport legend card (`App.tsx`).
- Interactive URL following in the Pattern Editor (`src/utils/editorLinks.ts`): syntax-highlighted `http(s)` links (`.syn-url`) in comments and craft notes, direct `Ctrl+Click` / `⌘+Click` link opening, and a 1-click hover/caret link popover (`Open <host/path> ↗`), with unit tests (`editorLinks.test.ts`).
- Verified original source links (`sourceCredit`, `sourceUrl`, and `# Source:` line 1 comments) across all 12 bundled starter patterns in `catalog.ts` and `index.html`, and updated *The Mary Frances Knitting and Crocheting Book* (1918) to Project Gutenberg eBook `#52396` and Hyperbolic Coral Reef to `https://crochetcoralreef.org/`.
- Added the assembled 9-piece `CC0-1.0` **Pocket Dragon Plushie (Assembled Showcase)** (`starlight_dragon_plushie`) with live 3D `Attach` assembly, tapestry belly colorwork, gold bobble spine spikes, `FLO` collar, paused/resumed body rounds, flat `BLO` mixed-height wings, 3-toe prong-joined feet, partial-round horns, and a chain-spur spade tail, plus its `960x600` landing gallery thumbnail (`starlight_dragon_plushie.png`).

### Fixed
- Fixed the `rolled_rose_bouquet` Calyx regression: single-stitch `in same st` / `en el mismo pt` operations (`[sc, ch 3, sl st in same st] x 5`) now reuse the previous consumed parent stitch instead of consuming a new parent (`virtualHook.ts`), magic-ring stem attachments center symmetrically across all Row 1 stitches, and same-parent chain-arch loops seed radially outward as 5 pointed sepals (refreshed `rolled_rose_bouquet.png`).
- Fixed natural-language web pattern parsing for operational parenthetical skip clauses (`ch 22 (skip 22 st)`), omitted stitch units at the end of `in next N` / `in all N` clauses (`sc in next 26`), unbalanced double-paren count typos (`( (36)`), and resuming paused pieces across intervening sub-pieces (e.g., `Body` Rnd 1–33 → `Mouth` Rnd 1–8 → `Body` Rnd 34–41).
- Seeded trailing partial finishing rounds directly above their parent rim without forcing closed perimeter ring constraints (`solver.ts`), selected the full preceding base rim when surface-attaching pieces ending in partial finishing rounds, and enabled shaped-contour seeding for concentrated asymmetric boot/foot decrease rounds.

## [0.0.9] - 2026-12-02

### Added
- Pre-rendered 3D yarn preview thumbnails (`public/screenshots/examples/*.png`) embedded directly on all 11 CC0 & public-domain starter pattern cards on the GitHub Pages landing gallery (`index.html`), plus `npm run screenshots:examples`.
- Color-coded `SyntaxGuideDialog` with four themed accent cards (`Pieces`, `Stitches`, `Notes`, `Colorwork`), an interactive Editor Key color legend, and live syntax-highlighted code pills matching the Pattern Editor.
- Expandable editor workspace layouts (`Split`, `Wide`, `Focus`), editor font size controls, compact collapsible/dockable outline HUD, and automated `web-docshots` screenshot capture harness.
- Multi-part prong joining (`sc in next N st on the third toe`, `on the big feather part`) with automatic sibling-prong synthesis (cloning referenced pieces such as taller center feathers) and flat webbed 3D contour shaping.
- Support for `+`-separated same-stitch clusters (`hdc + 2 dc + trc + 2 dc + hdc in next st`), multi-stitch fan phrases (`2 hdc in next 2 st`), `repeat N st` counts, round-specific stitch anchors (`slst in the 2nd stitch of round 2`), mid-round `chain N, turn, start in second ch from hook` leaf stems, `into`/`sl st` target phrasing (`Sl st into 2nd Ch from hook`, `sl st into next sl st`), `sl st into the first sc` joins, multi-line chain-spur round continuations (5-point stars), and trailing `in a magic ring` targets on mixed-height 1-round motifs (hearts).
- Automatic cylindrical 3D tube wrapping and gathered-crown shaping for flat-worked panels with edge-joining instructions (`Join the edges: ... first and last rows together` and `close the top` / `pull the yarn to close the hole`).
- Support for mid-round chain spurs (`ch N, start in second ch from hook, sc in next M st, slst in the Nth stitch of the last round`), typed skip targets (`skip slst`), and automatic stripping of inline parenthetical commentary notes (including notes before inline colons like `(photo 3-4): sc 6`).
- Support for natural-language web-pattern phrasing: `start N sc in a magic ring`, `sc in all N st`, `1 sc in all/next N st`, `inc N times`, `(sc in next 2 st, dec) repeat 2 times`, `repeat this N times`, and inline descriptive prefixes before a colon (e.g., `going through both layers: sc in next 3 st`).
- Support for standalone natural yarn color lines (`Use dark pink yarn`, `Use pink yarn`, `Switch to brown yarn`, `Start with green yarn and crochet a chain`, `Change to blue yarn (photo 3-4)`) with shade-qualified color resolution, strict `isYarnColorPhrase` filtering, trailing parenthetical note stripping, and syntax highlighting.
- Classification of safety-eye placement lines (`Attach the eyes by putting the safety eyes...`) as `embroider` timeline milestones.
- Extracted pure Three.js `viewportGeometry` builders with dedicated unit tests.

### Fixed
- Fixed multi-line chain-spur star geometry (preventing Point 1 from colliding with Point 2 and keeping flat joined star points coplanar in XZ with radial tips) and kept 1-round mixed-height magic-ring motifs (`Mini heart`) flat in XZ with lobe radius modulation.
- Removed skipped parent stitches from `flatBoundary` during flat-row `skip` ops (`ch 9, skip next 9 st`), interpolated mid-row chain bridges across skipped columns, alternated flat `BLO`/`FLO`/post ribbing relief without monotonic Z drift, and relaxed flat turning-chain rest lengths.
- Added flat botanical/lace motif seeding (preventing mixed-height leaves from rolling into cones), separated `currentRoundQueue` from `spiralQueue` to prevent corkscrew self-anchors on multi-part join rounds, and folded empty 0-row container headers onto the following piece.
- Added shaped-contour and mid-round chain-spur 3D seeding with Taubin anti-zigzag smoothing, natural pre-spur spiral stitch lean, on-axis wing alignment, and realistic spur turning-chain / anchor slip-stitch rest lengths so winged and bilaterally shaped amigurumi render with plump domes, level symmetric wings, and clean tension.
- Buffered leading title and note prose before the first piece header onto the first compiled piece, preventing a phantom 0-stitch `Main Piece` from offsetting all subsequent pieces.
- Auto-cleared stale `soloPieceId` selections and re-fitted the 3D camera automatically when replacing or pasting a new pattern, as well as re-arming camera fit on viewport mount with `zoomToCursor` enabled.
- Enabled clicking ghosted future stitches in the 3D viewport to advance the step scrubber forward.

## [0.0.8] - 2026-11-19

### Added
- Multi-buffer `localStorage` pattern tabs (`BufferBar`) with progressive upgrade, cross-tab storage synchronization, and smart buffer opening.

## [0.0.7] - 2026-11-19

### Fixed
- Seeded auto-inferred circular foundations for mid-pattern snippets on their own 360-degree ring directly below Round 1 and expanded compiler/physics unit tests.

## [0.0.6] - 2026-11-19

### Fixed
- Fixed end-of-row turning chain placement, 1-row pointed oval tip symmetry, uncrossed oval foundation right tips, and asymmetric boot toe decreases.

## [0.0.5] - 2026-11-19

### Changed
- Merged 3D yarn and diagram geometry into color/state batches for faster WebGL rendering and guarded physics re-solves behind a topological graph fingerprint.

## [0.0.4] - 2026-11-19

### Added
- Live US / UK / ES crochet dialect transcription, circular `ch N` foundation rounds, upward `+Y` round ordering, and multi-piece oval foundation chain pivoting.

## [0.0.3] - 2026-11-19

### Added
- About & Credits modal, landing page open-source pattern credits, and pattern attributions.

## [0.0.2] - 2026-11-19

### Fixed
- Aligned editor text selection, line-height metrics, and scrolling across the syntax-highlighted backdrop and textarea via a shared CSS grid container, and seeded round-to-flat hybrid pieces in 3D cylindrical coordinates.

## [0.0.1] - 2026-11-18

### Added
- Initial release of StitchLens: interactive 3D crochet pattern compiler, XPBD yarn-physics solver, Plush Yarn and Diagram 3D viewports, step-by-step hook scrubber, syntax highlighting with live diagnostics, multi-piece HUD, and 11 CC0 / public-domain starter patterns.
