# Changelog

All notable changes to **StitchLens** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Expandable editor workspace layouts (`Split`, `Wide`, `Focus`), editor font size controls, compact collapsible/dockable outline HUD, and automated `web-docshots` screenshot capture harness.
- Support for multi-part prong joining (`sc in next N st on the third toe`, `on the big feather part`) with automatic sibling-prong synthesis (cloning referenced pieces such as taller center feathers) and flat webbed 3D contour shaping.
- Support for `+`-separated same-stitch clusters (`hdc + 2 dc + trc + 2 dc + hdc in next st`), multi-stitch fan phrases (`2 hdc in next 2 st`), `repeat N st` counts, round-specific stitch anchors (`slst in the 2nd stitch of round 2`), and mid-round `chain N, turn, start in second ch from hook` leaf stems.
- Automatic cylindrical 3D tube wrapping and gathered-crown shaping for flat-worked panels with edge-joining instructions (`Join the edges: ... first and last rows together` and `close the top` / `pull the yarn to close the hole`).
- Support for mid-round chain spurs (`ch N, start in second ch from hook, sc in next M st, slst in the Nth stitch of the last round`), typed skip targets (`skip slst`), and automatic stripping of inline parenthetical commentary notes (restoring missing clause separators while preserving repeat groups).
- Support for natural-language web-pattern phrasing: `start N sc in a magic ring`, `sc in all N st`, `1 sc in all/next N st`, `inc N times`, `(sc in next 2 st, dec) repeat 2 times`, `repeat this N times`, and inline descriptive prefixes before a colon (e.g., `going through both layers: sc in next 3 st`).
- Support for standalone natural yarn color lines (`Use dark pink yarn`, `Use pink yarn`, `Switch to brown yarn`, `Start with green yarn and crochet a chain`, `Change to blue yarn (photo 3-4)`) with shade-qualified color resolution, strict `isYarnColorPhrase` filtering, trailing parenthetical note stripping, and syntax highlighting.
- Classification of safety-eye placement lines (`Attach the eyes by putting the safety eyes...`) as `embroider` timeline milestones.
- Updated in-app Pattern Syntax & Shorthand Guide (`SyntaxGuideDialog`) with web-pattern phrasing, repeat syntax, `+`-clusters, multi-prong joins, cutout spurs, tube seams, and natural yarn color examples.
- Extracted pure Three.js `viewportGeometry` builders with dedicated unit tests.

### Fixed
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
