import { describe, expect, it } from 'vitest';
import { compilePattern } from '../compiler/virtualHook';
import { isYarnColorPhrase, resolveYarnColor } from '../parser/colors';
import {
  detectPatternDialect,
  transcribePatternDialect,
} from '../parser/transcribeDialect';
import { hasPatternAttachments, solveStitchGeometry } from '../physics/solver';
import { EXAMPLE_PATTERNS } from '../../examples/catalog';
import { computeGraphFingerprint } from '../../ui/App';
import { highlightPatternLine } from '../../ui/syntaxHighlight';
import { decodeShareHash, encodeShareHash } from '../../utils/shareCodec';

describe('StitchLens Core Compiler & XPBD 3D Geometry', () => {
  it('compiles the exact partial MS Word screenshot snippet (starting mid-pattern at Row 3!)', () => {
    const rawScreenshotText = `
3. Chain, turn, 2 inc (4)
4. Chain, turn, inc, 2 sc, inc (6)
5. Chain, turn, inc, 4sc, inc (8)
6. Chain, turn, inc, 6 sc, inc (10)
7. 10 sc (10)
8. 10 sc (10)
9. 10 sc (10)
10. 10 sc (10)
11. Dec, 6 sc, dec (8)
12. Sl st, sc, hdc, 2 dc, hdc, sc, sl st

CC: to grey, sc a border around and do 2 sc at the corners
Embroider the details of the shield onto the piece

Sword:
1. 6 sc in a magic ring
`;

    const compiled = compilePattern(rawScreenshotText);
    const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
    expect(errors).toEqual([]);

    // Two pieces: Main Piece (Shield) and Sword
    expect(compiled.pieces.length).toBe(2);
    expect(compiled.pieces[1].name).toBe('Sword');
    expect(compiled.pieces[1].workMode).toBe('spiral_rounds');

    // Check implicit turns were inferred on Rows 7-12
    const shieldRows = compiled.rows.filter((r) => r.pieceId === compiled.pieces[0].id);
    const row7 = shieldRows.find((r) => r.rowNumber === 7);
    const row12 = shieldRows.find((r) => r.rowNumber === 12);
    const borderRow = shieldRows.find((r) => r.isBorder);

    expect(row7?.implicitTurn).toBe(true);
    expect(row7?.emittedStitchCount).toBe(10);
    expect(row12?.implicitTurn).toBe(true);
    expect(row12?.emittedStitchCount).toBe(8);
    expect(borderRow).toBeDefined();
    expect(borderRow!.emittedStitchCount).toBeGreaterThan(20);

    // Check Embroidery milestone note captured cleanly
    expect(compiled.annotations.some((a) => a.kind === 'embroider')).toBe(true);

    // Verify 3D geometry solves without NaNs and Row 12 center dc arches higher than outer sl_st!
    const geom = solveStitchGeometry(compiled);
    for (let i = 0; i < geom.positions.length; i++) {
      expect(Number.isFinite(geom.positions[i])).toBe(true);
    }

    const row12Stitches = compiled.stitches.filter(
      (s) =>
        s.pieceId === compiled.pieces[0].id &&
        s.rowNumber === 12 &&
        !s.isTurningChain
    );
    expect(row12Stitches.length).toBe(8);
    const outerSlStY = geom.positions[row12Stitches[0].id * 3 + 1];
    const centerDcY = geom.positions[row12Stitches[3].id * 3 + 1];
    expect(centerDcY).toBeGreaterThan(outerSlStY + 0.8);
  });

  it('compiles and solves all 12 CC0 & Public-Domain starter patterns with zero errors or warnings', () => {
    for (const example of EXAMPLE_PATTERNS) {
      expect(example.sourceCredit?.trim().length).toBeGreaterThan(0);
      expect(example.sourceUrl).toMatch(/^https:\/\//);
      expect(example.patternText).toContain(example.sourceUrl!);
      const compiled = compilePattern(example.patternText, { dialect: example.dialect });
      const issues = compiled.diagnostics.filter(
        (d) => d.severity === 'error' || d.severity === 'warning'
      );
      expect(issues, `Issues in ${example.id}: ${JSON.stringify(issues)}`).toEqual([]);
      expect(compiled.stitches.length).toBeGreaterThan(6);

      const geom = solveStitchGeometry(compiled);
      expect(geom.positions.length).toBe(compiled.stitches.length * 3);
      for (let i = 0; i < geom.positions.length; i++) {
        expect(Number.isFinite(geom.positions[i]), `Non-finite coord in ${example.id}`).toBe(true);
      }
    }
  });

  it('verifies geometric shape invariants (flat swatch planarity, 3D sphere volume, coiled rose compactness)', () => {
    // 1. Flat swatch should remain near-planar in Z AND rectangular (Row 1 centered straight under Row 6!)
    const swatchEx = EXAMPLE_PATTERNS.find((e) => e.id === 'flat_swatch_sampler')!;
    const swatchComp = compilePattern(swatchEx.patternText);
    const swatchGeom = solveStitchGeometry(swatchComp);
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < swatchComp.stitches.length; i++) {
      const z = swatchGeom.positions[i * 3 + 2];
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    expect(maxZ - minZ).toBeLessThan(0.8);

    const row1Sc = swatchComp.stitches.filter((s) => s.rowNumber === 1 && s.kind === 'sc');
    const row6Sc = swatchComp.stitches.filter((s) => s.rowNumber === 6 && s.kind === 'sc');
    const meanX1 =
      row1Sc.reduce((acc, s) => acc + swatchGeom.positions[s.id * 3], 0) / row1Sc.length;
    const meanX6 =
      row6Sc.reduce((acc, s) => acc + swatchGeom.positions[s.id * 3], 0) / row6Sc.length;
    expect(Math.abs(meanX1 - meanX6)).toBeLessThan(0.6);
    // And each stitch in Row 1 should align vertically with its foundation chain anchor (no diagonal crossing!)
    for (const st of row1Sc) {
      const ancId = st.anchors[0].targetStitchId;
      expect(
        Math.abs(swatchGeom.positions[st.id * 3] - swatchGeom.positions[ancId * 3])
      ).toBeLessThan(0.75);
    }

    // 2. Amigurumi sphere should have substantial 3D extent along X, Y, and Z
    const sphereEx = EXAMPLE_PATTERNS.find((e) => e.id === 'amigurumi_sphere')!;
    const sphereComp = compilePattern(sphereEx.patternText);
    const sphereGeom = solveStitchGeometry(sphereComp);
    const bounds = computeBounds(sphereGeom.positions);
    const spanX = bounds.max[0] - bounds.min[0];
    const spanY = bounds.max[1] - bounds.min[1];
    const spanZ = bounds.max[2] - bounds.min[2];
    expect(spanX).toBeGreaterThan(4);
    expect(spanY).toBeGreaterThan(4);
    expect(spanZ).toBeGreaterThan(4);

    // 3. Rolled Rose should coil its 28-chain strip into a compact 3D flower head
    const roseEx = EXAMPLE_PATTERNS.find((e) => e.id === 'rolled_rose_bouquet')!;
    const roseComp = compilePattern(roseEx.patternText);
    const roseGeom = solveStitchGeometry(roseComp);
    const stripPiece = roseComp.pieces.find((p) => p.id === 'rose_strip')!;
    let rMinX = Infinity;
    let rMaxX = -Infinity;
    for (const id of stripPiece.stitchIds) {
      rMinX = Math.min(rMinX, roseGeom.positions[id * 3]);
      rMaxX = Math.max(rMaxX, roseGeom.positions[id * 3]);
    }
    // Uncoiled 28-chain strip would span ~26 units in X; coiled rose head spans < 10 units!
    expect(rMaxX - rMinX).toBeLessThan(10);

    // 4. Vintage Medallion (1918) should lie flat in XZ plane, distribute Rnd 1 around the ch-6 ring,
    //    and anchor Rnd 3 valley slip stitches into Rnd 2's sc stitches (not Arch #1's chains!)
    const medEx = EXAMPLE_PATTERNS.find((e) => e.id === 'vintage_medallion_1918')!;
    const medComp = compilePattern(medEx.patternText);
    const medGeom = solveStitchGeometry(medComp);
    const medBounds = computeBounds(medGeom.positions);
    expect(medBounds.max[1] - medBounds.min[1]).toBeLessThan(1.5);

    const rnd1Sc = medComp.stitches.filter((s) => s.rowNumber === 1 && s.kind === 'sc');
    const uniqueRingAnchors = new Set(rnd1Sc.map((s) => s.anchors[0]?.targetStitchId));
    expect(uniqueRingAnchors.size).toBe(6);

    const rnd3ValleySlips = medComp.stitches.filter(
      (s) => s.rowNumber === 3 && s.kind === 'sl_st' && !s.isTurningChain
    );
    expect(rnd3ValleySlips.length).toBe(6);
    for (const sl of rnd3ValleySlips) {
      const parentSt = medComp.stitches[sl.anchors[0].targetStitchId];
      expect(parentSt.kind).toBe('sc');
    }

    // 5. Hyperbolic Coral Reef should have balanced wave amplitude across opposite sides of the circle
    const coralEx = EXAMPLE_PATTERNS.find((e) => e.id === 'hyperbolic_coral')!;
    const coralComp = compilePattern(coralEx.patternText);
    const coralGeom = solveStitchGeometry(coralComp);
    const outerRndSts = coralComp.stitches.filter((s) => s.rowNumber === 7);
    let posSideMaxY = -Infinity;
    let posSideMinY = Infinity;
    let negSideMaxY = -Infinity;
    let negSideMinY = Infinity;
    for (const st of outerRndSts) {
      const x = coralGeom.positions[st.id * 3];
      const y = coralGeom.positions[st.id * 3 + 1];
      if (x > 0) {
        posSideMaxY = Math.max(posSideMaxY, y);
        posSideMinY = Math.min(posSideMinY, y);
      } else {
        negSideMaxY = Math.max(negSideMaxY, y);
        negSideMinY = Math.min(negSideMinY, y);
      }
    }
    const posAmp = posSideMaxY - posSideMinY;
    const negAmp = negSideMaxY - negSideMinY;
    expect(posAmp).toBeGreaterThan(1.5);
    expect(negAmp).toBeGreaterThan(1.5);
    expect(Math.abs(posAmp - negAmp)).toBeLessThan(0.8);

    // 6. 3D Oval Pod should consume all foundation chains in Rnd 1 (none leaking into Rnd 2)
    //    and keep straight vertical walls from Rnd 3 to Rnd 5
    const ovalEx = EXAMPLE_PATTERNS.find((e) => e.id === 'oval_foot_base')!;
    const ovalComp = compilePattern(ovalEx.patternText);
    const ovalGeom = solveStitchGeometry(ovalComp);
    const rnd2Sts = ovalComp.stitches.filter((s) => s.rowNumber === 2 && !s.isTurningChain);
    for (const st of rnd2Sts) {
      const parentSt = ovalComp.stitches[st.anchors[0].targetStitchId];
      expect(parentSt.rowNumber).toBe(1);
    }
    const rnd4Sts = ovalComp.stitches.filter((s) => s.rowNumber === 4 && !s.isTurningChain);
    for (const st of rnd4Sts) {
      const ancId = st.anchors[0].targetStitchId;
      const dx = Math.abs(ovalGeom.positions[st.id * 3] - ovalGeom.positions[ancId * 3]);
      const dz = Math.abs(ovalGeom.positions[st.id * 3 + 2] - ovalGeom.positions[ancId * 3 + 2]);
      expect(Math.hypot(dx, dz)).toBeLessThan(0.6);
    }
  });

  it('parses natural-language English assembly & click-to-pin sentences', () => {
    const englishAssemblyPattern = `
Head [tan]:
Rnd 1: 6 sc in MR (6)
Rnd 2: 6 inc (12)
Rnd 3: [sc, inc] x 6 (18)

Left Ear [brown]:
Rnd 1: 6 sc in MR (6)

Right Ear [brown]:
Rnd 1: 6 sc in MR (6)

Attach Left Ear to left of Head at Rnd 3
Attach Right Ear to Head at Rnd 3, Stitch 4
`;
    const compiled = compilePattern(englishAssemblyPattern);
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.assemblies.length).toBe(2);
    expect(compiled.assemblies[0].kind).toBe('attach');
    expect(compiled.assemblies[1].kind).toBe('attach');
  });

  it('flags stitch-count mismatches accurately when pattern math disagrees with (N)', () => {
    const broken = `
Rnd 1: 6 sc in MR (6)
Rnd 2: [sc, inc] x 5 (18)
`;
    const compiled = compilePattern(broken);
    const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
    expect(errors.length).toBe(1);
    expect(errors[0].line).toBe(3);
    expect(errors[0].message).toContain('declares (18)');
    expect(errors[0].message).toContain('15');
    expect(errors[0].fixAction).toEqual({
      kind: 'update_declared_count',
      expectedCount: 15,
    });
  });

  it('supports UK crochet dialect translation (UK dc -> US sc, UK tr -> US dc)', () => {
    const ukPattern = `
Rnd 1: 6 dc in MR (6)
Rnd 2: 6 tr in each st around (6)
`;
    const compiled = compilePattern(ukPattern, { dialect: 'UK' });
    const nonRing = compiled.stitches.filter((s) => s.kind !== 'magic_ring');
    expect(nonRing.slice(0, 6).every((s) => s.kind === 'sc')).toBe(true);
    expect(nonRing.slice(6, 12).every((s) => s.kind === 'dc')).toBe(true);
  });

  it('supports Spanish (ES) crochet dialect terms (pb, pa, pma, aum, dism, am)', () => {
    const esPattern = `
Cabeza:
1. 6 pb en am (6)
2. 6 aum (12)
3. (pb, aum) x 6 (18)
4. (pb, dism) x 6 (12)
`;
    const compiled = compilePattern(esPattern, { dialect: 'ES' });
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.pieces.length).toBe(1);
    expect(compiled.pieces[0].stitchIds.length).toBe(1 + 6 + 12 + 18 + 12);
  });

  it('treats any line with an unrecognized beginning as a freeform comment/note with 0 warnings', () => {
    const freeformPattern = `
Legs (make 2):
Colour: Golden Brown
This is a completely freeform note without # or // or Note: prefix!
1. Chain 7
2. Starting in 2nd chain from hook: inc, 4sc, inc x 2, 4sc, inc (16)
For the second leg, make 2 more sc and join to the first leg at stitch 10.
Remember to hide the yarn tail inside the piece when done.
`;
    const compiled = compilePattern(freeformPattern);
    const warningsOrErrors = compiled.diagnostics.filter(
      (d) => d.severity === 'error' || d.severity === 'warning'
    );
    expect(warningsOrErrors).toEqual([]);
    expect(compiled.pieces.length).toBe(1);
    expect(compiled.pieces[0].stitchIds.length).toBe(7 + 16);
    expect(compiled.annotations.length).toBe(3);
    expect(compiled.annotations.every((a) => a.kind === 'note')).toBe(true);
  });

  it('partitions per-piece stitch ID ranges and syntax-highlights pattern lines', () => {
    const multiPiece = `
First Part:
1. 6 sc in a magic ring (6)
2. 6 inc (12)

Second Part:
1. 5 sc in a magic ring (5)
Freeform reminder at the end
`;
    const compiled = compilePattern(multiPiece);
    expect(compiled.pieces.length).toBe(2);
    const [p1, p2] = compiled.pieces;
    expect(p1.stitchIds.length).toBe(1 + 6 + 12);
    expect(p2.stitchIds.length).toBe(1 + 5);
    expect(p1.stitchIds[0]).toBe(0);
    expect(p1.stitchIds[p1.stitchIds.length - 1]).toBe(18);
    expect(p2.stitchIds[0]).toBe(19);
    expect(p2.stitchIds[p2.stitchIds.length - 1]).toBe(24);

    // Syntax highlighter classifies piece headers, numbered rows, and freeform comment lines
    const headerNode = highlightPatternLine('First Part:', 0);
    const rowNode = highlightPatternLine('1. 6 sc in a magic ring (6)', 1);
    const freeformNode = highlightPatternLine('Freeform reminder at the end', 5);
    expect(headerNode).toBeTruthy();
    expect(rowNode).toBeTruthy();
    expect(freeformNode).toBeTruthy();
  });

  it('infers spiral_rounds (no implicit turns) for joined-limb / FLO-attached pieces without turns, and only flags true flat pieces', () => {
    const joinedAndFlatPattern = `
Torso Tube:
11. Make 10 sc in each leg for a total of 20 sc (20)
12. 6 sc, FLO: (sc, inc) x 4, 6 sc (24)
13. 6 sc, (2 sc, inc) x 4, 6 sc (28)

Ruffle Trim:
1. 24 sc (24)
2. 24 sc (24)

Flat Pennant:
1. Ch 2
2. Increase in 2nd chain from hook (2)
3. Ch, turn, 2 inc (4)
4-7. 8 sc (8)
`;
    const compiled = compilePattern(joinedAndFlatPattern);
    const torsoPiece = compiled.pieces.find((p) => p.id === 'torso_tube')!;
    const rufflePiece = compiled.pieces.find((p) => p.id === 'ruffle_trim')!;
    const pennantPiece = compiled.pieces.find((p) => p.id === 'flat_pennant')!;

    expect(torsoPiece.workMode).toBe('spiral_rounds');
    expect(rufflePiece.workMode).toBe('spiral_rounds');
    expect(pennantPiece.workMode).toBe('flat_rows');

    const implicitRows = compiled.rows.filter((r) => r.implicitTurn);
    // Only Flat Pennant rows 4-7 should have implicit turns! Torso Tube and Ruffle Trim have 0 implicit turns.
    expect(implicitRows.every((r) => r.pieceId === 'flat_pennant')).toBe(true);
    expect(implicitRows.length).toBe(4);
  });

  it('seeds round-to-flat hybrid pieces (like a dome hood with back-and-forth flap rows) as a compact 3D dome instead of a wide flat fan', () => {
    const hoodAndPouch = `
Dome Hood:
Colour: Gold
@stuffed false
1. 6 sc in a magic ring (6)
2. 6 inc (12)
3. (sc, inc) x 6 (18)
4. (2 sc, inc) x 6 (24)
5. (3 sc, inc) x 6 (30)
6-9. 30 sc (30)
10. 12 sc, ch, turn (12)
11. 12 sc, ch, turn (12)
12. 12 sc (12)

Side Pouch:
Colour: Tan
@stuffed false
1. 6 sc in a magic ring (6)
2. 6 sc (6)
3. (2 sc, inc) x 2 (8)
`;
    const compiled = compilePattern(hoodAndPouch);
    const geom = solveStitchGeometry(compiled);
    const [hoodPiece, pouchPiece] = compiled.pieces;

    let hoodMinX = Infinity;
    let hoodMaxX = -Infinity;
    let hoodMinZ = Infinity;
    let hoodMaxZ = -Infinity;
    for (const id of hoodPiece.stitchIds) {
      hoodMinX = Math.min(hoodMinX, geom.positions[id * 3]);
      hoodMaxX = Math.max(hoodMaxX, geom.positions[id * 3]);
      hoodMinZ = Math.min(hoodMinZ, geom.positions[id * 3 + 2]);
      hoodMaxZ = Math.max(hoodMaxZ, geom.positions[id * 3 + 2]);
    }
    // Dome Hood (30 sc circumference) should have diameter ~9-12 units in both X and Z, NOT a 30-unit flat sheet!
    expect(hoodMaxX - hoodMinX).toBeLessThan(15);
    expect(hoodMaxZ - hoodMinZ).toBeGreaterThan(7);

    // And Dome Hood's bounding box must not overlap Side Pouch's bounding box in the kit grid
    let pouchMinX = Infinity;
    for (const id of pouchPiece.stitchIds) {
      pouchMinX = Math.min(pouchMinX, geom.positions[id * 3]);
    }
    expect(pouchMinX).toBeGreaterThan(hoodMaxX + 2);

    // Every "ch" at the end of Rows 10 and 11 ("12 sc, ch, turn") must be marked `isTurningChain = true`,
    // and Row 11 and Row 12 must have exactly 12 non-turning stitches stacked directly over the 12 flap stitches (zero stray cross-cap stitches)!
    const flapTurningChains = compiled.stitches.filter(
      (s) => s.pieceId === hoodPiece.id && s.rowNumber >= 10 && s.kind === 'ch'
    );
    expect(flapTurningChains.length).toBe(2);
    expect(flapTurningChains.every((s) => s.isTurningChain)).toBe(true);

    for (const rNum of [10, 11, 12]) {
      const rowStitches = compiled.stitches.filter(
        (s) => s.pieceId === hoodPiece.id && s.rowNumber === rNum && !s.isTurningChain
      );
      expect(rowStitches.length).toBe(12);
      for (let i = 0; i < rowStitches.length - 1; i++) {
        const a = rowStitches[i].id;
        const b = rowStitches[i + 1].id;
        const stepDist = Math.hypot(
          geom.positions[b * 3] - geom.positions[a * 3],
          geom.positions[b * 3 + 1] - geom.positions[a * 3 + 1],
          geom.positions[b * 3 + 2] - geom.positions[a * 3 + 2]
        );
        expect(stepDist).toBeLessThan(1.65);
      }
    }
  });

  it('transcribes pattern text between US, UK, and ES dialects while preserving comments, notes, and identical 3D stitch counts', () => {
    const usPattern = `
# Header comment with sc and dc that must not be touched
Shield [royal]:
1. 6 sc in a magic ring (6) // inline comment with sc
2. BLO 6 inc (12)
3. (sc, hdc, 2 dc, tr, dec) x 2, sl st, ch, turn (13)
Freeform note about the single crochet border
Fasten off
`;
    const usCompiled = compilePattern(usPattern, { dialect: 'US' });
    expect(usCompiled.diagnostics).toEqual([]);

    // 1. Transcribe US -> ES
    const toEs = transcribePatternDialect(usPattern, 'US', 'ES');
    expect(toEs.replacedCount).toBeGreaterThan(8);
    expect(toEs.text).toContain('# Header comment with sc and dc that must not be touched');
    expect(toEs.text).toContain('// inline comment with sc');
    expect(toEs.text).toContain('Freeform note about the single crochet border');
    expect(toEs.text).toContain('1. 6 pb en anillo mágico (6)');
    expect(toEs.text).toContain('2. PHT 6 aum (12)');
    expect(toEs.text).toContain('3. (pb, pma, 2 pa, pad, dism) x 2, pd, cad, girar (13)');
    expect(toEs.text).toContain('Cerrar');
    expect(detectPatternDialect(toEs.text)).toBe('ES');

    const esCompiled = compilePattern(toEs.text, { dialect: 'ES' });
    expect(esCompiled.diagnostics).toEqual([]);
    expect(esCompiled.stitches.length).toBe(usCompiled.stitches.length);

    // 2. Transcribe ES -> UK
    const toUk = transcribePatternDialect(toEs.text, 'ES', 'UK');
    expect(toUk.replacedCount).toBeGreaterThan(8);
    expect(toUk.text).toContain('1. 6 dc in a magic ring (6)');
    expect(toUk.text).toContain('2. BLO 6 inc (12)');
    expect(toUk.text).toContain('3. (dc, htr, 2 tr, dtr, dec) x 2, sl st, ch, turn (13)');
    expect(toUk.text).toContain('Fasten off');
    expect(detectPatternDialect(toUk.text)).toBe('UK');

    const ukCompiled = compilePattern(toUk.text, { dialect: 'UK' });
    expect(ukCompiled.diagnostics).toEqual([]);
    expect(ukCompiled.stitches.length).toBe(usCompiled.stitches.length);

    // 3. Transcribe UK -> US
    const backToUs = transcribePatternDialect(toUk.text, 'UK', 'US');
    expect(backToUs.text).toContain('1. 6 sc in a magic ring (6)');
    expect(backToUs.text).toContain('3. (sc, hdc, 2 dc, tr, dec) x 2, sl st, ch, turn (13)');
    expect(detectPatternDialect(backToUs.text)).toBe('US');
  });

  it('compiles circular ch-30 foundation with "1sc in each stitch around (30)", R2-R8 ranges, and keeps smaller decrease rings at the top (+Y)', () => {
    const testerSnippet1 = `
chain 30
Rnd 2 1sc in each stitch around (30)
Rnd 3: 1sc in each stitch around (30)
Rnd 4: 5sc, scdec x 10, 5sc (20)
Rnd 5: 6sc, scdec x4, 6sc (16)
Rnd 6: 6sc, scdec x2, 6sc (14)
`;
    const c1 = compilePattern(testerSnippet1);
    expect(c1.diagnostics).toEqual([]);
    expect(c1.rows.map((r) => r.emittedStitchCount)).toEqual([30, 30, 30, 20, 16, 14]);

    const g1 = solveStitchGeometry(c1);
    const meanYForRow = (rowNum: number) => {
      const sts = c1.stitches.filter((s) => s.rowNumber === rowNum);
      return sts.reduce((acc, s) => acc + g1.positions[s.id * 3 + 1], 0) / sts.length;
    };
    // Each round must climb strictly upward in Y so the smaller 14-stitch ring is at the TOP!
    expect(meanYForRow(2)).toBeGreaterThan(meanYForRow(1));
    expect(meanYForRow(3)).toBeGreaterThan(meanYForRow(2));
    expect(meanYForRow(4)).toBeGreaterThan(meanYForRow(3));
    expect(meanYForRow(5)).toBeGreaterThan(meanYForRow(4));
    expect(meanYForRow(6)).toBeGreaterThan(meanYForRow(5));

    // Also verify "rnd 1: ch 30" + "R2-R8 1sc in each (30)" syntax
    const testerSnippet2 = `
rnd 1: ch 30
R2-R8 1sc in each (30)
`;
    const c2 = compilePattern(testerSnippet2);
    expect(c2.diagnostics).toEqual([]);
    expect(c2.rows.length).toBe(8);
    expect(c2.rows.every((r) => r.emittedStitchCount === 30)).toBe(true);

    // Also verify oval strap/leaf pieces and linear cords when they appear as later pieces in a multi-piece pattern!
    const multiPieceOvalTest = `
Peg Handle:
1. 6 sc in a magic ring (6)
2-4. 6 sc (6)

Thin Cord:
@stuffed false
1. Ch 21, 20 sc starting in 2nd chain from hook (20)

Oval Strap:
1. Ch 11, 9 sc in the second chain from the hook, 4 sc in the same stitch, 9 sc (22)
`;
    const c3 = compilePattern(multiPieceOvalTest);
    expect(c3.diagnostics).toEqual([]);
    const strap = c3.pieces.find((p) => p.name === 'Oval Strap')!;
    expect(strap).toBeDefined();
    // Oval Strap ("1. Ch 11, 9 sc in the second chain from the hook, 4 sc in the same stitch, 9 sc (22)"):
    // - 10 usable foundation chains (9 top/bottom spine chains + 1 tip chain)
    // - 9 sc along top of chains 1..9 (`both_loops`)
    // - 4 sc fanned into tip chain 0 (`both_loops`)
    // - 9 sc auto-pivoted along `chain_underside` of chains 1..9 (NOT 8!)
    // - 0 worked stitches anchored into other worked `sc` stitches (every `sc` anchors directly into a foundation `ch`)!
    const strapUndersideStitches = strap.stitchIds.filter((id) =>
      c3.stitches[id].anchors.some((a) => a.site === 'chain_underside')
    );
    expect(strapUndersideStitches.length).toBe(9);

    const g3 = solveStitchGeometry(c3);
    const strapWorked = strap.stitchIds.filter(
      (id) => c3.stitches[id].kind !== 'ch' && !c3.stitches[id].isTurningChain
    );
    expect(strapWorked.length).toBe(22);
    for (const sid of strapWorked) {
      const targetId = c3.stitches[sid].anchors[0]?.targetStitchId;
      expect(targetId).toBeDefined();
      expect(c3.stitches[targetId!].kind).toBe('ch');
    }

    const firstStId = strapWorked[0];
    const lastStId = strapWorked[strapWorked.length - 1];
    // First stitch (+Z top edge at base) and last stitch (-Z bottom edge at base) must sit on opposite Z sides of the spine
    // and at nearly identical X coordinate (aligned base)!
    expect(g3.positions[firstStId * 3 + 2]).toBeGreaterThan(0.3);
    expect(g3.positions[lastStId * 3 + 2]).toBeLessThan(-0.3);
    expect(Math.abs(g3.positions[firstStId * 3] - g3.positions[lastStId * 3])).toBeLessThan(0.45);
  });

  it('solves synthetic oval-sole boot with asymmetric toe decreases into a uniform, uncrossed cylindrical ankle tube', () => {
    // Original synthetic test pattern exercising:
    // - Oval chain foundation (Ch 6 -> 5 usable chains)
    // - First oval pass with tip increases (14 sts)
    // - Second oval expansion round (18 sts)
    // - BLO vertical wall turn (18 sts)
    // - Asymmetric one-sided instep decreases (3 sc, 5 dec, 5 sc -> 13 sts; then 4 sc, 2 dec, 5 sc -> 11 sts)
    // - Upper cylindrical ankle cuff rounds (11 sts)
    const syntheticBootPattern = `
Plushie Boot:
1. Chain 6
2. Starting in 2nd chain from hook: inc, 3 sc, inc x 2, 3 sc, inc (14)
3. (2 sc, inc) x 4, 2 sc (18)
4. BLO: 18 sc (18)
5. 3 sc, 5 dec, 5 sc (13)
6. 4 sc, 2 dec, 5 sc (11)
7. 11 sc (11)
8. 11 sc (11)
`;
    const compiled = compilePattern(syntheticBootPattern);
    expect(compiled.diagnostics).toEqual([]);

    const geom = solveStitchGeometry(compiled);

    // 1. Check that Row 2 (first oval pass around the foundation chain) has zero self-intersections / figure-8 crossings!
    const row2Stitches = compiled.stitches.filter(
      (s) => s.rowNumber === 2 && !s.isTurningChain
    );
    expect(row2Stitches.length).toBe(14);

    // No two non-adjacent segments in Row 2 may cross in the XZ plane!
    const segmentsIntersect2D = (
      ax: number,
      az: number,
      bx: number,
      bz: number,
      cx: number,
      cz: number,
      dx: number,
      dz: number
    ) => {
      const ccw = (p1x: number, p1z: number, p2x: number, p2z: number, p3x: number, p3z: number) =>
        (p3z - p1z) * (p2x - p1x) > (p2z - p1z) * (p3x - p1x);
      return (
        ccw(ax, az, cx, cz, dx, dz) !== ccw(bx, bz, cx, cz, dx, dz) &&
        ccw(ax, az, bx, bz, cx, cz) !== ccw(ax, az, bx, bz, dx, dz)
      );
    };

    let row2Crossings = 0;
    for (let i = 0; i < row2Stitches.length; i++) {
      const iNext = (i + 1) % row2Stitches.length;
      const aId = row2Stitches[i].id;
      const bId = row2Stitches[iNext].id;
      for (let j = i + 2; j < row2Stitches.length; j++) {
        if (i === 0 && j === row2Stitches.length - 1) continue; // Adjacent at wrap
        const jNext = (j + 1) % row2Stitches.length;
        const cId = row2Stitches[j].id;
        const dId = row2Stitches[jNext].id;
        if (
          segmentsIntersect2D(
            geom.positions[aId * 3],
            geom.positions[aId * 3 + 2],
            geom.positions[bId * 3],
            geom.positions[bId * 3 + 2],
            geom.positions[cId * 3],
            geom.positions[cId * 3 + 2],
            geom.positions[dId * 3],
            geom.positions[dId * 3 + 2]
          )
        ) {
          row2Crossings++;
        }
      }
    }
    expect(row2Crossings).toBe(0);

    // 2. Check the upper ankle round (Row 8, 11 sc):
    // Adjacent stitches around the closed ring (including wrap from last stitch -> first stitch)
    // must have even, uniform spacing (no giant stretched gaps on one side or pinched clumps on the other)!
    const row8Stitches = compiled.stitches.filter(
      (s) => s.rowNumber === 8 && !s.isTurningChain
    );
    expect(row8Stitches.length).toBe(11);
    let maxStepDist = 0;
    let minStepDist = Infinity;
    for (let i = 0; i < row8Stitches.length; i++) {
      const aId = row8Stitches[i].id;
      const bId = row8Stitches[(i + 1) % row8Stitches.length].id;
      const d = Math.hypot(
        geom.positions[bId * 3] - geom.positions[aId * 3],
        geom.positions[bId * 3 + 1] - geom.positions[aId * 3 + 1],
        geom.positions[bId * 3 + 2] - geom.positions[aId * 3 + 2]
      );
      maxStepDist = Math.max(maxStepDist, d);
      minStepDist = Math.min(minStepDist, d);
    }
    // Every neighbor link (including seam closure) should be close to 1 stitch width (~0.75 - 1.45), never stretched to 2.5+!
    expect(maxStepDist).toBeLessThan(1.5);
    expect(minStepDist).toBeGreaterThan(0.55);
  });

  it('seeds auto-inferred circular foundations (for joined-limb or FLO-attached pieces) on their own 360-degree foundation ring directly below Round 1', () => {
    const inferredCircularPattern = `
Mid-Body Tube:
11. Make 10 sc in each leg for a total of 20 sc (20)
12. 20 sc (20)
`;
    const compiled = compilePattern(inferredCircularPattern);
    const geom = solveStitchGeometry(compiled);

    const foundationChains = compiled.stitches.filter((s) => s.kind === 'ch');
    const round11Stitches = compiled.stitches.filter((s) => s.rowNumber === 11 && s.kind === 'sc');
    expect(foundationChains.length).toBe(20);
    expect(round11Stitches.length).toBe(20);

    // Every stitch in Round 11 must sit directly above its parent foundation chain (short ~0.9-1.35 post length),
    // never stretched across the diameter of the circle (>2.0)!
    for (const st of round11Stitches) {
      const parentId = st.anchors[0]!.targetStitchId;
      const postLen = Math.hypot(
        geom.positions[st.id * 3] - geom.positions[parentId * 3],
        geom.positions[st.id * 3 + 1] - geom.positions[parentId * 3 + 1],
        geom.positions[st.id * 3 + 2] - geom.positions[parentId * 3 + 2]
      );
      expect(postLen).toBeLessThan(1.55);
      expect(geom.positions[st.id * 3 + 1]).toBeGreaterThan(geom.positions[parentId * 3 + 1] + 0.2);
    }
  });

  it('round-trips URL share state (encodeShareHash / decodeShareHash) and handles invalid hashes gracefully', async () => {
    const sampleState = {
      p: 'Head [tan]:\n1. 6 sc in a magic ring (6)\n2. 6 inc (12)',
      s: 8,
      d: 'UK' as const,
      m: 'diagram' as const,
      h: 'L' as const,
    };
    const hash = await encodeShareHash(sampleState);
    expect(hash.startsWith('#z=') || hash.startsWith('#u=')).toBe(true);

    const decoded = await decodeShareHash(hash);
    expect(decoded).toEqual(sampleState);

    // Also test uncompressed `#u=` fallback directly
    const rawJson = JSON.stringify(sampleState);
    const b64 = btoa(rawJson).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    const decodedUncompressed = await decodeShareHash(`#u=${b64}`);
    expect(decodedUncompressed).toEqual(sampleState);

    // Invalid / short hashes return null without throwing
    expect(await decodeShareHash('')).toBeNull();
    expect(await decodeShareHash('#x')).toBeNull();
    expect(await decodeShareHash('#z=!!!invalid_base64!!!')).toBeNull();
  });

  it('resolves named yarn colors, 3-digit & 6-digit hex codes, multi-word compounds, and fallback defaults', () => {
    expect(resolveYarnColor('#38bdf8')).toBe('#38BDF8');
    expect(resolveYarnColor('#f80')).toBe('#FF8800');
    expect(resolveYarnColor('Mustard')).toBe('#CA8A04');
    expect(resolveYarnColor('golden brown')).toBe('#B45309');
    expect(resolveYarnColor('skin tone')).toBe('#FDBA74');
    expect(resolveYarnColor('dark green')).toBe('#15803D');
    expect(resolveYarnColor('light blue')).toBe('#7DD3FC');
    expect(resolveYarnColor('dark grey')).toBe('#475569');
    expect(resolveYarnColor('light gray')).toBe('#CBD5E1');
    expect(resolveYarnColor('soft mint yarn')).toBe('#34D399');
    expect(resolveYarnColor('unknown-color-xyz', '#123456')).toBe('#123456');
  });

  it('memoizes syntax-highlighted lines, renders diagnostic squiggles, and keeps topological graph fingerprint stable across comment edits', () => {
    // 1. Memoization cache hit returns identical ReactNode reference
    const firstRender = highlightPatternLine('1. 6 sc in a magic ring (6) // comment', 0);
    const cachedRender = highlightPatternLine('1. 6 sc in a magic ring (6) // comment', 5);
    expect(cachedRender).toBe(firstRender);

    // Diagnostic severity produces distinct cached node with squiggle wrapper
    const errorRender = highlightPatternLine('1. 6 sc in a magic ring (8)', 0, 'error');
    const warnRender = highlightPatternLine('1. 6 sc in a magic ring', 0, 'warning');
    expect(errorRender).not.toBe(firstRender);
    expect(warnRender).not.toBe(errorRender);

    // Cover directives, color lines, bare foundation lines, and empty lines
    expect(highlightPatternLine('', 0)).toBe('\u00A0');
    expect(highlightPatternLine('# Full line comment', 0)).toBeTruthy();
    expect(highlightPatternLine('@stuffed false // inline comment', 0)).toBeTruthy();
    expect(highlightPatternLine('Colour: Emerald # inline hash comment', 0)).toBeTruthy();
    expect(highlightPatternLine('chain 30', 0)).toBeTruthy();

    // 2. Topological graph fingerprint stability across comment/whitespace edits
    const baseText = `
DomePiece [mint]:
1. 6 sc in a magic ring (6)
2. 6 inc (12)
`;
    const withCommentsAndNotes = `
# Added top comment
DomePiece [mint]:
1. 6 sc in a magic ring (6) // inline note
Freeform reminder to add safety eyes!
2. 6 inc (12)
`;
    const withChangedTopology = `
DomePiece [mint]:
1. 6 sc in a magic ring (6)
2. (sc, inc) x 6 (18)
`;
    const cBase = compilePattern(baseText);
    const cComments = compilePattern(withCommentsAndNotes);
    const cTopology = compilePattern(withChangedTopology);

    expect(computeGraphFingerprint(cBase, null)).toBe(computeGraphFingerprint(cComments, null));
    expect(computeGraphFingerprint(cBase, null)).not.toBe(
      computeGraphFingerprint(cTopology, null)
    );
    expect(computeGraphFingerprint(cBase, true)).not.toBe(
      computeGraphFingerprint(cBase, false)
    );
  });

  it('compiles natural-language multi-piece web patterns (prose, colors, repeats, and inline colons) with zero diagnostics', () => {
    const webPattern = `Synthetic Sea Creature Pattern
Fin 6x:

Use dark pink yarn
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2-4: sc in all 6 st (6)
Fasten off with a slip stitch.
Press the fins flat.
Paw 4x:

Use pink yarn
Rnd 1: start 8 sc in a magic ring (8)
Rnd 2: sc in all 8 st (8)
Rnd 3: (sc in next 2 st, dec) repeat 2 times (6)
Rnd 4-6: sc in all 6 st (6)
Fasten off with a slip stitch. Lightly stuff each paw.
Press the top edge flat.
Torso:

Use pink yarn
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2: inc 6 times (12)
Rnd 3: (sc in next st, inc in next st) repeat 6 times (18)
Rnd 4: (sc in next 2 st, inc in next st) repeat 6 times (24)
Rnd 5: sc in all 24 st (24)
Rnd 6: (sc in next 3 st, inc in next st) repeat 6 times (30)
Rnd 7-8: sc in all 30 st (30)
Optional assembly note for attaching the fins on the next round.
Rnd 9: sc in next 4 st, (going through the flattened fin stitches and the torso: sc in next 3 st) repeat this 3 times, sc in next 6 st, (going through the flattened fin stitches and the torso: sc in next 3 st) repeat this 3 times, sc in next 2 st (30)
Rnd 10: sc in all 30 st (30)
Attach the eyes by putting the safety eyes between rounds 3 and 4.
Rnd 11: (sc in next 3 st, dec) repeat 6 times (24)
Rnd 12: (sc in next st, dec) repeat 8 times (16)
Rnd 13: sc in all 16 st (16)
Rnd 14: (sc in next 3 st, inc in next st) repeat 4 times (20)
Rnd 15: sc in next 3 st, going through the flattened paw stitches and the torso: sc in next 3 st, sc in next 11 st, going through the flattened paw stitches and the torso: sc in next 3 st (20)
Stuff firmly before tapering.
Rnd 16: (sc in next 4 st, inc in next st) repeat 4 times (24)
Rnd 17-19: sc in all 24 st (24)
Rnd 20: dec, sc in next st, dec, going through the flattened paw stitches and the torso: sc in next 3 st, sc in next st, dec, sc in next 2 st, dec, sc in next st, dec, sc in next st, dec, going through the flattened paw stitches and the torso: sc in next 3 st (18)
Rnd 21: (sc in next st, dec) repeat 6 times (12)
Rnd 22: sc in all 12 st (12)
Rnd 23: (sc in next 2 st, dec) repeat 3 times (9)
Rnd 24-25: sc in all 9 st (9)
Rnd 26: (sc in next st, dec) repeat 3 times (6)
Rnd 27: sc in all 6 st (6)
Fasten off and weave tail closed.`;

    const compiled = compilePattern(webPattern);
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.pieces.map((p) => p.id)).toEqual(['fin_6x', 'paw_4x', 'torso']);

    const [fin, paw, torso] = compiled.pieces;
    expect(fin.stitchIds.length).toBe(1 + 6 * 4);
    expect(paw.stitchIds.length).toBe(1 + 8 + 8 + 6 * 4);
    expect(compiled.stitches[fin.stitchIds[0]].colorHex).toBe('#DB2777');
    expect(compiled.stitches[paw.stitchIds[0]].colorHex).toBe('#F472B6');
    expect(compiled.stitches[torso.stitchIds[0]].colorHex).toBe('#F472B6');

    for (const row of compiled.rows) {
      if (row.declaredCount !== null) {
        expect(row.emittedStitchCount).toBe(row.declaredCount);
      }
    }

    const geom = solveStitchGeometry(compiled);
    for (let i = 0; i < geom.positions.length; i++) {
      expect(Number.isFinite(geom.positions[i])).toBe(true);
    }

    const meanFinX =
      fin.stitchIds.reduce((sum, id) => sum + geom.positions[id * 3], 0) / fin.stitchIds.length;
    expect(Math.abs(meanFinX)).toBeLessThan(3);

    for (const piece of compiled.pieces) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const id of piece.stitchIds) {
        minX = Math.min(minX, geom.positions[id * 3]);
        maxX = Math.max(maxX, geom.positions[id * 3]);
        minY = Math.min(minY, geom.positions[id * 3 + 1]);
        maxY = Math.max(maxY, geom.positions[id * 3 + 1]);
        minZ = Math.min(minZ, geom.positions[id * 3 + 2]);
        maxZ = Math.max(maxZ, geom.positions[id * 3 + 2]);
      }
      expect(maxX - minX).toBeGreaterThan(0.5);
      expect(maxY - minY).toBeGreaterThan(0.5);
      expect(maxZ - minZ).toBeGreaterThan(0.5);
    }

    // Leading title buffered onto first piece and safety eyes classified as embroider
    expect(
      compiled.annotations.some((a) => a.pieceId === 'fin_6x' && a.text.includes('Sea Creature'))
    ).toBe(true);
    expect(compiled.annotations.some((a) => a.pieceId === 'torso' && a.kind === 'embroider')).toBe(
      true
    );
  });

  it('guards color-phrase detection, 1-sc-in-all-N expansion, and from-hook colons against regressions', () => {
    expect(isYarnColorPhrase('dark pink')).toBe(true);
    expect(isYarnColorPhrase('pink')).toBe(true);
    expect(isYarnColorPhrase('a yarn needle to sew')).toBe(false);
    expect(isYarnColorPhrase('black safety eyes')).toBe(false);

    const guardPattern = `Guard Piece:
Use a yarn needle to sew later.
With black safety eyes ready.
Rnd 1: 6 sc in MR (6)
Rnd 2: 1 sc in all 6 st (6)
Rnd 3: 1 sc in next 6 st (6)
`;
    const compiledGuard = compilePattern(guardPattern);
    expect(compiledGuard.diagnostics).toEqual([]);
    expect(compiledGuard.pieces.length).toBe(1);
    expect(compiledGuard.stitches[0].colorHex).toBe('#38BDF8');

    const hookPattern = `Hook Piece:
1. ch 7
2. Starting in 2nd chain from hook: inc, 4 sc, inc (8)
`;
    const compiledHook = compilePattern(hookPattern);
    expect(compiledHook.diagnostics).toEqual([]);
    expect(compiledHook.rows[1].emittedStitchCount).toBe(8);
  });

  it('compiles and solves synthetic winged manta-ray with mid-round chain spurs, inline notes, and shaped 3D wings', () => {
    const syntheticMantaVerbose = `Manta Body:
Use sky yarn
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2: inc 6 times (12)
Rnd 3: sc in next 2 st, inc in next 2 st, sc in next 4 st, inc in next 2 st, sc in next 2 st (16)
Mark lateral eye spots on round 4.
Rnd 4: sc in next 3 st, inc in next 3 st, sc in next 5 st, inc in next 3 st, sc in next 2 st (22)
Rnd 5: sc in next 6 st, inc, sc in next 10 st, inc, sc in next 4 st (24)
Rnd 6: sc in all 24 st (24)
Rnd 7: sc in next 8 st, ch 6 (wing tip A), start in second ch from hook (turn note), sc in next 5 st (back edge), slst in the 8th stitch of the last round (anchor left wing base) sc in next 12 st, ch 6, start in second ch from hook, sc in next 5 st, slst in the 20th stitch of the last round (anchor right wing base) sc in next 4 st (44)
Rnd 8: sc in next 8 st, sc in next 4 st (underside ch), inc (in 5th chain, skip 6th), inc (opposite side start) sc in next 4 st, skip slst (wing join,) sc in next 12 st, sc in next 4 st (underside ch), inc in next st (in 5th chain, skip 6th), inc in next st, sc in next 4 st, skip slst, sc in next 4 st (48)
Rnd 9-10: sc in all 48 st (48)
Insert safety eyes between rounds 4 and 5.
Rnd 11: sc in next 13 st, dec 2 times, sc in next 20 st, dec 2 times, sc in next 7 st (44)
Rnd 12: sc in next 12 st, dec 2 times, sc in next 18 st, dec 2 times, sc in next 6 st (40)
Rnd 13: sc in next 11 st, dec 2 times, sc in next 16 st, dec 2 times, sc in next 5 st (36)
Rnd 14: sc in next 10 st, dec 2 times, sc in next 14 st, dec 2 times, sc in next 4 st (32)
Rnd 15: sc in next 9 st, dec 2 times, sc in next 12 st, dec 2 times, sc in next 3 st (28)
Rnd 16: sc in all 28 st (28)
Rnd 17: sc in next 8 st, dec 2 times, sc in next 10 st, dec 2 times, sc in next 2 st (24)
Rnd 18: (sc in next 2 st, dec) repeat 6 times (18)
Stuff the body firmly.
Rnd 19: (sc in next st, dec) repeat 6 times (12)
Rnd 20: sc in all 12 st (12)
Embroider spots on the back with white yarn.
Rnd 21: (sc in next st, dec) repeat 4 times (8)
Rnd 22-31: sc in all 8 st (8)
Rnd 32: (sc in next 2 st, dec) repeat 2 times (6)`;

    const syntheticMantaShort = syntheticMantaVerbose.replace(
      /Rnd 8:[^\n]+/,
      'Rnd 8: sc in next 12 st, inc 2 times, sc in next 20 st, inc 2 times, sc in next 8 st (48)'
    );

    const compiled = compilePattern(syntheticMantaVerbose);
    const compiledShort = compilePattern(syntheticMantaShort);
    expect(compiled.diagnostics).toEqual([]);
    expect(compiledShort.diagnostics).toEqual([]);

    const expectedCounts = [
      6, 12, 16, 22, 24, 24, 44, 48, 48, 48, 44, 40, 36, 32, 28, 28, 24, 18, 12, 12, 8, 8, 8, 8,
      8, 8, 8, 8, 8, 8, 8, 6,
    ];
    expect(compiled.rows.map((r) => r.emittedStitchCount)).toEqual(expectedCounts);
    expect(compiledShort.rows.map((r) => r.emittedStitchCount)).toEqual(expectedCounts);

    // Check Rnd 7 mid-round spur topology: 5 usable ch + 1 turning ch + 5 return sc (reversed) + 1 anchor sl_st per wing
    const rnd6Work = compiled.stitches.filter(
      (s) => s.rowNumber === 6 && !s.isTurningChain && s.kind !== 'magic_ring'
    );
    const rnd7All = compiled.stitches.filter((s) => s.rowNumber === 7);
    const rnd7TurningCh = rnd7All.filter((s) => s.isTurningChain && s.kind === 'ch');
    const rnd7AnchorSl = rnd7All.filter((s) => s.isTurningChain && s.kind === 'sl_st');
    const rnd7UsableCh = rnd7All.filter((s) => !s.isTurningChain && s.kind === 'ch');
    expect(rnd7TurningCh.length).toBe(2);
    expect(rnd7TurningCh.every((s) => s.label === 'spur turning ch')).toBe(true);
    expect(rnd7AnchorSl.length).toBe(2);
    expect(rnd7AnchorSl[0].anchors[0]?.targetStitchId).toBe(rnd6Work[7].id); // 8th stitch
    expect(rnd7AnchorSl[1].anchors[0]?.targetStitchId).toBe(rnd6Work[19].id); // 20th stitch
    expect(rnd7UsableCh.length).toBe(10);

    const rnd7ReturnSc = rnd7All.filter((s) => {
      const targetId = s.anchors[0]?.targetStitchId;
      return targetId !== undefined && rnd7UsableCh.some((c) => c.id === targetId);
    });
    expect(rnd7ReturnSc.length).toBe(10);
    // First wing return stitches anchor into usable chains 4..0 in reverse
    expect(rnd7ReturnSc.slice(0, 5).map((s) => s.anchors[0].targetStitchId)).toEqual(
      rnd7UsableCh
        .slice(0, 5)
        .reverse()
        .map((c) => c.id)
    );

    // Check Rnd 8 underside anchors and exact equivalence between verbose Rnd 8 and short Rnd 8
    const rnd8Verbose = compiled.stitches.filter((s) => s.rowNumber === 8 && !s.isTurningChain);
    const rnd8Short = compiledShort.stitches.filter((s) => s.rowNumber === 8 && !s.isTurningChain);
    expect(
      rnd8Verbose.filter((s) => s.anchors.some((a) => a.site === 'chain_underside')).length
    ).toBe(12); // 4 sc + 1 inc (2 stitches) per wing = 12
    expect(rnd8Verbose.map((s) => s.anchors)).toEqual(rnd8Short.map((s) => s.anchors));

    // Verify 3D geometry invariants
    const geom = solveStitchGeometry(compiled);
    for (let i = 0; i < geom.positions.length; i++) {
      expect(Number.isFinite(geom.positions[i])).toBe(true);
    }

    const meanStress = geom.stress.reduce((a, b) => a + b, 0) / geom.stress.length;
    expect(meanStress).toBeLessThan(1.35);

    const getRowXzMetrics = (rowNum: number) => {
      const sts = compiled.stitches.filter(
        (s) => s.rowNumber === rowNum && !s.isTurningChain && s.kind !== 'magic_ring'
      );
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      let sumY = 0;
      for (const s of sts) {
        const x = geom.positions[s.id * 3];
        const y = geom.positions[s.id * 3 + 1];
        const z = geom.positions[s.id * 3 + 2];
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
        sumY += y;
      }
      const spanX = maxX - minX;
      const spanZ = maxZ - minZ;
      return {
        sts,
        minX,
        maxX,
        minZ,
        maxZ,
        spanX,
        spanZ,
        majorXz: Math.max(spanX, spanZ),
        minorXz: Math.min(spanX, spanZ),
        meanY: sumY / sts.length,
      };
    };

    const countXzCrossings = (sts: typeof compiled.stitches) => {
      const ccw = (p1x: number, p1z: number, p2x: number, p2z: number, p3x: number, p3z: number) =>
        (p3z - p1z) * (p2x - p1x) > (p2z - p1z) * (p3x - p1x);
      const intersects = (
        ax: number,
        az: number,
        bx: number,
        bz: number,
        cx: number,
        cz: number,
        dx: number,
        dz: number
      ) =>
        ccw(ax, az, cx, cz, dx, dz) !== ccw(bx, bz, cx, cz, dx, dz) &&
        ccw(ax, az, bx, bz, cx, cz) !== ccw(ax, az, bx, bz, dx, dz);

      let crossings = 0;
      for (let i = 0; i < sts.length; i++) {
        const iNext = (i + 1) % sts.length;
        const a = sts[i].id;
        const b = sts[iNext].id;
        for (let j = i + 2; j < sts.length; j++) {
          if (i === 0 && j === sts.length - 1) continue;
          const jNext = (j + 1) % sts.length;
          const c = sts[j].id;
          const d = sts[jNext].id;
          if (
            intersects(
              geom.positions[a * 3],
              geom.positions[a * 3 + 2],
              geom.positions[b * 3],
              geom.positions[b * 3 + 2],
              geom.positions[c * 3],
              geom.positions[c * 3 + 2],
              geom.positions[d * 3],
              geom.positions[d * 3 + 2]
            )
          ) {
            crossings++;
          }
        }
      }
      return crossings;
    };

    const r1 = getRowXzMetrics(1);
    const r6 = getRowXzMetrics(6);
    const r7 = getRowXzMetrics(7);
    const r8 = getRowXzMetrics(8);
    const r9 = getRowXzMetrics(9);
    const r10 = getRowXzMetrics(10);
    const r14 = getRowXzMetrics(14);
    const r17 = getRowXzMetrics(17);
    const r20 = getRowXzMetrics(20);
    const r21 = getRowXzMetrics(21);
    const r32 = getRowXzMetrics(32);

    expect(countXzCrossings(r6.sts)).toBe(0);
    expect(countXzCrossings(r7.sts)).toBe(0);
    expect(countXzCrossings(r8.sts)).toBe(0);
    expect(countXzCrossings(r10.sts)).toBe(0);

    // Rnd 6 head smoothness & plump oval dome (no accordion zig-zag pleats)
    expect(r6.minorXz).toBeGreaterThan(4.8);
    let maxR6RadialJump = 0;
    for (let i = 0; i < r6.sts.length; i++) {
      const a = r6.sts[i].id;
      const b = r6.sts[(i + 1) % r6.sts.length].id;
      const ra = Math.hypot(geom.positions[a * 3], geom.positions[a * 3 + 2]);
      const rb = Math.hypot(geom.positions[b * 3], geom.positions[b * 3 + 2]);
      maxR6RadialJump = Math.max(maxR6RadialJump, Math.abs(rb - ra));
    }
    expect(maxR6RadialJump).toBeLessThan(0.45);

    // Spur turning chains & anchor slip stitches stay free of red tension spikes
    const maxR7Stress = Math.max(...rnd7All.map((s) => geom.stress[s.id]));
    expect(maxR7Stress).toBeLessThan(1.45);

    // Left/right wing symmetry at Rnd 8-10 (+Z vs -Z wingtips and dorsal-ventral bounds)
    expect(Math.abs(r8.maxZ + r8.minZ)).toBeLessThan(0.35);
    expect(Math.abs(r9.maxZ + r9.minZ)).toBeLessThan(0.35);
    expect(Math.abs(r10.maxZ + r10.minZ)).toBeLessThan(0.35);
    expect(Math.abs(r8.maxX + r8.minX)).toBeLessThan(0.35);
    expect(Math.abs(r10.maxX + r10.minX)).toBeLessThan(0.35);

    // Wingtip axis levelness: both wingtips at Rnd 7 and Rnd 10 align closely with Rnd 6's principal major axis
    let r6Cx = 0;
    let r6Cz = 0;
    for (const s of r6.sts) {
      r6Cx += geom.positions[s.id * 3];
      r6Cz += geom.positions[s.id * 3 + 2];
    }
    r6Cx /= r6.sts.length;
    r6Cz /= r6.sts.length;
    let sxx = 0;
    let sxz = 0;
    let szz = 0;
    for (const s of r6.sts) {
      const dx = geom.positions[s.id * 3] - r6Cx;
      const dz = geom.positions[s.id * 3 + 2] - r6Cz;
      sxx += dx * dx;
      sxz += dx * dz;
      szz += dz * dz;
    }
    const trace = sxx + szz;
    const disc = Math.hypot(sxx - szz, 2 * sxz);
    const lam = 0.5 * (trace + disc);
    let majX = sxx >= szz ? lam - szz : sxz;
    let majZ = sxx >= szz ? sxz : lam - sxx;
    const mLen = Math.hypot(majX, majZ) || 1;
    majX /= mLen;
    majZ /= mLen;
    const minAxisX = -majZ;
    const minAxisZ = majX;

    for (const ringSts of [r7.sts, r10.sts]) {
      const projSorted = [...ringSts].sort(
        (a, b) =>
          (geom.positions[b.id * 3] - r6Cx) * majX +
          (geom.positions[b.id * 3 + 2] - r6Cz) * majZ -
          ((geom.positions[a.id * 3] - r6Cx) * majX +
            (geom.positions[a.id * 3 + 2] - r6Cz) * majZ)
      );
      const avgPerp = (slice: typeof ringSts) =>
        slice.reduce(
          (acc, s) =>
            acc +
            ((geom.positions[s.id * 3] - r6Cx) * minAxisX +
              (geom.positions[s.id * 3 + 2] - r6Cz) * minAxisZ),
          0
        ) / slice.length;
      expect(Math.abs(avgPerp(projSorted.slice(0, 2)))).toBeLessThan(0.65);
      expect(Math.abs(avgPerp(projSorted.slice(-2)))).toBeLessThan(0.65);
    }

    // Wide flat diamond wings at Rnd 8-10 (wingspan > 14 and > 2x thickness)
    expect(r8.majorXz).toBeGreaterThan(14.5);
    expect(r9.majorXz).toBeGreaterThan(14.5);
    expect(r10.majorXz).toBeGreaterThan(14.5);
    expect(r8.majorXz).toBeGreaterThan(r8.minorXz * 2);
    expect(r10.majorXz).toBeGreaterThan(r10.minorXz * 2);

    // Monotonic wing taper back toward body
    expect(r10.majorXz).toBeGreaterThan(r14.majorXz);
    expect(r14.majorXz).toBeGreaterThan(r17.majorXz);
    expect(r17.majorXz).toBeGreaterThan(r20.majorXz);

    // Slender cylindrical tail (Rnd 22-31)
    const tailSts = compiled.stitches.filter(
      (s) => s.rowNumber >= 22 && s.rowNumber <= 31 && !s.isTurningChain
    );
    let tailMinX = Infinity;
    let tailMaxX = -Infinity;
    let tailMinY = Infinity;
    let tailMaxY = -Infinity;
    let tailMinZ = Infinity;
    let tailMaxZ = -Infinity;
    for (const s of tailSts) {
      tailMinX = Math.min(tailMinX, geom.positions[s.id * 3]);
      tailMaxX = Math.max(tailMaxX, geom.positions[s.id * 3]);
      tailMinY = Math.min(tailMinY, geom.positions[s.id * 3 + 1]);
      tailMaxY = Math.max(tailMaxY, geom.positions[s.id * 3 + 1]);
      tailMinZ = Math.min(tailMinZ, geom.positions[s.id * 3 + 2]);
      tailMaxZ = Math.max(tailMaxZ, geom.positions[s.id * 3 + 2]);
    }
    expect(tailMaxX - tailMinX).toBeLessThan(4.5);
    expect(tailMaxZ - tailMinZ).toBeLessThan(4.5);
    expect(tailMaxY - tailMinY).toBeGreaterThan(7);

    // Strictly increasing mean Y from snout -> wings -> rear body -> tail base -> tail tip
    expect(r8.meanY).toBeGreaterThan(r1.meanY);
    expect(r17.meanY).toBeGreaterThan(r8.meanY);
    expect(r21.meanY).toBeGreaterThan(r17.meanY);
    expect(r32.meanY).toBeGreaterThan(r21.meanY);
  });

  it('compiles multi-part toe joins without corkscrew self-anchors, scalloped repeat N st, +-clusters, flat leaf stems, and prunes empty container headers', () => {
    const syntheticPlushBird = `
Tail Group:
Start making 2 plume parts

Main Plume:
Use plum yarn
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2-4: sc in all 6 st (6)

Side Plume 2x:
Use plum yarn
Rnd 1: start 4 sc in a magic ring (4)
Rnd 2: sc in all 4 st (4)
Rnd 3: sc in next 2 st on second side plume part, sc in next 3 st on main plume part, sc in next 4 st on first side plume part, sc in next 3 st on main plume part, sc in next 2 st on second plume part (14)
Rnd 4: (sc in next 5 st, dec) repeat 2 times (12)
Rnd 5: (sc in next 2 st, dec) repeat 3 times (9)
Rnd 6: sc in all 9 st (9)
Rnd 7: (sc in next st, dec) repeat 3 times (6)

Three-Toe Foot 2x:
Use amber yarn
Rnd 1: start 4 sc in a magic ring (4)
Rnd 2: sc in all 4 st (4)
Fasten off first two toes, keep yarn attached on third toe.
Rnd 3: sc in next 2 st on third toe, sc in next 2 st on second toe (photo 1), sc in next 4 st on first toe, sc in next 2 st on second toe, sc in next 2 st on third toe (12) (photo 2)
Rnd 4: (sc in next 2 st, dec) repeat 3 times (9)
Rnd 5: sc in all 9 st (9)
Rnd 6: (sc in next st, dec) repeat 3 times (6)

Crested Head:
Use lilac yarn
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2: inc in all 6 st (12)
Rnd 3: (sc in next st, inc in next st) repeat 6 times (18)
Rnd 4: (sc in next 2 st, inc in next st) repeat 6 times (24)
Rnd 5: (sc in next 3 st, inc in next st) repeat 6 times (30)
Rnd 6: sc in all 30 st (30)
Rnd 7: (slst in next st, 2 hdc in next 2 st) repeat 10 st (50)

Sprout Leaf:
Use emerald yarn
Rnd 1: start 8 sc in a magic ring (8)
Rnd 2: sc in next st, 2 sc in next st, 4 hdc in next st, slst in next st, hdc + 2 dc + trc + 2 dc + hdc in next st, slst in next st, 4 hdc in next st, 2 sc in next st (22)
Rnd 3: slst in next st, chain 3, turn, start in second chain from hook, slst in next 2 ch stitches, slst in the 2nd stitch of round 2 (4)
`;

    const compiled = compilePattern(syntheticPlushBird);
    expect(compiled.diagnostics).toEqual([]);

    // Empty "Tail Group:" header is pruned and its prose annotation folds onto "Main Plume"
    expect(compiled.pieces.map((p) => p.id)).toEqual([
      'main_plume',
      'side_plume_2x',
      'three_toe_foot_2x',
      'crested_head',
      'sprout_leaf',
    ]);
    expect(
      compiled.annotations.some(
        (a) => a.pieceId === 'main_plume' && a.text.includes('Start making 2 plume parts')
      )
    ).toBe(true);

    // Three-Toe Foot Rnd 3..6 must have ZERO same-row self-anchors, 3 synthesized prongs, and every Rnd 3 stitch anchored
    const foot = compiled.pieces.find((p) => p.id === 'three_toe_foot_2x')!;
    expect(foot.multiProngCount).toBe(3);
    expect(foot.stuffed).toBe(false);
    const footRows = compiled.rows.filter((r) => r.pieceId === foot.id);
    expect(footRows.map((r) => r.emittedStitchCount)).toEqual([4, 4, 12, 9, 9, 6]);
    const footRnd3Prongs = new Set<number>();
    for (const sid of foot.stitchIds) {
      const st = compiled.stitches[sid];
      if (st.rowNumber === 3 && !st.isTurningChain) {
        expect(st.anchors.length).toBe(1);
        const parentProng = compiled.stitches[st.anchors[0].targetStitchId].subPartIndex;
        expect(parentProng).toBeDefined();
        footRnd3Prongs.add(parentProng!);
      }
      if (st.rowNumber >= 3) {
        for (const anc of st.anchors) {
          expect(compiled.stitches[anc.targetStitchId].rowNumber).toBeLessThan(st.rowNumber);
        }
      }
    }
    expect(footRnd3Prongs.size).toBe(3);

    // Asymmetric 3-prong tail plume clones taller 4-round Main Plume in center and anchors all 14 join stitches
    const sidePlume = compiled.pieces.find((p) => p.id === 'side_plume_2x')!;
    expect(sidePlume.multiProngCount).toBe(3);
    expect(sidePlume.stuffed).toBe(false);
    const plumeJoinStitches = compiled.stitches.filter(
      (s) => s.pieceId === sidePlume.id && s.rowNumber === 3 && s.subPartIndex === undefined
    );
    expect(plumeJoinStitches.length).toBe(14);
    for (const st of plumeJoinStitches) {
      expect(st.anchors.length).toBe(1);
    }

    // Crested Head Rnd 7 expands "2 hdc in next 2 st" x 10 into 50 worked stitches (10 sl_st + 40 hdc)
    const headRnd7 = compiled.stitches.filter(
      (s) => s.pieceId === 'crested_head' && s.rowNumber === 7 && !s.isTurningChain
    );
    expect(headRnd7.length).toBe(50);
    expect(headRnd7.filter((s) => s.kind === 'hdc').length).toBe(40);
    expect(headRnd7.filter((s) => s.kind === 'sl_st').length).toBe(10);

    // Sprout Leaf Rnd 2 produces 22 stitches via +-cluster, and Rnd 3 stays in spiral_rounds with a stem spur
    const leafPiece = compiled.pieces.find((p) => p.id === 'sprout_leaf')!;
    expect(leafPiece.workMode).toBe('spiral_rounds');
    const leafRnd2 = compiled.stitches.filter(
      (s) => s.pieceId === leafPiece.id && s.rowNumber === 2 && !s.isTurningChain
    );
    expect(leafRnd2.length).toBe(22);
    expect(leafRnd2.filter((s) => s.kind === 'tr').length).toBe(1);

    const leafRnd3Anchor = compiled.stitches.find(
      (s) => s.pieceId === leafPiece.id && s.rowNumber === 3 && s.label === 'sl st (anchor spur)'
    );
    expect(leafRnd3Anchor).toBeDefined();
    expect(leafRnd3Anchor!.anchors[0]?.targetStitchId).toBe(leafRnd2[1].id); // 2nd stitch of round 2

    // 3D geometry checks: foot & tail plume render as wide flat 3-pronged fans with taller center plume
    const geom = solveStitchGeometry(compiled);
    for (let i = 0; i < geom.positions.length; i++) {
      expect(Number.isFinite(geom.positions[i])).toBe(true);
    }

    let footMinX = Infinity;
    let footMaxX = -Infinity;
    let footMinZ = Infinity;
    let footMaxZ = -Infinity;
    let footMaxStress = 0;
    for (const sid of foot.stitchIds) {
      footMinX = Math.min(footMinX, geom.positions[sid * 3]);
      footMaxX = Math.max(footMaxX, geom.positions[sid * 3]);
      footMinZ = Math.min(footMinZ, geom.positions[sid * 3 + 2]);
      footMaxZ = Math.max(footMaxZ, geom.positions[sid * 3 + 2]);
      footMaxStress = Math.max(footMaxStress, geom.stress[sid]);
    }
    expect(footMaxX - footMinX).toBeGreaterThan(3.5);
    expect(footMaxX - footMinX).toBeGreaterThan((footMaxZ - footMinZ) * 1.8);
    expect(footMaxStress).toBeLessThan(1.3);

    let plumeMinX = Infinity;
    let plumeMaxX = -Infinity;
    let plumeMinZ = Infinity;
    let plumeMaxZ = -Infinity;
    const plumeProngMinY = [Infinity, Infinity, Infinity];
    for (const sid of sidePlume.stitchIds) {
      const x = geom.positions[sid * 3];
      const y = geom.positions[sid * 3 + 1];
      const z = geom.positions[sid * 3 + 2];
      plumeMinX = Math.min(plumeMinX, x);
      plumeMaxX = Math.max(plumeMaxX, x);
      plumeMinZ = Math.min(plumeMinZ, z);
      plumeMaxZ = Math.max(plumeMaxZ, z);
      const pi = compiled.stitches[sid].subPartIndex;
      if (pi !== undefined && pi < 3) {
        plumeProngMinY[pi] = Math.min(plumeProngMinY[pi], y);
      }
    }
    expect(plumeMaxX - plumeMinX).toBeGreaterThan((plumeMaxZ - plumeMinZ) * 1.8);
    expect(plumeProngMinY[1]).toBeLessThan(plumeProngMinY[0] - 0.8);
    expect(plumeProngMinY[1]).toBeLessThan(plumeProngMinY[2] - 0.8);

    let leafMinY = Infinity;
    let leafMaxY = -Infinity;
    let leafMinX = Infinity;
    let leafMaxX = -Infinity;
    for (const sid of leafPiece.stitchIds) {
      leafMinY = Math.min(leafMinY, geom.positions[sid * 3 + 1]);
      leafMaxY = Math.max(leafMaxY, geom.positions[sid * 3 + 1]);
      leafMinX = Math.min(leafMinX, geom.positions[sid * 3]);
      leafMaxX = Math.max(leafMaxX, geom.positions[sid * 3]);
    }
    expect(leafMaxY - leafMinY).toBeLessThan(1.5);
    expect(leafMaxX - leafMinX).toBeGreaterThan(4);
  });

  it('compiles flat BLO ribbed strips with skipped-stitch chain cutouts and cylindrical tube seams', () => {
    const syntheticBeanie = `
Ribbed Beanie:
Start with green yarn and crochet a chain
CH 20
Row 1: Start in fourth ch from hook, dc in next 17 st, turn (17)
Change to blue yarn (photo 1-2)
Row 2-5: ch 3, BLO dc in next 17 st, turn (17)
Row 6: ch 3, BLO dc in next 2 st, ch 9, skip next 9 st, BLO dc in next 6 st, turn (17)
Row 7-17: ch 3, BLO dc in next 17 st, turn (17)
Row 18: ch 3, BLO dc in next 2 st, ch 9, skip next 9 st, BLO dc in next 6 st, turn (17)
Row 19-24: ch 3, BLO dc in next 17 st, turn (17)
Join the edges: 17 slst inserting your hook in the back loop of the last row and in the stitch of the starting chain to crochet the first and last rows together.
Close the top of the crown and pull the yarn to close the hole.
`;

    const compiled = compilePattern(syntheticBeanie);
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.pieces.length).toBe(1);

    const hat = compiled.pieces[0];
    expect(hat.workMode).toBe('flat_rows');
    expect(hat.tubeSeam).toEqual({ cinchTop: true });

    const hatRows = compiled.rows.filter((r) => r.pieceId === hat.id);
    // Foundation (20 ch) + 24 worked rows of 17 stitches
    expect(hatRows.length).toBe(25);
    for (let i = 1; i < hatRows.length; i++) {
      expect(hatRows[i].emittedStitchCount).toBe(17);
    }

    const row1Colors = new Set(
      compiled.stitches
        .slice(hatRows[1].firstStitchId, hatRows[1].lastStitchId + 1)
        .map((s) => s.colorHex)
    );
    const row2Colors = new Set(
      compiled.stitches
        .slice(hatRows[2].firstStitchId, hatRows[2].lastStitchId + 1)
        .map((s) => s.colorHex)
    );
    expect([...row1Colors]).toEqual(['#22C55E']);
    expect([...row2Colors]).toEqual(['#2563EB']);

    const geom = solveStitchGeometry(compiled);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxStress = 0;
    for (const sid of hat.stitchIds) {
      const x = geom.positions[sid * 3];
      const y = geom.positions[sid * 3 + 1];
      const z = geom.positions[sid * 3 + 2];
      expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      maxStress = Math.max(maxStress, geom.stress[sid]);
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const spanZ = maxZ - minZ;
    expect(spanX).toBeGreaterThan(10);
    expect(spanZ).toBeGreaterThan(10);
    expect(Math.abs(spanX - spanZ)).toBeLessThan(2);
    expect(spanY).toBeGreaterThan(12);
    expect(maxStress).toBeLessThan(2.2);
  });

  it('compiles multi-line 5-point chain-spur stars, 1-round mixed magic-ring hearts, and parenthetical notes before colons', () => {
    const syntheticCharmSet = `
Joined Body:
Use sky yarn
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2: inc 6 times (12)
Rnd 3: sc in next 2 st, going through ear and body (photo 1-2): sc 3, sc in next 2 st, going through other ear and body: sc 3, sc in next 2 st (12)

Small Heart:
Use crimson yarn
Rnd 1: sc, 3 dc, 2 sc, 1hdc, 2sc, 3 dc in a magic ring
Fasten off with a slip stitch into the first sc of round 1.

Five-Point Star:
Use gold yarn
Rnd 1: start 5 sc in a magic ring, sl st into the first sc (5)
Rnd 2: chain 2, sl st into 2nd ch from hook, sl st into next st
chain 2, sl st into 2nd ch from hook, sl st into next st
chain 2, sl st into 2nd ch from hook, sl st into next st
chain 2, sl st into 2nd ch from hook, sl st into next st
chain 2, sl st into 2nd ch from hook, sl st into next sl st
`;

    const compiled = compilePattern(syntheticCharmSet);
    expect(compiled.diagnostics).toEqual([]);

    const body = compiled.pieces.find((p) => p.id === 'joined_body')!;
    const bodyRows = compiled.rows.filter((r) => r.pieceId === body.id);
    expect(bodyRows[2].emittedStitchCount).toBe(12);

    const heart = compiled.pieces.find((p) => p.id === 'small_heart')!;
    const heartRows = compiled.rows.filter((r) => r.pieceId === heart.id);
    expect(heartRows.length).toBe(1);
    const heartStitches = heart.stitchIds.map((id) => compiled.stitches[id]);
    expect(heartStitches.filter((s) => s.kind === 'magic_ring').length).toBe(1);
    expect(heartStitches.filter((s) => !s.isTurningChain).length).toBe(12);
    expect(
      heartStitches
        .filter((s) => !s.isTurningChain)
        .every((s) => s.anchors[0]?.site === 'ring_center')
    ).toBe(true);

    const star = compiled.pieces.find((p) => p.id === 'five_point_star')!;
    const starRows = compiled.rows.filter((r) => r.pieceId === star.id);
    expect(starRows.length).toBe(2);
    expect(star.workMode).toBe('joined_rounds');

    const geom = solveStitchGeometry(compiled);

    // Heart lies flat in XZ
    let hMinY = Infinity;
    let hMaxY = -Infinity;
    for (const sid of heart.stitchIds) {
      hMinY = Math.min(hMinY, geom.positions[sid * 3 + 1]);
      hMaxY = Math.max(hMaxY, geom.positions[sid * 3 + 1]);
    }
    expect(hMaxY - hMinY).toBeLessThan(1.2);

    // Star lies flat in XZ with 5 distinct evenly spaced radial tips and low stress
    let sMinY = Infinity;
    let sMaxY = -Infinity;
    let sMaxStress = 0;
    for (const sid of star.stitchIds) {
      sMinY = Math.min(sMinY, geom.positions[sid * 3 + 1]);
      sMaxY = Math.max(sMaxY, geom.positions[sid * 3 + 1]);
      sMaxStress = Math.max(sMaxStress, geom.stress[sid]);
    }
    expect(sMaxY - sMinY).toBeLessThan(1.2);
    expect(sMaxStress).toBeLessThan(1.6);

    const starTips = star.stitchIds.filter((id) => compiled.stitches[id].label === 'spur turning ch');
    expect(starTips.length).toBe(5);
    const ox = star.defaultOffset[0];
    const oz = star.defaultOffset[2];
    const tipAngles = starTips
      .map((id) => Math.atan2(geom.positions[id * 3 + 2] - oz, geom.positions[id * 3] - ox))
      .sort((a, b) => a - b);
    for (let i = 0; i < 5; i++) {
      const next = i < 4 ? tipAngles[i + 1] : tipAngles[0] + Math.PI * 2;
      const diffDeg = ((next - tipAngles[i]) * 180) / Math.PI;
      expect(diffDeg).toBeGreaterThan(55);
      expect(diffDeg).toBeLessThan(90);
    }
  });

  it('unwraps parenthetical skip clauses, omitted units in next N, and double-paren counts', () => {
    const compiled = compilePattern(`
Pouch [teal]:
Rnd 1: 6 sc in a magic ring (6)
Rnd 2: inc 6 times ( (12)
Rnd 3: inc 12 times (24)
Rnd 4: sc in next 8 st, ch 6 (skip 6 st), sc in next 10 (24)
Rnd 5: sc in all 24 st (24)
`);
    expect(compiled.diagnostics).toEqual([]);
    const rows = compiled.rows;
    expect(rows.map((r) => r.emittedStitchCount)).toEqual([6, 12, 24, 24, 24]);
    expect(rows[1].declaredCount).toBe(12);

    const rnd4Sts = compiled.stitches.filter((s) => s.rowNumber === 4 && !s.isTurningChain);
    expect(rnd4Sts.filter((s) => s.kind === 'ch').length).toBe(6);
    expect(rnd4Sts.filter((s) => s.kind === 'sc').length).toBe(18);

    const geom = solveStitchGeometry(compiled);
    const maxStress = Math.max(...geom.stress);
    expect(maxStress).toBeLessThan(2.0);
  });

  it('resumes a paused piece after an intervening sub-piece when round numbering continues', () => {
    const compiled = compilePattern(`
Shell [blue]:
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2: inc 6 times (12)
Rnd 3: (sc in next st, inc in next st) repeat 6 times (18)
Rnd 4: sc in all 18 st (18)
Rnd 5: sc in next 5 st, ch 6 (skip 6 st), sc in next 7 (18)
Rnd 6: sc in all 18 st (18)
Do not fasten off. Next, work the pocket.

Pocket [coral]:
Rnd 1: sc in all 12 st (12)
Rnd 2: (sc in next 2 st, dec) repeat 3 times (9)
Rnd 3: (sc in next st, dec) repeat 3 times (6)
Fasten off, leaving a tail. We continue crocheting the shell.

Rnd 7: (sc in next st, dec) repeat 6 times (12)
Rnd 8: dec 6 times (6)
Fasten off.
`);
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const shell = compiled.pieces.find((p) => p.id === 'shell')!;
    const pocket = compiled.pieces.find((p) => p.id === 'pocket')!;
    const shellRows = compiled.rows.filter((r) => r.pieceId === shell.id);
    const pocketRows = compiled.rows.filter((r) => r.pieceId === pocket.id);

    expect(shellRows.map((r) => r.rowNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(shellRows.map((r) => r.emittedStitchCount)).toEqual([6, 12, 18, 18, 18, 18, 12, 6]);
    expect(pocketRows.map((r) => r.rowNumber)).toEqual([1, 2, 3]);
    expect(pocketRows.map((r) => r.emittedStitchCount)).toEqual([12, 9, 6]);
  });

  it('solves partial finishing rounds on top of wider tubes with low stress', () => {
    const compiled = compilePattern(`
Tip [white]:
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2: (sc in next st, inc) repeat 3 times (9)
Rnd 3: (sc in next 2 st, inc) repeat 3 times (12)
Rnd 4-5: sc in all 12 st (12)
Rnd 6: sc in next st, sl st in next st (2)
`);
    expect(compiled.diagnostics).toEqual([]);
    const geom = solveStitchGeometry(compiled);
    const maxStress = Math.max(...geom.stress);
    expect(maxStress).toBeLessThan(1.65);
  });

  it('shapes asymmetric boot/foot oval decreases cleanly without pinching or high stress', () => {
    const compiled = compilePattern(`
Boot [indigo]:
Rnd 1: start 6 sc in a magic ring (6)
Rnd 2: inc 6 times (12)
Rnd 3: sc in next st, inc in next 3 st, sc in next 3 st, inc in next 3 st, sc in next 2 st (18)
Rnd 4: sc in next st, (sc in next st, inc in next st) repeat 3 times, sc in next 3 st, (sc in next st, inc in next st) repeat 3 times, sc in next 2 st (24)
Rnd 5: sc in next st, (sc in next 2 st, inc in next st) repeat 3 times, sc in next 3 st, (sc in next 2 st, inc in next st) repeat 3 times, sc in next 2 st (30)
Rnd 6-8: sc in all 30 st (30)
Rnd 9: (sc in next st, dec) repeat 4 times, sc in next 18 st (26)
Rnd 10: dec 4 times, sc in next 18 st (22)
Rnd 11: dec 4 times, sc in next 14 st (18)
Rnd 12-14: sc in all 18 st (18)
Fasten off and stuff.
`);
    expect(compiled.diagnostics).toEqual([]);
    const geom = solveStitchGeometry(compiled, { iterations: 28 });
    const maxStress = Math.max(...geom.stress);
    expect(maxStress).toBeLessThan(2.0);
  });

  it('anchors rolled_rose_bouquet Calyx sepals onto all 5 Rnd 1 parents centered on the stem', () => {
    const roseEx = EXAMPLE_PATTERNS.find((e) => e.id === 'rolled_rose_bouquet')!;
    const compiled = compilePattern(roseEx.patternText, { dialect: roseEx.dialect });
    expect(compiled.diagnostics).toEqual([]);

    const calyx = compiled.pieces.find((p) => p.id === 'calyx')!;
    const rnd1Ids = new Set(
      calyx.stitchIds.filter(
        (id) =>
          compiled.stitches[id].rowNumber === 1 && compiled.stitches[id].kind !== 'magic_ring'
      )
    );
    expect(rnd1Ids.size).toBe(5);

    const rnd2Work = calyx.stitchIds
      .map((id) => compiled.stitches[id])
      .filter((s) => s.rowNumber === 2 && s.kind !== 'ch');
    expect(rnd2Work.length).toBe(10); // 5 pairs of (sc, sl st in same st)
    expect(rnd2Work.every((s) => s.anchors.length === 1)).toBe(true);

    const referencedParents = new Set(rnd2Work.map((s) => s.anchors[0].targetStitchId));
    expect(referencedParents).toEqual(rnd1Ids);

    const geom = solveStitchGeometry(compiled);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let sumX = 0;
    let sumZ = 0;
    let maxStress = 0;
    for (const id of calyx.stitchIds) {
      const x = geom.positions[id * 3];
      const z = geom.positions[id * 3 + 2];
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      sumX += x;
      sumZ += z;
      maxStress = Math.max(maxStress, geom.stress[id]);
    }
    const meanX = sumX / calyx.stitchIds.length;
    const meanZ = sumZ / calyx.stitchIds.length;
    expect(Math.hypot(meanX, meanZ)).toBeLessThan(0.6);
    expect(maxX - minX).toBeLessThan(7.6);
    expect(maxZ - minZ).toBeLessThan(7.6);
    expect(maxStress).toBeLessThan(1.8);
  });

  it('compiles and solves the assembled 9-piece Pocket Dragon Plushie CC0 showcase cleanly', () => {
    const dragonEx = EXAMPLE_PATTERNS.find((e) => e.id === 'starlight_dragon_plushie')!;
    expect(dragonEx).toBeDefined();
    const compiled = compilePattern(dragonEx.patternText, { dialect: dragonEx.dialect });
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.pieces.length).toBe(9);
    expect(compiled.assemblies.length).toBe(8);

    const body = compiled.pieces.find((p) => p.id === 'body')!;
    const bodyRows = compiled.rows.filter((r) => r.pieceId === body.id);
    expect(bodyRows.map((r) => r.rowNumber)).toEqual(
      Array.from({ length: 16 }, (_, idx) => idx + 1)
    );

    const tail = compiled.pieces.find((p) => p.id === 'tail')!;
    expect(tail.workMode).toBe('spiral_rounds');

    const leftWing = compiled.pieces.find((p) => p.id === 'left_wing')!;
    expect(leftWing.workMode).toBe('flat_rows');

    const geom = solveStitchGeometry(compiled);
    for (let i = 0; i < geom.positions.length; i++) {
      expect(Number.isFinite(geom.positions[i])).toBe(true);
    }
    const maxStress = Math.max(...geom.stress);
    expect(maxStress).toBeLessThan(3.4);

    const meanX = (pieceId: string) => {
      const p = compiled.pieces.find((x) => x.id === pieceId)!;
      return (
        p.stitchIds.reduce((acc, id) => acc + geom.positions[id * 3], 0) / p.stitchIds.length
      );
    };
    expect(meanX('left_horn')).toBeLessThan(-2);
    expect(meanX('right_horn')).toBeGreaterThan(2);
    expect(meanX('left_wing')).toBeLessThan(-3);
    expect(meanX('right_wing')).toBeGreaterThan(3);
    expect(meanX('left_foot')).toBeLessThan(-1.5);
    expect(meanX('right_foot')).toBeGreaterThan(1.5);
  });

  it('compiles and solves traditional Yarnspirations-style patterns (colon-less headers, wrapped lines, ordinal ranges, ch-2 rings, and tubular legs)', () => {
    const syntheticPrintedPattern = `Torso
With MC, ch 2.
1 rnd: 6 sc in 2nd ch from hook. 6 sc.
2nd rnd: 2 sc in each sc around. 12 sc.
3rd to 4th rnds: 1 sc in each sc around.
Secure safety eyes between 2nd and 3rd rnds.
5th rnd: *1 sc in next sc. 2 sc in next sc. Rep from * around.
18 sc.
6th rnd: (2 sc in next sc. 1 sc in next sc) 3 times. 1 sc in each
of last 12 sc. 21 sc.
7th and 8th rnds: 1 sc in each sc around
9th rnd: (1 sc in next sc. Sc2tog) twice. 1 sc in each of last
15 sc. 19 sts.
10th rnd: (Sc2tog) 6 times. 1 sc in each of last 7 sc. 13 sts.
Stuff Torso.
Fasten off, leaving a long end. Draw end tightly through
rem sts.
Ear Flap (make 2).
With MC, ch 2.
1st row: 4 sc in 2nd ch from hook.
Fasten off, leaving a long end. Sew 1st and last sc tog, forming
Ear Flap.
Snout
With MC, ch 2.
1st rnd: 3 sc in 2nd ch from hook. Join with sl st to first sc.
Fasten off.
With pink yarn, embroider nose on Snout.
Paw Tube (make 2).
Leaving long end for sewing, with MC, ch 6. Join with sl st to
first ch, making sure not to twist ch.
1st rnd: Ch 1. 1 sc in each ch around. 6 sc.
2nd rnd: 1 sc in each sc around.
3rd rnd: (1 sc in next sc. Sc2tog) twice. 4 sc.
4th and 5th rnds: 1 sc in each sc around.
Fasten off.`;

    const compiled = compilePattern(syntheticPrintedPattern);
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.pieces.map((p) => p.name)).toEqual([
      'Torso',
      'Ear Flap (make 2)',
      'Snout',
      'Paw Tube (make 2)',
    ]);

    const torso = compiled.pieces[0];
    expect(torso.workMode).toBe('spiral_rounds');
    expect(torso.closedBottom).toBe(true);
    expect(torso.stuffed).toBe(true);
    const torsoRows = compiled.rows.filter((r) => r.pieceId === torso.id);
    expect(torsoRows.map((r) => r.emittedStitchCount)).toEqual([
      2, 6, 12, 12, 12, 18, 21, 21, 21, 19, 13,
    ]);

    const earFlap = compiled.pieces[1];
    expect(earFlap.workMode).toBe('flat_rows');
    const earRows = compiled.rows.filter((r) => r.pieceId === earFlap.id);
    expect(earRows.map((r) => r.emittedStitchCount)).toEqual([2, 4]);

    const snout = compiled.pieces[2];
    expect(snout.workMode).toBe('joined_rounds');
    const snoutRows = compiled.rows.filter((r) => r.pieceId === snout.id);
    expect(snoutRows.map((r) => r.emittedStitchCount)).toEqual([2, 3]);

    const pawTube = compiled.pieces[3];
    expect(pawTube.workMode).toBe('joined_rounds');
    expect(pawTube.closedBottom).toBe(true);
    const pawRows = compiled.rows.filter((r) => r.pieceId === pawTube.id);
    expect(pawRows.map((r) => r.emittedStitchCount)).toEqual([7, 6, 6, 4, 4, 4]);

    const geom = solveStitchGeometry(compiled);
    for (let i = 0; i < geom.positions.length; i++) {
      expect(Number.isFinite(geom.positions[i])).toBe(true);
    }

    // Paw Tube (decreasing joined-round tube) must grow vertically in 3D, not flatten onto XZ plane
    let pawMinY = Infinity;
    let pawMaxY = -Infinity;
    for (const id of pawTube.stitchIds) {
      pawMinY = Math.min(pawMinY, geom.positions[id * 3 + 1]);
      pawMaxY = Math.max(pawMaxY, geom.positions[id * 3 + 1]);
    }
    expect(pawMaxY - pawMinY).toBeGreaterThan(1.5);

    // Syntax highlighting sanity checks for Yarnspirations tokens
    expect(highlightPatternLine('Torso', 0)).toBeTruthy();
    expect(highlightPatternLine('Ear Flap (make 2).', 15)).toBeTruthy();
    expect(highlightPatternLine('With MC, ch 2.', 1)).toBeTruthy();
    expect(highlightPatternLine('5th rnd: *1 sc in next sc. Rep from * around. 18 sc.', 6)).toBeTruthy();
  });

  it('detects attachments accurately and lays out pieces separately and unrolled in Exploded View', async () => {
    const dragonEx = EXAMPLE_PATTERNS.find((e) => e.id === 'starlight_dragon_plushie')!;
    const capyEx = EXAMPLE_PATTERNS.find((e) => e.id === 'capy_head_muzzle')!;
    const roseEx = EXAMPLE_PATTERNS.find((e) => e.id === 'rolled_rose_bouquet')!;
    const sphereEx = EXAMPLE_PATTERNS.find((e) => e.id === 'amigurumi_sphere')!;
    const shieldEx = EXAMPLE_PATTERNS.find((e) => e.id === 'shield_and_sword')!;
    const swatchEx = EXAMPLE_PATTERNS.find((e) => e.id === 'flat_swatch_sampler')!;

    const dragonComp = compilePattern(dragonEx.patternText, { dialect: dragonEx.dialect });
    const capyComp = compilePattern(capyEx.patternText, { dialect: capyEx.dialect });
    const roseComp = compilePattern(roseEx.patternText, { dialect: roseEx.dialect });
    const sphereComp = compilePattern(sphereEx.patternText, { dialect: sphereEx.dialect });
    const shieldComp = compilePattern(shieldEx.patternText, { dialect: shieldEx.dialect });
    const swatchComp = compilePattern(swatchEx.patternText, { dialect: swatchEx.dialect });
    const seamComp = compilePattern(`
Panel A:
Row 1: ch 5
Row 2: 4 sc

Panel B:
Row 1: ch 5
Row 2: 4 sc

@seam panel_a 0..3 -> panel_b 0..3
`);
    const beanieComp = compilePattern(`
Ribbed Beanie:
CH 20
Row 1: Start in fourth ch from hook, dc in next 17 st, turn (17)
Row 2-10: ch 3, BLO dc in next 17 st, turn (17)
Join the edges: 17 slst inserting your hook in the back loop of the last row and in the stitch of the starting chain to crochet the first and last rows together.
Close the top of the crown and pull the yarn to close the hole.
`);

    expect(hasPatternAttachments(dragonComp)).toBe(true);
    expect(hasPatternAttachments(capyComp)).toBe(true);
    expect(hasPatternAttachments(roseComp)).toBe(true);
    expect(hasPatternAttachments(seamComp)).toBe(true);
    expect(hasPatternAttachments(beanieComp)).toBe(true);
    expect(hasPatternAttachments(sphereComp)).toBe(false);
    expect(hasPatternAttachments(shieldComp)).toBe(false);
    expect(hasPatternAttachments(swatchComp)).toBe(false);

    // Helper for per-piece 3D bounding boxes
    const getPieceBox = (stitchIds: number[], pos: Float32Array) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const id of stitchIds) {
        const x = pos[id * 3];
        const y = pos[id * 3 + 1];
        const z = pos[id * 3 + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      return { minX, maxX, minY, maxY, minZ, maxZ };
    };

    // 1. Dragon plushie exploded layout: 9 separate pieces, finite coords, pairwise disjoint XZ boxes, minY near 0
    const dragonAssembled = solveStitchGeometry(dragonComp, { explodedView: false });
    const dragonExploded = solveStitchGeometry(dragonComp, { explodedView: true });
    for (let i = 0; i < dragonExploded.positions.length; i++) {
      expect(Number.isFinite(dragonExploded.positions[i])).toBe(true);
    }
    const dragonBoxes = dragonComp.pieces.map((p) =>
      getPieceBox(p.stitchIds, dragonExploded.positions)
    );
    for (const box of dragonBoxes) {
      expect(Math.abs(box.minY)).toBeLessThan(0.5);
    }
    for (let i = 0; i < dragonBoxes.length; i++) {
      for (let j = i + 1; j < dragonBoxes.length; j++) {
        const a = dragonBoxes[i];
        const b = dragonBoxes[j];
        const gapX = Math.max(a.minX - b.maxX, b.minX - a.maxX);
        const gapZ = Math.max(a.minZ - b.maxZ, b.minZ - a.maxZ);
        expect(Math.max(gapX, gapZ)).toBeGreaterThanOrEqual(3.5);
      }
    }

    const bodyIdx = dragonComp.pieces.findIndex((p) => p.id === 'body');
    const snoutIdx = dragonComp.pieces.findIndex((p) => p.id === 'snout');
    const wingIdx = dragonComp.pieces.findIndex((p) => p.id === 'left_wing');
    const centerOf = (box: ReturnType<typeof getPieceBox>) => [
      (box.minX + box.maxX) * 0.5,
      (box.minY + box.maxY) * 0.5,
      (box.minZ + box.maxZ) * 0.5,
    ];
    const dist3 = (a: number[], b: number[]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const assembledBodyBox = getPieceBox(
      dragonComp.pieces[bodyIdx].stitchIds,
      dragonAssembled.positions
    );
    const assembledSnoutBox = getPieceBox(
      dragonComp.pieces[snoutIdx].stitchIds,
      dragonAssembled.positions
    );
    const assembledWingBox = getPieceBox(
      dragonComp.pieces[wingIdx].stitchIds,
      dragonAssembled.positions
    );
    expect(dist3(centerOf(dragonBoxes[bodyIdx]), centerOf(dragonBoxes[snoutIdx]))).toBeGreaterThan(
      dist3(centerOf(assembledBodyBox), centerOf(assembledSnoutBox)) + 2
    );
    expect(dist3(centerOf(dragonBoxes[bodyIdx]), centerOf(dragonBoxes[wingIdx]))).toBeGreaterThan(
      dist3(centerOf(assembledBodyBox), centerOf(assembledWingBox)) + 2
    );

    // 2. Rolled Rose Bouquet exploded layout: Rose Strip uncoiled (spanX between 20 and 34) & zero stretched posts
    const roseAssembled = solveStitchGeometry(roseComp, { explodedView: false });
    const roseExploded = solveStitchGeometry(roseComp, { explodedView: true });
    const stripPiece = roseComp.pieces.find((p) => p.id === 'rose_strip')!;
    const stripBoxAssembled = getPieceBox(stripPiece.stitchIds, roseAssembled.positions);
    const stripBoxExploded = getPieceBox(stripPiece.stitchIds, roseExploded.positions);
    expect(stripBoxAssembled.maxX - stripBoxAssembled.minX).toBeLessThan(10);
    expect(stripBoxExploded.maxX - stripBoxExploded.minX).toBeGreaterThan(20);
    expect(stripBoxExploded.maxX - stripBoxExploded.minX).toBeLessThan(34);
    for (const sid of stripPiece.stitchIds) {
      const st = roseComp.stitches[sid];
      if (st.rowNumber !== 3 || st.isTurningChain || st.anchors.length === 0) continue;
      const aid = st.anchors[0].targetStitchId;
      const d = Math.hypot(
        roseExploded.positions[sid * 3] - roseExploded.positions[aid * 3],
        roseExploded.positions[sid * 3 + 1] - roseExploded.positions[aid * 3 + 1],
        roseExploded.positions[sid * 3 + 2] - roseExploded.positions[aid * 3 + 2]
      );
      expect(d).toBeLessThan(st.kind === 'sl_st' ? 1.5 : 3.5);
    }
    const roseBoxes = roseComp.pieces.map((p) => getPieceBox(p.stitchIds, roseExploded.positions));
    for (let i = 0; i < roseBoxes.length; i++) {
      for (let j = i + 1; j < roseBoxes.length; j++) {
        const a = roseBoxes[i];
        const b = roseBoxes[j];
        const gapX = Math.max(a.minX - b.maxX, b.minX - a.maxX);
        const gapZ = Math.max(a.minZ - b.maxZ, b.minZ - a.maxZ);
        expect(Math.max(gapX, gapZ)).toBeGreaterThanOrEqual(3.5);
      }
    }

    // 3. Tube-seam ribbed beanie unrolls into a flat panel when exploded
    const beanieAssembled = solveStitchGeometry(beanieComp, { explodedView: false });
    const beanieExploded = solveStitchGeometry(beanieComp, { explodedView: true });
    const beanieBoxAssembled = getPieceBox(beanieComp.pieces[0].stitchIds, beanieAssembled.positions);
    const beanieBoxExploded = getPieceBox(beanieComp.pieces[0].stitchIds, beanieExploded.positions);
    expect(beanieBoxAssembled.maxZ - beanieBoxAssembled.minZ).toBeGreaterThan(4);
    expect(beanieBoxExploded.maxZ - beanieBoxExploded.minZ).toBeLessThan(1.8);

    // 4. Graph fingerprint & share codec preserve explodedView
    expect(computeGraphFingerprint(dragonComp, null, false)).not.toBe(
      computeGraphFingerprint(dragonComp, null, true)
    );
    const hash = await encodeShareHash({ p: 'Head:\nRnd 1: 6 sc in MR (6)', e: 1 });
    const decoded = await decodeShareHash(hash);
    expect(decoded?.e).toBe(1);
  });
});

function computeBounds(pos: Float32Array): {
  min: [number, number, number];
  max: [number, number, number];
} {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    min[0] = Math.min(min[0], pos[i]);
    min[1] = Math.min(min[1], pos[i + 1]);
    min[2] = Math.min(min[2], pos[i + 2]);
    max[0] = Math.max(max[0], pos[i]);
    max[1] = Math.max(max[1], pos[i + 1]);
    max[2] = Math.max(max[2], pos[i + 2]);
  }
  return { min, max };
}
