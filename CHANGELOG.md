# Changelog

All notable changes to **StitchLens** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Support for mid-round chain spurs (`ch N, start in second ch from hook, sc in next M st, slst in the Nth stitch of the last round`), typed skip targets (`skip slst`), and automatic stripping of inline parenthetical commentary notes (restoring missing clause separators while preserving repeat groups).
- Support for natural-language web-pattern phrasing: `start N sc in a magic ring`, `sc in all N st`, `1 sc in all/next N st`, `inc N times`, `(sc in next 2 st, dec) repeat 2 times`, `repeat this N times`, and inline descriptive prefixes before a colon (e.g., `going through both layers: sc in next 3 st`).
- Support for standalone natural yarn color lines (`Use dark pink yarn`, `Use pink yarn`, `Switch to brown yarn`) with shade-qualified color resolution (`dark pink`, `light pink`, etc.), strict `isYarnColorPhrase` filtering, and syntax highlighting.
- Classification of safety-eye placement lines (`Attach the eyes by putting the safety eyes...`) as `embroider` timeline milestones.
- Updated in-app Pattern Syntax & Shorthand Guide (`SyntaxGuideDialog`) with web-pattern phrasing, repeat syntax, and natural yarn color examples.
- Extracted pure Three.js `viewportGeometry` builders with dedicated unit tests.

### Fixed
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
