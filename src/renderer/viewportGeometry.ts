import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  AttachmentSite,
  CompiledPattern,
  SolvedGeometry,
  StitchKind,
  StitchNode,
} from '../core/model/types';

export type RenderViewMode = 'yarn' | 'diagram';
export type ColorSchemeMode = 'yarn' | 'rows' | 'stitch_type' | 'tension';

export interface ViewportSettings {
  viewMode: RenderViewMode;
  colorMode: ColorSchemeMode;
  currentStep: number; // Global stitch index (0..N-1)
  showGhostFuture: boolean;
  leftHanded: boolean;
  soloPieceId: string | null;
  autoFollowHook: boolean;
  isDarkTheme: boolean;
  showPieceLabels?: boolean;
  explodedView?: boolean;
}

export const STITCH_TYPE_COLORS: Record<StitchKind, string> = {
  magic_ring: '#F8FAFC',
  ch: '#FBBF24',
  sl_st: '#94A3B8',
  sc: '#38BDF8',
  hdc: '#14B8A6',
  dc: '#A78BFA',
  tr: '#FB923C',
  cluster: '#F97316',
  bobble: '#EC4899',
  puff: '#22D3EE',
  popcorn: '#EAB308',
};

export const STITCH_TYPE_EXTRA_COLORS = {
  inc: '#22C55E', // Vivid emerald green for increases
  dec: '#F43F5E', // Vivid rose red for decreases (2tog / 3tog)
  loop: '#E879F9', // Fuchsia for BLO / FLO single crochet relief
  post: '#06B6D4', // Cyan for Front Post / Back Post stitches
} as const;

export const ROW_CYCLE_PALETTE = [
  '#38BDF8',
  '#34D399',
  '#FBBF24',
  '#F472B6',
  '#A78BFA',
  '#FB923C',
  '#2DD4BF',
  '#E879F9',
];

export interface MergedMeshBatch {
  color: THREE.Color;
  isCurrent: boolean;
  geometry: THREE.BufferGeometry;
}

export interface PlushYarnSceneData {
  batches: MergedMeshBatch[];
  ghostLineVertices: number[];
  ghostPoints: THREE.Vector3[];
}

export interface DiagramSceneData {
  batches: MergedMeshBatch[];
  workingPaths: THREE.Vector3[][];
  ghostLineVertices: number[];
}

export function getSolvedVec3(
  arr: Float32Array,
  id: number,
  leftHanded: boolean
): THREE.Vector3 {
  const mirrorSign = leftHanded ? -1 : 1;
  return new THREE.Vector3(arr[id * 3] * mirrorSign, arr[id * 3 + 1], arr[id * 3 + 2]);
}

export function resolveStitchTypeColorHex(st: StitchNode): string {
  if (
    st.kind === 'magic_ring' ||
    st.kind === 'ch' ||
    st.kind === 'sl_st' ||
    st.kind === 'cluster' ||
    st.kind === 'bobble' ||
    st.kind === 'puff' ||
    st.kind === 'popcorn'
  ) {
    return STITCH_TYPE_COLORS[st.kind];
  }
  if (st.anchors.length > 1 || /\bdec\b|\dtog\b/i.test(st.label)) {
    return STITCH_TYPE_EXTRA_COLORS.dec;
  }
  const site = st.anchors[0]?.site;
  if (site === 'front_post' || site === 'back_post') {
    return STITCH_TYPE_EXTRA_COLORS.post;
  }
  if (st.kind === 'sc') {
    if (/\binc\b|in same target/i.test(st.label)) {
      return STITCH_TYPE_EXTRA_COLORS.inc;
    }
    if (site === 'blo' || site === 'flo') {
      return STITCH_TYPE_EXTRA_COLORS.loop;
    }
    return STITCH_TYPE_COLORS.sc;
  }
  return STITCH_TYPE_COLORS[st.kind] ?? '#38BDF8';
}

export function resolveStitchColor(
  st: StitchNode,
  stressVal: number,
  colorMode: ColorSchemeMode
): THREE.Color {
  switch (colorMode) {
    case 'yarn':
      return new THREE.Color(st.colorHex);
    case 'rows':
      return new THREE.Color(
        ROW_CYCLE_PALETTE[Math.abs(st.rowNumber) % ROW_CYCLE_PALETTE.length]
      );
    case 'stitch_type':
      return new THREE.Color(resolveStitchTypeColorHex(st));
    case 'tension': {
      // 0.7 = blue, 1.0 = emerald, 1.4+ = red-amber
      if (stressVal < 0.9) {
        return new THREE.Color('#38BDF8').lerp(new THREE.Color('#34D399'), stressVal / 0.9);
      }
      const t = Math.min(1, (stressVal - 1.0) / 0.45);
      return new THREE.Color('#34D399').lerp(new THREE.Color('#EF4444'), Math.max(0, t));
    }
  }
}

/**
 * Computes the exact 3D coordinate of a specific loop / post site on parent stitch `targetId`.
 */
export function getAttachmentSiteWorldPos(
  pattern: CompiledPattern | null,
  geom: SolvedGeometry | null,
  targetId: number,
  site: AttachmentSite,
  leftHanded: boolean
): THREE.Vector3 {
  if (!geom) return new THREE.Vector3();
  const base = getSolvedVec3(geom.positions, targetId, leftHanded);
  const normal = getSolvedVec3(geom.normals, targetId, leftHanded).normalize();

  if (site === 'flo') {
    return base.clone().addScaledVector(normal, 0.22);
  }
  if (site === 'blo') {
    return base.clone().addScaledVector(normal, -0.22);
  }
  if (site === 'front_post' || site === 'back_post') {
    const parentSt = pattern?.stitches[targetId];
    const grandAnchor = parentSt?.anchors[0];
    const postMid = grandAnchor
      ? base
          .clone()
          .lerp(getSolvedVec3(geom.positions, grandAnchor.targetStitchId, leftHanded), 0.45)
      : base.clone();
    return postMid.addScaledVector(normal, site === 'front_post' ? 0.26 : -0.26);
  }
  if (site === 'chain_underside') {
    return base.clone().add(new THREE.Vector3(0, -0.16, 0));
  }
  return base;
}

export function computeScopeStepRange(
  pattern: CompiledPattern,
  settings: Pick<ViewportSettings, 'currentStep' | 'soloPieceId'>
): { maxStep: number; scopeEndId: number; isScrubbingMidPattern: boolean } {
  const maxStep = Math.max(0, Math.min(pattern.stitches.length - 1, settings.currentStep));
  const soloPiece = settings.soloPieceId
    ? pattern.pieces.find((p) => p.id === settings.soloPieceId) ?? null
    : null;
  const scopeEndId =
    soloPiece && soloPiece.stitchIds.length > 0
      ? soloPiece.stitchIds[soloPiece.stitchIds.length - 1]
      : pattern.stitches.length - 1;
  return {
    maxStep,
    scopeEndId,
    isScrubbingMidPattern: maxStep < scopeEndId,
  };
}

export function findNearestStitchId(
  pattern: CompiledPattern,
  geom: SolvedGeometry,
  point: THREE.Vector3,
  startIdx: number,
  endIdx: number,
  soloPieceId: string | null,
  leftHanded: boolean
): number {
  const lo = Math.max(0, startIdx);
  const hi = Math.min(pattern.stitches.length - 1, endIdx);
  let bestId = -1;
  let bestDistSq = Infinity;

  for (let i = lo; i <= hi; i++) {
    const st = pattern.stitches[i];
    if (soloPieceId && st.pieceId !== soloPieceId) continue;
    const sp = getSolvedVec3(geom.positions, i, leftHanded);
    const dSq = sp.distanceToSquared(point);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestId = st.id;
    }
  }

  return bestId;
}

export function buildPlushYarnData(
  pattern: CompiledPattern,
  geom: SolvedGeometry,
  settings: Pick<
    ViewportSettings,
    'soloPieceId' | 'showGhostFuture' | 'leftHanded' | 'colorMode'
  >,
  maxStep: number,
  isScrubbingMidPattern: boolean
): PlushYarnSceneData {
  const yarnRadius = 0.16;
  const ghostPoints: THREE.Vector3[] = [];
  const ghostLineVertices: number[] = [];

  // Group tube geometries by material key (`hex` or `hex:current`) so 6,000+ tubes merge into ~8 WebGL draw calls
  const rawBatches = new Map<
    string,
    {
      color: THREE.Color;
      isCurrent: boolean;
      geos: THREE.BufferGeometry[];
    }
  >();

  const addGeoToBatch = (
    color: THREE.Color,
    isCurrent: boolean,
    tubeGeo: THREE.BufferGeometry
  ) => {
    const key = isCurrent ? `${color.getHexString()}:cur` : color.getHexString();
    let batch = rawBatches.get(key);
    if (!batch) {
      batch = { color: color.clone(), isCurrent, geos: [] };
      rawBatches.set(key, batch);
    }
    batch.geos.push(tubeGeo);
  };

  for (let i = 0; i < pattern.stitches.length; i++) {
    const st = pattern.stitches[i];
    if (settings.soloPieceId && st.pieceId !== settings.soloPieceId) continue;

    const pos = getSolvedVec3(geom.positions, i, settings.leftHanded);
    if (i > maxStep) {
      if (settings.showGhostFuture) {
        ghostPoints.push(pos);
        if (st.prevStitchId !== null && pattern.stitches[st.prevStitchId]?.pieceId === st.pieceId) {
          const pPrev = getSolvedVec3(geom.positions, st.prevStitchId, settings.leftHanded);
          ghostLineVertices.push(pPrev.x, pPrev.y, pPrev.z, pos.x, pos.y, pos.z);
        }
      }
      continue;
    }

    if (st.kind === 'magic_ring') {
      const ringGeo = new THREE.TorusGeometry(0.36, 0.11, 8, 18);
      ringGeo.rotateX(Math.PI / 2);
      ringGeo.translate(pos.x, pos.y, pos.z);
      addGeoToBatch(resolveStitchColor(st, 1.0, settings.colorMode), false, ringGeo);
      continue;
    }

    const tangent = getSolvedVec3(geom.tangents, i, settings.leftHanded).normalize();
    const normal = getSolvedVec3(geom.normals, i, settings.leftHanded).normalize();
    const isCurrent = isScrubbingMidPattern && i === maxStep;
    const baseColor = resolveStitchColor(st, geom.stress[i], settings.colorMode);

    // 1. Watertight Closed Top V-Loop Ring (`closed = true` -> zero open hollow ends, interlocks with neighbors)
    const halfW = st.isTurningChain ? 0.36 : 0.54;
    const loopSpread = st.kind === 'ch' ? 0.16 : 0.21;
    const chainTwist = st.kind === 'ch' ? (i % 2 === 0 ? 1 : -1) * 0.06 : 0;
    const pBack = pos
      .clone()
      .addScaledVector(tangent, -halfW)
      .addScaledVector(normal, chainTwist);
    const pBackSide = pos.clone().addScaledVector(normal, -loopSpread);
    const pFront = pos
      .clone()
      .addScaledVector(tangent, halfW)
      .addScaledVector(normal, -chainTwist);
    const pFrontSide = pos.clone().addScaledVector(normal, loopSpread);

    const capCurve = new THREE.CatmullRomCurve3([pBack, pBackSide, pFront, pFrontSide], true);
    const capGeo = new THREE.TubeGeometry(
      capCurve,
      12,
      st.kind === 'bobble' || st.kind === 'puff' || st.kind === 'popcorn'
        ? yarnRadius * 1.4
        : yarnRadius,
      6,
      true
    );
    addGeoToBatch(baseColor, isCurrent, capGeo);

    // 2. Watertight Closed Post Loop reaching down through the exact parent attachment site(s)
    if (st.anchors.length > 0) {
      for (let aIdx = 0; aIdx < st.anchors.length; aIdx++) {
        const anc = st.anchors[aIdx];
        const anchorWorld = getAttachmentSiteWorldPos(
          pattern,
          geom,
          anc.targetStitchId,
          anc.site,
          settings.leftHanded
        );
        if (pos.distanceTo(anchorWorld) < 0.08) continue;

        const legOffset = st.anchors.length > 1 ? (aIdx - 0.5) * 0.18 : 0;
        const legLeftTop = pos.clone().addScaledVector(tangent, -0.17 + legOffset);
        const legRightTop = pos.clone().addScaledVector(tangent, 0.17 + legOffset);
        const midBulge = pos
          .clone()
          .lerp(anchorWorld, 0.5)
          .addScaledVector(
            normal,
            st.kind === 'bobble' || st.kind === 'popcorn' || st.kind === 'puff' ? 0.42 : 0.07
          );

        const postCurve = new THREE.CatmullRomCurve3(
          [
            legLeftTop,
            midBulge.clone().addScaledVector(tangent, -0.13),
            anchorWorld,
            midBulge.clone().addScaledVector(tangent, 0.13),
            legRightTop,
          ],
          true
        );
        const postGeo = new THREE.TubeGeometry(postCurve, 12, yarnRadius * 0.88, 6, true);
        addGeoToBatch(baseColor, isCurrent, postGeo);
      }
    }

    // 3. Continuous Working-Yarn Connector from `prevStitchId` -> `id`
    if (st.prevStitchId !== null && pattern.stitches[st.prevStitchId]?.pieceId === st.pieceId) {
      const prevPos = getSolvedVec3(geom.positions, st.prevStitchId, settings.leftHanded);
      const stepDist = prevPos.distanceTo(pos);
      if (stepDist > 0.12 && stepDist < 4.5) {
        const midBridge = prevPos.clone().lerp(pos, 0.5).addScaledVector(normal, -0.05);
        const linkCurve = new THREE.CatmullRomCurve3(
          [prevPos, midBridge, pos, midBridge.clone().addScaledVector(normal, 0.04)],
          true
        );
        const linkGeo = new THREE.TubeGeometry(linkCurve, 8, yarnRadius * 0.72, 5, true);
        addGeoToBatch(baseColor, isCurrent, linkGeo);
      }
    }
  }

  const batches: MergedMeshBatch[] = [];
  for (const batch of rawBatches.values()) {
    if (batch.geos.length === 0) continue;
    const merged = mergeGeometries(batch.geos, false);
    for (const g of batch.geos) {
      g.dispose();
    }
    if (merged) {
      batches.push({
        color: batch.color,
        isCurrent: batch.isCurrent,
        geometry: merged,
      });
    }
  }

  return { batches, ghostLineVertices, ghostPoints };
}

export function buildDiagramData(
  pattern: CompiledPattern,
  geom: SolvedGeometry,
  settings: Pick<
    ViewportSettings,
    'soloPieceId' | 'showGhostFuture' | 'leftHanded' | 'colorMode'
  >,
  maxStep: number
): DiagramSceneData {
  const workingPaths: THREE.Vector3[][] = [];
  let currentPath: THREE.Vector3[] = [];
  const ghostLineVertices: number[] = [];
  let lastPieceId = '';

  const rawBatches = new Map<
    string,
    {
      color: THREE.Color;
      geos: THREE.BufferGeometry[];
    }
  >();

  const addDiagGeo = (color: THREE.Color, g: THREE.BufferGeometry) => {
    const key = color.getHexString();
    let batch = rawBatches.get(key);
    if (!batch) {
      batch = { color: color.clone(), geos: [] };
      rawBatches.set(key, batch);
    }
    batch.geos.push(g);
  };

  const flushWorkingPath = () => {
    if (currentPath.length >= 2) {
      workingPaths.push(currentPath);
    }
    currentPath = [];
  };

  for (let i = 0; i < pattern.stitches.length; i++) {
    const st = pattern.stitches[i];
    if (settings.soloPieceId && st.pieceId !== settings.soloPieceId) continue;

    const pos = getSolvedVec3(geom.positions, i, settings.leftHanded);
    if (i > maxStep) {
      if (settings.showGhostFuture && st.prevStitchId !== null) {
        const prevSt = pattern.stitches[st.prevStitchId];
        if (prevSt && prevSt.pieceId === st.pieceId) {
          const pPrev = getSolvedVec3(geom.positions, st.prevStitchId, settings.leftHanded);
          ghostLineVertices.push(pPrev.x, pPrev.y, pPrev.z, pos.x, pos.y, pos.z);
        }
      }
      continue;
    }

    if (st.pieceId !== lastPieceId) {
      flushWorkingPath();
      lastPieceId = st.pieceId;
    }
    currentPath.push(pos);

    const tangent = getSolvedVec3(geom.tangents, i, settings.leftHanded).normalize();
    const normal = getSolvedVec3(geom.normals, i, settings.leftHanded).normalize();
    const color = resolveStitchColor(st, geom.stress[i], settings.colorMode);
    const backColor = color.clone().multiplyScalar(0.68);

    const nodeGeo = new THREE.SphereGeometry(st.kind === 'magic_ring' ? 0.24 : 0.14, 8, 6);
    nodeGeo.translate(pos.x, pos.y, pos.z);
    addDiagGeo(color, nodeGeo);

    if (st.kind !== 'magic_ring') {
      const flStart = pos.clone().addScaledVector(tangent, -0.32).addScaledVector(normal, 0.18);
      const flEnd = pos.clone().addScaledVector(tangent, 0.32).addScaledVector(normal, 0.08);
      const blStart = pos.clone().addScaledVector(tangent, -0.32).addScaledVector(normal, -0.18);
      const blEnd = pos.clone().addScaledVector(tangent, 0.32).addScaledVector(normal, -0.08);

      const flGeo = new THREE.TubeGeometry(new THREE.LineCurve3(flStart, flEnd), 2, 0.048, 5, false);
      const blGeo = new THREE.TubeGeometry(new THREE.LineCurve3(blStart, blEnd), 2, 0.048, 5, false);
      addDiagGeo(color, flGeo);
      addDiagGeo(backColor, blGeo);
    }

    for (const anc of st.anchors) {
      const targetPos = getAttachmentSiteWorldPos(
        pattern,
        geom,
        anc.targetStitchId,
        anc.site,
        settings.leftHanded
      );
      const dist = pos.distanceTo(targetPos);
      if (dist > 0.05) {
        const rodCurve = new THREE.LineCurve3(targetPos, pos);
        const rodGeo = new THREE.TubeGeometry(rodCurve, 2, 0.055, 5, false);
        addDiagGeo(color, rodGeo);
      }
    }
  }

  flushWorkingPath();

  const batches: MergedMeshBatch[] = [];
  for (const batch of rawBatches.values()) {
    if (batch.geos.length === 0) continue;
    const merged = mergeGeometries(batch.geos, false);
    for (const g of batch.geos) {
      g.dispose();
    }
    if (merged) {
      batches.push({
        color: batch.color,
        isCurrent: false,
        geometry: merged,
      });
    }
  }

  return { batches, workingPaths, ghostLineVertices };
}
