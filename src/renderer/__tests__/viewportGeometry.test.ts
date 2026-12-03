import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { compilePattern } from '../../core/compiler/virtualHook';
import { solveStitchGeometry } from '../../core/physics/solver';
import {
  buildDiagramData,
  buildPlushYarnData,
  computeScopeStepRange,
  findNearestStitchId,
  getAttachmentSiteWorldPos,
  getSolvedVec3,
  resolveStitchColor,
  ROW_CYCLE_PALETTE,
  STITCH_TYPE_COLORS,
  STITCH_TYPE_EXTRA_COLORS,
} from '../viewportGeometry';

function assertFinitePositions(geo: THREE.BufferGeometry): number {
  const posAttr = geo.getAttribute('position');
  expect(posAttr).toBeDefined();
  expect(posAttr.count).toBeGreaterThan(0);
  for (let i = 0; i < posAttr.count; i++) {
    expect(Number.isFinite(posAttr.getX(i))).toBe(true);
    expect(Number.isFinite(posAttr.getY(i))).toBe(true);
    expect(Number.isFinite(posAttr.getZ(i))).toBe(true);
  }
  return posAttr.count;
}

describe('viewportGeometry pure 3D builders', () => {
  it('mirrors X coordinates cleanly in left-handed mode', () => {
    const arr = new Float32Array([2.5, 1.0, -3.0]);
    const right = getSolvedVec3(arr, 0, false);
    const left = getSolvedVec3(arr, 0, true);

    expect(right.toArray()).toEqual([2.5, 1.0, -3.0]);
    expect(left.toArray()).toEqual([-2.5, 1.0, -3.0]);
  });

  it('resolves stitch colors for yarn, rows, stitch_type, and tension modes', () => {
    const compiled = compilePattern(`
Head [coral]:
1. 6 sc in a magic ring (6)
2. 6 dc (12)
`);
    const scStitch = compiled.stitches.find((s) => s.kind === 'sc')!;
    const dcStitch = compiled.stitches.find((s) => s.kind === 'dc')!;

    expect(resolveStitchColor(scStitch, 1.0, 'yarn').getHexString()).toBe(
      new THREE.Color(scStitch.colorHex).getHexString()
    );
    expect(resolveStitchColor(dcStitch, 1.0, 'rows').getHexString()).toBe(
      new THREE.Color(
        ROW_CYCLE_PALETTE[Math.abs(dcStitch.rowNumber) % ROW_CYCLE_PALETTE.length]
      ).getHexString()
    );
    expect(resolveStitchColor(dcStitch, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_COLORS.dc).getHexString()
    );

    const loose = resolveStitchColor(scStitch, 0.5, 'tension');
    const highTension = resolveStitchColor(scStitch, 1.6, 'tension');
    expect(loose.getHexString()).not.toBe(highTension.getHexString());
    expect(highTension.getHexString()).toBe(new THREE.Color('#EF4444').getHexString());
  });

  it('distinguishes inc, dec, BLO/FLO, FP/BP, and standard stitch kinds in stitch_type mode', () => {
    const compiled = compilePattern(`
Sampler:
1. Ch 6
2. 2 sc, inc, dec
3. BLO 2 sc, FLO 2 sc
4. FPdc, hdc, dc, tr
`);
    const chSt = compiled.stitches.find((s) => s.kind === 'ch' && !s.isTurningChain)!;
    const plainSc = compiled.stitches.find(
      (s) =>
        s.kind === 'sc' &&
        s.anchors.length === 1 &&
        s.anchors[0].site === 'both_loops' &&
        !/\binc\b/i.test(s.label)
    )!;
    const incSc = compiled.stitches.find((s) => s.kind === 'sc' && /\binc\b/i.test(s.label))!;
    const decSc = compiled.stitches.find((s) => s.anchors.length > 1)!;
    const bloSc = compiled.stitches.find(
      (s) => s.kind === 'sc' && s.anchors[0]?.site === 'blo'
    )!;
    const floSc = compiled.stitches.find(
      (s) => s.kind === 'sc' && s.anchors[0]?.site === 'flo'
    )!;
    const fpDc = compiled.stitches.find((s) => s.anchors[0]?.site === 'front_post')!;
    const hdcSt = compiled.stitches.find((s) => s.kind === 'hdc')!;
    const dcSt = compiled.stitches.find(
      (s) => s.kind === 'dc' && s.anchors[0]?.site === 'both_loops'
    )!;
    const trSt = compiled.stitches.find((s) => s.kind === 'tr')!;

    expect(resolveStitchColor(chSt, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_COLORS.ch).getHexString()
    );
    expect(resolveStitchColor(plainSc, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_COLORS.sc).getHexString()
    );
    expect(resolveStitchColor(incSc, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_EXTRA_COLORS.inc).getHexString()
    );
    expect(resolveStitchColor(decSc, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_EXTRA_COLORS.dec).getHexString()
    );
    expect(resolveStitchColor(bloSc, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_EXTRA_COLORS.loop).getHexString()
    );
    expect(resolveStitchColor(floSc, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_EXTRA_COLORS.loop).getHexString()
    );
    expect(resolveStitchColor(fpDc, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_EXTRA_COLORS.post).getHexString()
    );
    expect(resolveStitchColor(hdcSt, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_COLORS.hdc).getHexString()
    );
    expect(resolveStitchColor(dcSt, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_COLORS.dc).getHexString()
    );
    expect(resolveStitchColor(trSt, 1.0, 'stitch_type').getHexString()).toBe(
      new THREE.Color(STITCH_TYPE_COLORS.tr).getHexString()
    );
  });

  it('computes distinct 3D attachment site offsets for FLO, BLO, post, and chain underside', () => {
    const compiled = compilePattern(`
1. Ch 4
2. 3 sc
3. FLO 3 sc
`);
    const geom = solveStitchGeometry(compiled, { iterations: 12 });

    expect(getAttachmentSiteWorldPos(null, null, 0, 'both_loops', false).toArray()).toEqual([
      0, 0, 0,
    ]);

    const bothPos = getAttachmentSiteWorldPos(compiled, geom, 4, 'both_loops', false);
    const floPos = getAttachmentSiteWorldPos(compiled, geom, 4, 'flo', false);
    const bloPos = getAttachmentSiteWorldPos(compiled, geom, 4, 'blo', false);
    const fpPos = getAttachmentSiteWorldPos(compiled, geom, 4, 'front_post', false);
    const bpPos = getAttachmentSiteWorldPos(compiled, geom, 4, 'back_post', false);
    const underPos = getAttachmentSiteWorldPos(compiled, geom, 1, 'chain_underside', false);

    expect(floPos.distanceTo(bothPos)).toBeCloseTo(0.22, 4);
    expect(bloPos.distanceTo(bothPos)).toBeCloseTo(0.22, 4);
    expect(floPos.distanceTo(bloPos)).toBeCloseTo(0.44, 4);
    expect(fpPos.distanceTo(bpPos)).toBeCloseTo(0.52, 4);
    expect(underPos.y).toBeLessThan(
      getAttachmentSiteWorldPos(compiled, geom, 1, 'both_loops', false).y
    );
  });

  it('computes scope step ranges for full patterns and solo pieces', () => {
    const compiled = compilePattern(`
Head [tan]:
1. 6 sc in a magic ring (6)
2. 6 inc (12)

Ear [brown]:
1. 4 sc in a magic ring (4)
`);
    const full = computeScopeStepRange(compiled, { currentStep: 999999, soloPieceId: null });
    expect(full.maxStep).toBe(compiled.stitches.length - 1);
    expect(full.isScrubbingMidPattern).toBe(false);

    const mid = computeScopeStepRange(compiled, { currentStep: 5, soloPieceId: null });
    expect(mid.maxStep).toBe(5);
    expect(mid.isScrubbingMidPattern).toBe(true);

    const headPiece = compiled.pieces[0];
    const soloHead = computeScopeStepRange(compiled, {
      currentStep: headPiece.stitchIds[headPiece.stitchIds.length - 1],
      soloPieceId: headPiece.id,
    });
    expect(soloHead.isScrubbingMidPattern).toBe(false);
  });

  it('builds valid merged plush yarn geometries, current highlight batch, ghost points, and solo filtering', () => {
    const compiled = compilePattern(`
Body [sky]:
1. 6 sc in a magic ring (6)
2. 6 inc (12)
3. Chain, turn, 3 sc, bobble, 3 sc

Horn [gold]:
1. 4 sc in a magic ring (4)
`);
    const geom = solveStitchGeometry(compiled, { iterations: 16 });
    const midStep = 10;

    const scene = buildPlushYarnData(
      compiled,
      geom,
      {
        soloPieceId: null,
        showGhostFuture: true,
        leftHanded: false,
        colorMode: 'yarn',
      },
      midStep,
      true
    );

    expect(scene.batches.length).toBeGreaterThanOrEqual(2);
    expect(scene.batches.some((b) => b.isCurrent)).toBe(true);
    expect(scene.ghostPoints.length).toBe(compiled.stitches.length - (midStep + 1));
    expect(scene.ghostLineVertices.length).toBeGreaterThan(0);

    let totalVerts = 0;
    for (const batch of scene.batches) {
      totalVerts += assertFinitePositions(batch.geometry);
      batch.geometry.dispose();
    }
    expect(totalVerts).toBeGreaterThan(500);

    // Ghost future disabled & solo piece enabled
    const hornId = compiled.pieces[1].id;
    const soloScene = buildPlushYarnData(
      compiled,
      geom,
      {
        soloPieceId: hornId,
        showGhostFuture: false,
        leftHanded: true,
        colorMode: 'stitch_type',
      },
      compiled.stitches.length - 1,
      false
    );
    expect(soloScene.ghostPoints).toHaveLength(0);
    expect(soloScene.ghostLineVertices).toHaveLength(0);
    expect(soloScene.batches.length).toBeGreaterThan(0);
    for (const batch of soloScene.batches) {
      assertFinitePositions(batch.geometry);
      batch.geometry.dispose();
    }
  });

  it('builds valid merged 3D diagram geometries with working paths and anchor rods', () => {
    const compiled = compilePattern(`
PartA [emerald]:
1. 6 sc in a magic ring (6)
2. FLO 6 sc (6)

PartB [coral]:
1. Ch 4
2. BLO 3 sc
`);
    const geom = solveStitchGeometry(compiled, { iterations: 14 });
    const maxStep = compiled.stitches.length - 3;

    const diagram = buildDiagramData(
      compiled,
      geom,
      {
        soloPieceId: null,
        showGhostFuture: true,
        leftHanded: false,
        colorMode: 'rows',
      },
      maxStep
    );

    expect(diagram.batches.length).toBeGreaterThan(0);
    expect(diagram.workingPaths.length).toBe(2);
    expect(diagram.ghostLineVertices.length).toBeGreaterThan(0);

    for (const batch of diagram.batches) {
      assertFinitePositions(batch.geometry);
      batch.geometry.dispose();
    }
  });

  it('finds nearest stitch within solid or ghost step ranges and respects soloPieceId', () => {
    const compiled = compilePattern(`
Body [sky]:
1. 6 sc in a magic ring (6)
2. 6 inc (12)

Ear [tan]:
1. 4 sc in a magic ring (4)
`);
    const geom = solveStitchGeometry(compiled, { iterations: 12 });
    const maxStep = 8;
    const futureStitch = compiled.stitches[14];
    const futurePos = getSolvedVec3(geom.positions, futureStitch.id, false);

    // Searching solid range 0..maxStep cannot return futureStitch
    const solidPick = findNearestStitchId(compiled, geom, futurePos, 0, maxStep, null, false);
    expect(solidPick).toBeLessThanOrEqual(maxStep);
    expect(solidPick).toBeGreaterThanOrEqual(0);

    // Searching ghost range maxStep+1..end returns futureStitch exactly
    const ghostPick = findNearestStitchId(
      compiled,
      geom,
      futurePos,
      maxStep + 1,
      compiled.stitches.length - 1,
      null,
      false
    );
    expect(ghostPick).toBe(futureStitch.id);

    // Solo piece filtering restricts results to that piece
    const earPiece = compiled.pieces[1];
    const earPick = findNearestStitchId(
      compiled,
      geom,
      futurePos,
      0,
      compiled.stitches.length - 1,
      earPiece.id,
      false
    );
    expect(compiled.stitches[earPick].pieceId).toBe(earPiece.id);
  });
});
