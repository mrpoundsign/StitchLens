import {
  AssemblyConstraint,
  CompiledPattern,
  PieceSummary,
  PieceWorkMode,
  SolvedGeometry,
  STITCH_DIMENSIONS,
  StitchNode,
} from '../model/types';

interface DistanceConstraint {
  a: number;
  b: number;
  restLength: number;
  compliance: number;
  isPrimaryPost: boolean;
  enforceUpwardY: boolean;
}

export interface SolveOptions {
  iterations?: number;
  stuffingOverride?: boolean | null;
  explodedView?: boolean;
}

/**
 * Returns true if the compiled pattern contains any multi-piece or edge attachments
 * (`@attach`, `@glue`, `@seam`, `@coil`, floral `@stem`s, or `tubeSeam` cylindrical joins).
 */
export function hasPatternAttachments(pattern: CompiledPattern): boolean {
  return (
    pattern.assemblies.length > 0 ||
    pattern.stems.length > 0 ||
    pattern.pieces.some((p) => Boolean(p.tubeSeam))
  );
}

function evalPolyline(points: [number, number, number][], t: number): {
  pos: [number, number, number];
  tangent: [number, number, number];
} {
  if (points.length === 0) {
    return { pos: [0, 0, 0], tangent: [0, 1, 0] };
  }
  if (points.length === 1) {
    return { pos: [...points[0]], tangent: [0, 1, 0] };
  }
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (points.length - 1);
  const seg = Math.min(points.length - 2, Math.floor(scaled));
  const frac = scaled - seg;
  const p0 = points[seg];
  const p1 = points[seg + 1];
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dz = p1[2] - p0[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  return {
    pos: [p0[0] + dx * frac, p0[1] + dy * frac, p0[2] + dz * frac],
    tangent: [dx / len, dy / len, dz / len],
  };
}

function rotateEuler(
  v: [number, number, number],
  euler: [number, number, number]
): [number, number, number] {
  let [x, y, z] = v;
  const [rx, ry, rz] = euler;
  if (rx !== 0) {
    const c = Math.cos(rx);
    const s = Math.sin(rx);
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny;
    z = nz;
  }
  if (ry !== 0) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    const nx = x * c + z * s;
    const nz = -x * s + z * c;
    x = nx;
    z = nz;
  }
  if (rz !== 0) {
    const c = Math.cos(rz);
    const s = Math.sin(rz);
    const nx = x * c - y * s;
    const ny = x * s + y * c;
    x = nx;
    y = ny;
  }
  return [x, y, z];
}

/**
 * Constructively seeds 3D coordinates piece-by-piece and row-by-row
 * before XPBD constraint relaxation refines local stitch spacing, curvature, and buckling.
 */
function seedInitialPositions(
  pattern: CompiledPattern,
  pos: Float32Array,
  explodedView = false
): void {
  const { stitches, rows, pieces } = pattern;

  for (const piece of pieces) {
    const pieceRows = rows.filter((r) => r.pieceId === piece.id);
    if (pieceRows.length === 0) continue;

    const startsInRound =
      piece.stitchIds.some((id) => stitches[id].kind === 'magic_ring') ||
      pieceRows.some((r) => r.workMode !== 'flat_rows');

    if (piece.workMode === 'flat_rows' && !startsInRound) {
      seedFlatPiece(piece, pieceRows, stitches, pos, explodedView);
    } else {
      seedRoundPiece(piece, pieceRows, stitches, pos);
    }
  }
}

function seedFlatPiece(
  piece: PieceSummary,
  pieceRows: CompiledPattern['rows'],
  stitches: StitchNode[],
  pos: Float32Array,
  explodedView = false
): void {
  // Check if piece has short rows (some internal rows much narrower than parent row)
  let currentY = 0;

  for (let rIdx = 0; rIdx < pieceRows.length; rIdx++) {
    const row = pieceRows[rIdx];
    const rowIds: number[] = [];
    for (let id = row.firstStitchId; id <= row.lastStitchId; id++) {
      if (stitches[id].pieceId === piece.id) {
        rowIds.push(id);
      }
    }
    if (rowIds.length === 0) continue;

    if (row.isBorder) {
      // Seed border stitches slightly outward from centroid around their anchor stitch!
      let cx = 0;
      let cy = 0;
      let count = 0;
      for (const id of piece.stitchIds) {
        if (id >= row.firstStitchId) break;
        cx += pos[id * 3];
        cy += pos[id * 3 + 1];
        count++;
      }
      if (count > 0) {
        cx /= count;
        cy /= count;
      }

      const anchorFanCounter = new Map<number, number>();
      for (const id of rowIds) {
        const st = stitches[id];
        const anc = st.anchors[0];
        if (anc) {
          const ax = pos[anc.targetStitchId * 3];
          const ay = pos[anc.targetStitchId * 3 + 1];
          const az = pos[anc.targetStitchId * 3 + 2];
          let dx = ax - cx;
          let dy = ay - cy;
          const dLen = Math.hypot(dx, dy) || 1;
          dx /= dLen;
          dy /= dLen;
          // Tangential fan offset when placing 2 sc in a corner!
          const seenIdx = anchorFanCounter.get(anc.targetStitchId) ?? 0;
          anchorFanCounter.set(anc.targetStitchId, seenIdx + 1);
          const tx = -dy * (seenIdx - 0.35) * 0.45;
          const ty = dx * (seenIdx - 0.35) * 0.45;
          const h = STITCH_DIMENSIONS[st.kind].height * 0.85;
          pos[id * 3] = ax + dx * h + tx;
          pos[id * 3 + 1] = ay + dy * h + ty;
          pos[id * 3 + 2] = az;
        }
      }
      continue;
    }

    const foundationInRow = rowIds.filter(
      (id) =>
        stitches[id].kind === 'ch' &&
        stitches[id].anchors.length === 0 &&
        stitches[id].label.startsWith('foundation')
    );

    if (foundationInRow.length > 0) {
      // Lay out foundation chains along +X centered at 0 (at Y = 0)
      const unskippedFoundation = foundationInRow.filter((id) => !stitches[id].isTurningChain);
      const skippedFoundation = foundationInRow.filter((id) => stitches[id].isTurningChain);
      const baseChainCount = Math.max(1, unskippedFoundation.length);
      const halfSpan = ((baseChainCount - 1) * 1.0) / 2;

      for (let k = 0; k < unskippedFoundation.length; k++) {
        const id = unskippedFoundation[k];
        pos[id * 3] = -halfSpan + k * 1.0;
        pos[id * 3 + 1] = 0;
        pos[id * 3 + 2] = 0;
      }
      // Place any skipped "from hook" chains neatly climbing at the right end of the foundation chain
      const rightEdgeX = halfSpan + 0.35;
      for (let s = 0; s < skippedFoundation.length; s++) {
        const sid = skippedFoundation[s];
        pos[sid * 3] = rightEdgeX;
        pos[sid * 3 + 1] = (s + 1) * 0.32;
        pos[sid * 3 + 2] = 0;
      }
      currentY = 0.35;
    }

    const activeIds = rowIds.filter(
      (id) => !stitches[id].isTurningChain && !foundationInRow.includes(id)
    );
    const turningIds = rowIds.filter(
      (id) => stitches[id].isTurningChain && !foundationInRow.includes(id)
    );

    if (activeIds.length === 0) {
      continue;
    }

    // Compute average stitch height from anchored stitches so mid-row chain arches (e.g. ear cutouts) don't flatten row height
    const anchoredActiveIds = activeIds.filter((id) => stitches[id].anchors.length > 0);
    const heightSampleIds = anchoredActiveIds.length > 0 ? anchoredActiveIds : activeIds;
    const avgH =
      heightSampleIds.reduce((acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].height, 0) /
      heightSampleIds.length;

    // Determine whether activeIds traverses Left-to-Right or Right-to-Left from parent anchor X positions!
    const isWS = !stitches[activeIds[0]].isRightSide;
    let shouldReverseForLr = isWS;
    const firstWithAnchor = activeIds.find((id) => stitches[id].anchors.length > 0);
    const lastWithAnchor = [...activeIds].reverse().find((id) => stitches[id].anchors.length > 0);
    if (firstWithAnchor !== undefined && lastWithAnchor !== undefined && firstWithAnchor !== lastWithAnchor) {
      const xFirst = pos[stitches[firstWithAnchor].anchors[0].targetStitchId * 3];
      const xLast = pos[stitches[lastWithAnchor].anchors[0].targetStitchId * 3];
      if (Math.abs(xFirst - xLast) > 0.25) {
        shouldReverseForLr = xFirst > xLast;
      }
    }

    const orderedLr = shouldReverseForLr ? [...activeIds].reverse() : activeIds;
    const totalWidth = orderedLr.reduce(
      (acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].width,
      0
    );

    // Center row over the average X of its parent anchors!
    let anchorMeanX = 0;
    let anchorMeanY = currentY;
    let anchorMeanZ = 0;
    let ancCount = 0;
    let ancMinX = Infinity;
    let ancMaxX = -Infinity;
    for (const id of orderedLr) {
      for (const a of stitches[id].anchors) {
        const ax = pos[a.targetStitchId * 3];
        ancMinX = Math.min(ancMinX, ax);
        ancMaxX = Math.max(ancMaxX, ax);
        anchorMeanX += ax;
        anchorMeanY += pos[a.targetStitchId * 3 + 1];
        anchorMeanZ += pos[a.targetStitchId * 3 + 2];
        ancCount++;
      }
    }
    if (ancCount > 0) {
      anchorMeanX /= ancCount;
      anchorMeanY /= ancCount;
      anchorMeanZ /= ancCount;
    }

    // Check if this row mixes anchored stitches with unanchored mid-row chains (e.g. `ch 9, skip 9 st` cutouts):
    // align anchored stitches to their parent X columns and interpolate chain bridges across the skipped gap!
    const hasMixedChainGap =
      anchoredActiveIds.length > 0 &&
      orderedLr.some((id) => stitches[id].kind === 'ch' && stitches[id].anchors.length === 0);

    // Group stitches sharing a single parent anchor so scalloped shells, V-stitches, and chain-space fans
    // arch directly above their parent stitches instead of stretching linearly across the row.
    const childrenByParent = new Map<number, number[]>();
    for (const id of orderedLr) {
      const st = stitches[id];
      if (st.anchors.length === 1) {
        const pid = st.anchors[0].targetStitchId;
        const arr = childrenByParent.get(pid);
        if (arr) arr.push(id);
        else childrenByParent.set(pid, [id]);
      }
    }
    let maxSiblingsOnParent = 0;
    const shellGroupIndexByParent = new Map<number, number>();
    for (const [pid, sibs] of childrenByParent.entries()) {
      if (sibs.length > maxSiblingsOnParent) maxSiblingsOnParent = sibs.length;
      if (sibs.length >= 3) {
        shellGroupIndexByParent.set(pid, shellGroupIndexByParent.size);
      }
    }
    const hasChainSpaceAnchors = anchoredActiveIds.some((id) =>
      stitches[id].anchors.some((a) => a.site === 'chain_space')
    );
    const useAnchorFanSeeding = hasChainSpaceAnchors || maxSiblingsOnParent >= 3;

    let cursorX = anchorMeanX - (totalWidth - STITCH_DIMENSIONS[stitches[orderedLr[0]].kind].width) / 2;
    for (let k = 0; k < orderedLr.length; k++) {
      const id = orderedLr[k];
      const st = stitches[id];
      const dim = STITCH_DIMENSIONS[st.kind];

      // Determine parent Y so mixed-height rows (like Row 12 shield crest!) arch accurately above parents!
      let parentY = anchorMeanY;
      let parentZ = anchorMeanZ;
      if (st.anchors.length > 0) {
        parentY =
          st.anchors.reduce((s, a) => s + pos[a.targetStitchId * 3 + 1], 0) / st.anchors.length;
        parentZ =
          st.anchors.reduce((s, a) => s + pos[a.targetStitchId * 3 + 2], 0) / st.anchors.length;
      }

      // Non-drifting alternating relief for BLO / FLO / Post stitches across repeated flat rows
      const sideSign = st.isRightSide ? 1 : -1;
      const primarySite = st.anchors[0]?.site;
      let zPos = parentZ * 0.5 + (isWS ? -0.04 : 0.04);
      if (primarySite === 'blo') zPos = -0.22 * sideSign;
      else if (primarySite === 'flo') zPos = 0.22 * sideSign;
      else if (primarySite === 'front_post') zPos = 0.45 * sideSign;
      else if (primarySite === 'back_post') zPos = -0.45 * sideSign;
      if (dim.bulge > 0) zPos += sideSign * dim.bulge;

      let stitchY =
        st.kind === 'ch' && st.anchors.length === 0 && anchoredActiveIds.length > 0
          ? anchorMeanY + avgH
          : parentY + dim.height;

      let stitchX = cursorX;
      if (useAnchorFanSeeding && st.anchors.length > 0) {
        const px =
          st.anchors.reduce((s, a) => s + pos[a.targetStitchId * 3], 0) / st.anchors.length;
        if (st.anchors.length === 1) {
          const pid = st.anchors[0].targetStitchId;
          const sibs = childrenByParent.get(pid) ?? [id];
          if (sibs.length === 1) {
            stitchX = px;
            stitchY = parentY + dim.height;
          } else {
            const sibIdx = sibs.indexOf(id);
            const u = (sibIdx / (sibs.length - 1)) * 2 - 1;
            const maxAngle = Math.min(Math.PI * 0.36, 0.28 * (sibs.length - 1));
            const angle = u * maxAngle;
            stitchX = px + Math.sin(angle) * dim.height;
            stitchY = parentY + Math.cos(angle) * dim.height;
            if (sibs.length >= 3) {
              const gIdx = shellGroupIndexByParent.get(pid) ?? 0;
              zPos = parentZ + (gIdx % 2 === 0 ? 1 : -1) * Math.cos(angle) * 0.48;
            }
          }
        } else {
          stitchX = px;
          stitchY = parentY + dim.height;
        }
      } else if (hasMixedChainGap) {
        if (st.anchors.length > 0) {
          const px =
            st.anchors.reduce((s, a) => s + pos[a.targetStitchId * 3], 0) / st.anchors.length;
          if (st.anchors.length === 1) {
            const pid = st.anchors[0].targetStitchId;
            const sibs = childrenByParent.get(pid) ?? [id];
            if (sibs.length >= 2) {
              const sibIdx = sibs.indexOf(id);
              const u = (sibIdx / (sibs.length - 1)) * 2 - 1;
              stitchX = px + u * 0.42;
            } else {
              stitchX = px;
            }
          } else {
            stitchX = px;
          }
        } else {
          let prevIdx = k - 1;
          while (prevIdx >= 0 && stitches[orderedLr[prevIdx]].anchors.length === 0) prevIdx--;
          let nextIdx = k + 1;
          while (nextIdx < orderedLr.length && stitches[orderedLr[nextIdx]].anchors.length === 0) {
            nextIdx++;
          }
          const runLen = nextIdx - prevIdx - 1;
          const posInRun = k - prevIdx;
          const leftX =
            prevIdx >= 0
              ? pos[stitches[orderedLr[prevIdx]].anchors[0].targetStitchId * 3]
              : Number.isFinite(ancMinX)
                ? ancMinX - (runLen + 1) * dim.width
                : cursorX;
          const rightX =
            nextIdx < orderedLr.length
              ? pos[stitches[orderedLr[nextIdx]].anchors[0].targetStitchId * 3]
              : Number.isFinite(ancMaxX)
                ? ancMaxX + (runLen + 1) * dim.width
                : cursorX + (runLen + 1) * dim.width;
          stitchX = leftX + ((rightX - leftX) * posInRun) / (runLen + 1);
        }
      }

      pos[id * 3] = stitchX;
      pos[id * 3 + 1] = stitchY;
      pos[id * 3 + 2] = zPos;
      cursorX += dim.width;
    }

    // Place turning chains climbing vertically along the start edge between parent and first stitch of row
    for (let t = 0; t < turningIds.length; t++) {
      const tid = turningIds[t];
      const firstWorkedId = activeIds[0];
      if (firstWorkedId !== undefined) {
        const topX = pos[firstWorkedId * 3];
        const topY = pos[firstWorkedId * 3 + 1];
        const topZ = pos[firstWorkedId * 3 + 2];
        const parentAnc = stitches[firstWorkedId].anchors[0]?.targetStitchId;
        const botY = parentAnc !== undefined ? pos[parentAnc * 3 + 1] : topY - avgH;
        const edgeSign = shouldReverseForLr ? 1 : -1;
        const frac = (t + 1) / (turningIds.length + 1);
        pos[tid * 3] = topX + edgeSign * 0.42;
        pos[tid * 3 + 1] = botY + (topY - botY) * frac;
        pos[tid * 3 + 2] = topZ;
      }
    }

    currentY = anchorMeanY + avgH;
  }

  // Wrap flat panel into a 3D cylindrical tube around the Y axis when an edge-join seam is present (e.g. ribbed beanie hat)
  if (piece.tubeSeam && !explodedView && piece.stitchIds.length >= 6) {
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const id of piece.stitchIds) {
      if (stitches[id].isTurningChain) continue;
      minU = Math.min(minU, pos[id * 3]);
      maxU = Math.max(maxU, pos[id * 3]);
      minV = Math.min(minV, pos[id * 3 + 1]);
      maxV = Math.max(maxV, pos[id * 3 + 1]);
    }
    if (Number.isFinite(minU) && Number.isFinite(minV)) {
      const spanU = Math.max(1, maxU - minU);
      const avgRowStep = (maxV - minV) / Math.max(1, pieceRows.length - 1);
      const circ = Math.max(2, maxV - minV + avgRowStep);
      const baseR = Math.max(1.2, circ / (2 * Math.PI));
      const crownAtMinU = piece.tubeSeam.crownAtStartX ?? true;

      for (const id of piece.stitchIds) {
        const u = pos[id * 3];
        const v = pos[id * 3 + 1];
        const w = pos[id * 3 + 2];
        const rawT = crownAtMinU ? (maxU - u) / spanU : (u - minU) / spanU;
        const t = Math.max(0, Math.min(1.03, rawT));
        const theta = ((v - minV) / circ) * Math.PI * 2;
        let hatY = t * spanU;
        let r = baseR + w;

        if (piece.tubeSeam.cinchTop && t > 0.78) {
          const ct = Math.min(1.15, (t - 0.78) / 0.22);
          r = baseR * (1 - 0.55 * ct * ct) + w;
          hatY = t * spanU - 0.65 * ct * ct;
        }

        pos[id * 3] = Math.cos(theta) * r;
        pos[id * 3 + 1] = hatY;
        pos[id * 3 + 2] = Math.sin(theta) * r;
      }
    }
  }
}

function isFlatBotanicalOrLaceMotif(
  piece: PieceSummary,
  stitches: StitchNode[],
  pieceRows: CompiledPattern['rows']
): boolean {
  if (piece.stuffed || piece.workMode === 'flat_rows') return false;
  if (piece.stitchIds.some((id) => stitches[id].anchors[0]?.site === 'blo')) return false;
  if (piece.stitchIds.some((id) => stitches[id].anchors.length > 1)) return false;
  const pieceRowCount = pieceRows.length;
  if (piece.workMode === 'joined_rounds') {
    if (pieceRowCount <= 2) return true;
    const hasTallOrSpace = piece.stitchIds.some((id) => {
      const st = stitches[id];
      return st.kind === 'dc' || st.kind === 'tr' || st.chainSpaceId !== undefined;
    });
    if (hasTallOrSpace) return true;
    const workedRows = pieceRows.filter((r) => r.emittedStitchCount > 0);
    if (
      workedRows.length >= 2 &&
      workedRows[workedRows.length - 1].emittedStitchCount > workedRows[0].emittedStitchCount
    ) {
      return true;
    }
    return false;
  }
  if (pieceRowCount <= 4) {
    const hasTall = piece.stitchIds.some(
      (id) => stitches[id].kind === 'dc' || stitches[id].kind === 'tr'
    );
    const hasSlSt = piece.stitchIds.some(
      (id) => stitches[id].kind === 'sl_st' && !stitches[id].isTurningChain
    );
    const hasShort = piece.stitchIds.some(
      (id) => stitches[id].kind === 'sc' || stitches[id].kind === 'hdc'
    );
    if (hasTall && (hasSlSt || (pieceRowCount === 1 && hasShort))) return true;
  }
  return false;
}

function seedRoundPiece(
  piece: PieceSummary,
  pieceRows: CompiledPattern['rows'],
  stitches: StitchNode[],
  pos: Float32Array
): void {
  if ((piece.multiProngCount ?? 0) >= 2) {
    seedMultiProngPiece(piece, pieceRows, stitches, pos);
    return;
  }

  // Check if this round piece started on a linear foundation chain (3D Oval!)
  const firstRow = pieceRows[0];
  const foundationChains: number[] = [];
  for (let id = firstRow.firstStitchId; id <= firstRow.lastStitchId; id++) {
    if (stitches[id].kind === 'ch' && stitches[id].anchors.length === 0) {
      foundationChains.push(id);
    }
  }
  const hasUndersidePivot = piece.stitchIds.some((id) =>
    stitches[id].anchors.some((a) => a.site === 'chain_underside')
  );
  const isOvalFoundation = foundationChains.length >= 3 && hasUndersidePivot;

  let prevRadius = 0.25;
  let currentY = 0;
  // Place magic ring at origin if present
  for (const id of piece.stitchIds) {
    if (stitches[id].kind === 'magic_ring') {
      pos[id * 3] = 0;
      pos[id * 3 + 1] = 0;
      pos[id * 3 + 2] = 0;
    }
  }

  // If Oval foundation, place usable foundation chains along X spine in XZ plane
  const usableOvalChains = foundationChains.filter((id) => !stitches[id].isTurningChain);
  const skippedOvalChains = foundationChains.filter((id) => stitches[id].isTurningChain);
  const ovalSpineHalfLen = isOvalFoundation
    ? (Math.max(1, usableOvalChains.length - 1) * 0.92) / 2
    : 0;

  const isCh2MagicRing =
    foundationChains.length > 0 &&
    foundationChains.filter((id) => !stitches[id].isTurningChain).length === 1 &&
    piece.stitchIds.some((id) =>
      stitches[id].anchors.some(
        (a) => a.site === 'ring_center' && foundationChains.includes(a.targetStitchId)
      )
    );

  if (isOvalFoundation) {
    for (let k = 0; k < usableOvalChains.length; k++) {
      const cid = usableOvalChains[k];
      pos[cid * 3] = -ovalSpineHalfLen + k * 0.92;
      pos[cid * 3 + 1] = 0;
      pos[cid * 3 + 2] = 0;
    }
    for (const sid of skippedOvalChains) {
      pos[sid * 3] = ovalSpineHalfLen + 0.35;
      pos[sid * 3 + 1] = 0.05;
      pos[sid * 3 + 2] = 0.25;
    }
  } else if (isCh2MagicRing) {
    for (const cid of foundationChains) {
      const isTurn = stitches[cid].isTurningChain;
      pos[cid * 3] = isTurn ? 0.15 : 0;
      pos[cid * 3 + 1] = isTurn ? 0.05 : 0;
      pos[cid * 3 + 2] = 0;
    }
    prevRadius = 0.25;
  } else if (foundationChains.length > 0) {
    // Circular or auto-inferred foundation chain ring (e.g. "chain 30", "1. 28 sc (28)", or "11. Make 12 sc in each leg for a total of 24 sc (24)"):
    // seed the foundation chains around their own full 360-degree circle at Y = 0 so they never mix into Row 1's worked `sc` circle!
    const fCirc = foundationChains.reduce(
      (acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].width,
      0
    );
    const fRad = Math.max(0.55, fCirc / (2 * Math.PI));
    const fn = foundationChains.length;
    for (let k = 0; k < fn; k++) {
      const cid = foundationChains[k];
      const theta = (k / fn) * Math.PI * 2;
      pos[cid * 3] = Math.cos(theta) * fRad;
      pos[cid * 3 + 1] = 0;
      pos[cid * 3 + 2] = Math.sin(theta) * fRad;
    }
    prevRadius = fRad;
  }

  const isFlatJoinedMotif = isFlatBotanicalOrLaceMotif(piece, stitches, pieceRows);

  // Detect non-oval, non-flat-motif round pieces with mid-round chain spurs (e.g. stingray wings)
  // or repeated bilateral clustered increases so we preserve their 3D silhouette instead of forcing a uniform circle.
  let usesShapedContourSeeding = false;
  if (!isOvalFoundation && !isFlatJoinedMotif) {
    let hasMidRoundSpur = false;
    let clusteredIncRounds = 0;
    let asymmetricDecRounds = 0;

    for (let rIdx = 0; rIdx < pieceRows.length; rIdx++) {
      const rw = pieceRows[rIdx];
      const rowIds: number[] = [];
      const rowIdSet = new Set<number>();
      for (let id = rw.firstStitchId; id <= rw.lastStitchId; id++) {
        const st = stitches[id];
        if (st.pieceId === piece.id && !st.isTurningChain && st.kind !== 'magic_ring') {
          rowIds.push(id);
          rowIdSet.add(id);
        }
      }

      if (rIdx > 0) {
        for (const id of rowIds) {
          const ancId = stitches[id].anchors[0]?.targetStitchId;
          if (ancId !== undefined && rowIdSet.has(ancId) && stitches[ancId].kind === 'ch') {
            hasMidRoundSpur = true;
            break;
          }
        }
      }

      if (rIdx >= 2 && rowIds.length >= 8) {
        const parentChildCounts = new Map<number, number>();
        for (const id of rowIds) {
          if (stitches[id].anchors.length === 1) {
            const pid = stitches[id].anchors[0].targetStitchId;
            parentChildCounts.set(pid, (parentChildCounts.get(pid) ?? 0) + 1);
          }
        }
        let hasPlainParent = false;
        let maxIncParentRun = 0;
        let curIncParentRun = 0;
        let lastSeenParent = -1;
        for (const id of rowIds) {
          if (stitches[id].anchors.length !== 1) {
            curIncParentRun = 0;
            lastSeenParent = -1;
            continue;
          }
          const pid = stitches[id].anchors[0].targetStitchId;
          if (pid === lastSeenParent) continue;
          lastSeenParent = pid;
          if ((parentChildCounts.get(pid) ?? 1) >= 2) {
            curIncParentRun++;
            maxIncParentRun = Math.max(maxIncParentRun, curIncParentRun);
          } else {
            hasPlainParent = true;
            curIncParentRun = 0;
          }
        }
        if (hasPlainParent && maxIncParentRun >= 2) {
          clusteredIncRounds++;
        }
      }

      if (rIdx >= 3 && rowIds.length >= 12) {
        let decCount = 0;
        let maxPlainRun = 0;
        let curPlainRun = 0;
        let firstPlainRun = 0;
        let inLeadingPlain = true;
        for (const id of rowIds) {
          if (stitches[id].anchors.length > 1) {
            decCount++;
            inLeadingPlain = false;
            curPlainRun = 0;
          } else {
            curPlainRun++;
            if (inLeadingPlain) firstPlainRun = curPlainRun;
            maxPlainRun = Math.max(maxPlainRun, curPlainRun);
          }
        }
        const wrappedPlainRun = curPlainRun < rowIds.length ? firstPlainRun + curPlainRun : rowIds.length;
        const longestPlainRun = Math.max(maxPlainRun, wrappedPlainRun);
        if (decCount >= 4 && longestPlainRun >= rowIds.length * 0.45) {
          asymmetricDecRounds++;
        }
      }
    }

    usesShapedContourSeeding =
      hasMidRoundSpur || clusteredIncRounds >= 2 || asymmetricDecRounds >= 2;
  }

  let prevRingIds: number[] = [];
  let hasSeenSpur = false;

  for (let rIdx = 0; rIdx < pieceRows.length; rIdx++) {
    const row = pieceRows[rIdx];
    const ringIds: number[] = [];
    const turningIds: number[] = [];

    for (let id = row.firstStitchId; id <= row.lastStitchId; id++) {
      const st = stitches[id];
      if (st.pieceId !== piece.id || st.kind === 'magic_ring') continue;
      if (foundationChains.includes(id)) continue;
      if (st.isTurningChain) {
        turningIds.push(id);
      } else {
        ringIds.push(id);
      }
    }

    if (ringIds.length === 0) {
      if (turningIds.length > 0 && foundationChains.length > 0) {
        placeRoundTurningStitches(turningIds, foundationChains, stitches, pos);
      }
      continue;
    }

    // Close the round perimeter in XPBD! When a round finishes, stitch `ringIds[n-1]` sits immediately next to
    // stitch `ringIds[0]` of the same round (or the first stitch of the next spiral round), so without a ring-closure
    // or tangential neighbor constraint, asymmetric toe decreases (like 4 sc, 6 dec, 4 sc) can pull one half of the
    // cylinder wide open!

    const circumference = ringIds.reduce(
      (acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].width,
      0
    );
    const avgHeight =
      ringIds.reduce((acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].height, 0) /
      ringIds.length;

    // Check if round is predominantly BLO (e.g. structured basket wall turn!)
    const bloFraction =
      ringIds.filter((id) => stitches[id].anchors[0]?.site === 'blo').length / ringIds.length;
    const hasDecreasesInRow = ringIds.some((id) => stitches[id].anchors.length > 1);
    const isMultiPartJoinRound =
      rIdx > 0 &&
      ringIds.some((id) => stitches[id].anchors.length === 0 && stitches[id].kind !== 'ch');

    // Stadium/oval perimeter: P = 4 * spineHalfLen + 2 * pi * R (shrinks spine toward 0 once decreases narrow an oval boot into a cylindrical ankle!)
    const ovalPeakCount = isOvalFoundation
      ? Math.max(...pieceRows.slice(0, rIdx + 1).map((rw) => rw.emittedStitchCount))
      : ringIds.length;
    const narrowFactor =
      isOvalFoundation && ovalPeakCount > 0
        ? Math.max(0, Math.min(1, (ringIds.length - 10) / Math.max(1, ovalPeakCount - 10)))
        : 1;
    const effectiveSpineHalf = ovalSpineHalfLen * narrowFactor;
    const rawTargetRadius = Math.max(
      0.85,
      (circumference - 4 * effectiveSpineHalf) / (2 * Math.PI)
    );

    let targetRadius = rawTargetRadius;
    let deltaY = 0;
    let hyperbolicAmplitude = 0;

    const isFirstRoundAfterFoundationChain =
      rIdx <= 1 &&
      foundationChains.length > 0 &&
      ringIds.some((id) => foundationChains.includes(stitches[id].anchors[0]?.targetStitchId ?? -1));

    if (rIdx === 0 || (rIdx === 1 && pieceRows[0].emittedStitchCount === 0) || isFirstRoundAfterFoundationChain) {
      // First real round around Magic Ring, ch-2 center, Oval spine, or circular foundation chain
      targetRadius = Math.max(0.55, rawTargetRadius);
      deltaY =
        isFirstRoundAfterFoundationChain && !isOvalFoundation && !isCh2MagicRing
          ? avgHeight * 0.92
          : isFlatJoinedMotif
            ? 0
            : 0.08;
    } else if (isMultiPartJoinRound) {
      // Multi-part join round (e.g. joining toes or tail feathers into a single wider round)
      targetRadius = rawTargetRadius;
      deltaY = avgHeight * 0.96;
    } else if (isFlatJoinedMotif) {
      // Flat lace medallion / granny square motif: radiates outward in the XZ plane!
      targetRadius = prevRadius + avgHeight * 0.92;
      deltaY = 0;
    } else if (bloFraction > 0.6) {
      // Crisp 90-degree BLO wall turn!
      targetRadius = prevRadius * 0.98;
      deltaY = avgHeight * 0.96;
    } else {
      const radialDiff = rawTargetRadius - prevRadius;
      if (radialDiff > avgHeight * 1.08) {
        // Hyperbolic over-increase! Radius can't grow faster than stitch post height; excess circumference buckles into 3D saddle waves!
        targetRadius = prevRadius + avgHeight * 0.86;
        deltaY = avgHeight * 0.22;
        const excessRatio = circumference / Math.max(1, 2 * Math.PI * targetRadius) - 1;
        hyperbolicAmplitude = Math.min(2.6, Math.sqrt(Math.max(0, excessRatio)) * 1.65 * avgHeight);
      } else if (radialDiff >= avgHeight * 0.92) {
        // Flat outward disc growth: lies nearly in plane
        targetRadius = prevRadius + avgHeight * 0.95;
        deltaY = avgHeight * 0.06;
      } else if (radialDiff <= -avgHeight * 0.85) {
        // Steep inward decrease round (e.g. 30 sts -> 20 sts): still climbs upward (+Y) by at least 0.52 * avgHeight while tapering inward!
        targetRadius = Math.max(rawTargetRadius, prevRadius - avgHeight * 0.85);
        deltaY = avgHeight * 0.58;
      } else {
        // Spherical / Conical / Cylindrical 3D shaping!
        targetRadius = rawTargetRadius;
        deltaY = Math.sqrt(Math.max(0.25 * avgHeight * avgHeight, avgHeight * avgHeight - radialDiff * radialDiff));
      }
    }

    const prevCurrentY = currentY;
    currentY += deltaY;

    // Check if Granny Square (4 distinct ch-2 corner chain spaces!)
    const rowChainSpaces = patternChainSpacesInRow(ringIds, stitches);
    const isSquareMotif = rowChainSpaces.length === 4 && !piece.stuffed;

    const n = ringIds.length;
    // Coherent base lobe count (5 primary saddle lobes + phase-locked 10-lobe period-doubling harmonic on outer rounds)
    // so parent and child rounds stay 100% in phase all 360 degrees around without beat-frequency cancellation!
    const baseLobes = 5;

    // Special exact stadium-oval seeding when working around an Oval Foundation chain!
    if (isOvalFoundation) {
      const leftEndChainId = usableOvalChains[0];
      const rightEndChainId = usableOvalChains[usableOvalChains.length - 1];
      const isFirstOvalRound =
        ringIds.some((id) => foundationChains.includes(stitches[id].anchors[0]?.targetStitchId ?? -1));

      if (isFirstOvalRound) {
        const leftTipIds = ringIds.filter(
          (id) => stitches[id].anchors[0]?.targetStitchId === leftEndChainId
        );
        // Split right-tip stitches into opening stitches (start of top +Z pass) vs closing stitches (end of bottom -Z pass)
        // so the right tip rounds smoothly counterclockwise without a figure-8 crossing!
        const openingRightTipIds = ringIds.filter(
          (id, idx) =>
            idx < n / 2 && stitches[id].anchors[0]?.targetStitchId === rightEndChainId
        );
        const closingRightTipIds = ringIds.filter(
          (id, idx) =>
            idx >= n / 2 && stitches[id].anchors[0]?.targetStitchId === rightEndChainId
        );
        const isRoundedRightEnd = openingRightTipIds.length + closingRightTipIds.length >= 3;

        for (let k = 0; k < n; k++) {
          const id = ringIds[k];
          const st = stitches[id];
          const anc = st.anchors[0];
          const ancId = anc?.targetStitchId ?? leftEndChainId;
          const cx = pos[ancId * 3];

          let x = cx;
          let z = 0;
          if (ancId === leftEndChainId) {
            const idxInTip = Math.max(0, leftTipIds.indexOf(id));
            const countInTip = Math.max(1, leftTipIds.length);
            // Fan around left semicircle: +pi/2 -> 3*pi/2
            const angle =
              countInTip === 1
                ? Math.PI
                : Math.PI * 0.55 + (idxInTip / (countInTip - 1)) * (Math.PI * 0.9);
            x = cx + Math.cos(angle) * targetRadius;
            z = Math.sin(angle) * targetRadius;
          } else if (ancId === rightEndChainId && isRoundedRightEnd) {
            const openIdx = openingRightTipIds.indexOf(id);
            if (openIdx >= 0) {
              // Opening stitches fan counterclockwise across the top-right quadrant (+0.08*pi -> +0.44*pi) into the +Z top edge!
              const cnt = Math.max(1, openingRightTipIds.length);
              const angle =
                cnt === 1
                  ? Math.PI * 0.25
                  : Math.PI * 0.08 + (openIdx / (cnt - 1)) * (Math.PI * 0.36);
              x = cx + Math.cos(angle) * targetRadius;
              z = Math.sin(angle) * targetRadius;
            } else {
              // Closing stitches fan counterclockwise across the bottom-right quadrant (-0.44*pi -> -0.08*pi) from the -Z bottom edge!
              const closeIdx = Math.max(0, closingRightTipIds.indexOf(id));
              const cnt = Math.max(1, closingRightTipIds.length);
              const angle =
                cnt === 1
                  ? -Math.PI * 0.25
                  : -Math.PI * 0.44 + (closeIdx / (cnt - 1)) * (Math.PI * 0.36);
              x = cx + Math.cos(angle) * targetRadius;
              z = Math.sin(angle) * targetRadius;
            }
          } else {
            // Straight spine chain (or open U-turn base on a 1-row blade/strap): +Z on initial top pass, -Z on opposite underside pass!
            const signZ = anc?.site === 'chain_underside' ? -1 : 1;
            x = cx;
            z = signZ * targetRadius;
          }

          pos[id * 3] = x;
          pos[id * 3 + 1] = currentY;
          pos[id * 3 + 2] = z;
        }
      } else {
        // Subsequent oval rounds (Rnd 2+): grow directly above/outward (or taper inward on boot/instep decreases!)
        const radialStep =
          bloFraction > 0.6 || Math.abs(targetRadius - prevRadius) < 0.12
            ? 0
            : targetRadius - prevRadius;

        // Count how many children share each single-anchor parent stitch (for clean tangential fan on `inc`)
        const childrenByParent = new Map<number, number[]>();
        for (const id of ringIds) {
          if (stitches[id].anchors.length === 1) {
            const pid = stitches[id].anchors[0].targetStitchId;
            const list = childrenByParent.get(pid) ?? [];
            list.push(id);
            childrenByParent.set(pid, list);
          }
        }

        const rawX = new Float32Array(n);
        const rawZ = new Float32Array(n);
        let meanX = 0;
        let meanZ = 0;

        for (let k = 0; k < n; k++) {
          const id = ringIds[k];
          const st = stitches[id];
          // Average ALL parent anchors so `dec` (2tog/3tog) pulls halfway between its 2 consumed parents!
          let px = 0;
          let pz = 0;
          if (st.anchors.length > 0) {
            for (const a of st.anchors) {
              px += pos[a.targetStitchId * 3];
              pz += pos[a.targetStitchId * 3 + 2];
            }
            px /= st.anchors.length;
            pz /= st.anchors.length;
          }

          // Outward stadium normal from nearest spine point `clampedSpineX`
          const clampedSpineX = Math.max(-ovalSpineHalfLen, Math.min(ovalSpineHalfLen, px));
          let nx = px - clampedSpineX;
          let nz = pz;
          const nLen = Math.hypot(nx, nz) || 1;
          nx /= nLen;
          nz /= nLen;

          // Tangential fan when 2+ children share the same parent (`inc`)
          const pid = st.anchors[0]?.targetStitchId ?? id;
          const siblings = st.anchors.length === 1 ? (childrenByParent.get(pid) ?? [id]) : [id];
          const sibIdx = siblings.indexOf(id);
          const fanOffset =
            siblings.length > 1 ? (sibIdx - (siblings.length - 1) / 2) * 0.48 : 0;
          const tx = -nz;
          const tz = nx;

          rawX[k] = px + nx * radialStep + tx * fanOffset;
          rawZ[k] = pz + nz * radialStep + tz * fanOffset;
          meanX += rawX[k];
          meanZ += rawZ[k];
        }

        meanX /= n;
        meanZ /= n;

        // Smooth tangential spacing around the closed ring so asymmetric boot/toe decreases (e.g. 4 sc, 6 dec, 4 sc)
        // contract into an even, uniform ankle tube instead of leaving stretched horizontal gaps on one side!
        const ringRadius = circumference / (2 * Math.PI);
        const prevRow = pieceRows[rIdx - 1];
        const prevWasNarrowed = prevRow ? n <= prevRow.emittedStitchCount : false;
        const circularBlend = hasDecreasesInRow ? 0.55 : prevWasNarrowed && n <= 16 ? 0.45 : 0.15;

        // Compute starting phase angle of stitch 0 around `(meanX, meanZ)` and winding sign
        const startTheta = Math.atan2(rawZ[0] - meanZ, rawX[0] - meanX);
        let windingCross = 0;
        for (let k = 0; k < n; k++) {
          const next = (k + 1) % n;
          windingCross +=
            (rawX[k] - meanX) * (rawZ[next] - meanZ) -
            (rawZ[k] - meanZ) * (rawX[next] - meanX);
        }
        const windingSign = windingCross >= 0 ? 1 : -1;

        for (let k = 0; k < n; k++) {
          const id = ringIds[k];
          const frac = k / n;
          const spiralLift =
            piece.workMode === 'spiral_rounds' ? (frac - 0.5) * deltaY * 0.45 : 0;

          const prevK = (k - 1 + n) % n;
          const nextK = (k + 1) % n;
          const lapX = 0.5 * rawX[k] + 0.25 * (rawX[prevK] + rawX[nextK]);
          const lapZ = 0.5 * rawZ[k] + 0.25 * (rawZ[prevK] + rawZ[nextK]);

          const idealTheta = startTheta + windingSign * frac * Math.PI * 2;
          const circX = meanX + Math.cos(idealTheta) * ringRadius;
          const circZ = meanZ + Math.sin(idealTheta) * ringRadius;

          pos[id * 3] = lapX * (1 - circularBlend) + circX * circularBlend;
          pos[id * 3 + 1] = currentY + spiralLift;
          pos[id * 3 + 2] = lapZ * (1 - circularBlend) + circZ * circularBlend;
        }
      }

      if (isOvalFoundation) {
        // already handled above; keeps flow clear
      }
      prevRingIds = ringIds;
      prevRadius = targetRadius;
      continue;
    }

    if (row.workMode === 'flat_rows' && rIdx > 0) {
      // Partial flat flap row attached to a round cap (e.g., Hair Rows 13-15 neck flap):
      // seed each stitch directly above its parent anchor on the cylinder rim!
      currentY += avgHeight * 0.96;
      for (let k = 0; k < n; k++) {
        const id = ringIds[k];
        const st = stitches[id];
        const ancId = st.anchors[0]?.targetStitchId;
        if (ancId !== undefined && ancId < id) {
          pos[id * 3] = pos[ancId * 3];
          pos[id * 3 + 1] = pos[ancId * 3 + 1] + STITCH_DIMENSIONS[st.kind].height * 0.96;
          pos[id * 3 + 2] = pos[ancId * 3 + 2];
        } else {
          const theta = (k / Math.max(1, n)) * Math.PI;
          pos[id * 3] = Math.cos(theta) * prevRadius;
          pos[id * 3 + 1] = currentY;
          pos[id * 3 + 2] = Math.sin(theta) * prevRadius;
        }
      }
      for (let t = 0; t < turningIds.length; t++) {
        const tid = turningIds[t];
        const baseId = stitches[tid].prevStitchId ?? ringIds[0];
        pos[tid * 3] = pos[baseId * 3];
        pos[tid * 3 + 1] = pos[baseId * 3 + 1] + 0.35;
        pos[tid * 3 + 2] = pos[baseId * 3 + 2];
      }
      prevRingIds = ringIds;
      continue;
    }

    const isPartialFinishingRound =
      rIdx === pieceRows.length - 1 &&
      rIdx > 0 &&
      prevRingIds.length >= 6 &&
      n > 0 &&
      n <= Math.floor(prevRingIds.length * 0.45) &&
      ringIds.every((id) => stitches[id].anchors.length === 1);
    if (isPartialFinishingRound) {
      for (let k = 0; k < n; k++) {
        const id = ringIds[k];
        const st = stitches[id];
        const ancId = st.anchors[0].targetStitchId;
        pos[id * 3] = pos[ancId * 3];
        pos[id * 3 + 1] = pos[ancId * 3 + 1] + STITCH_DIMENSIONS[st.kind].height * 0.96;
        pos[id * 3 + 2] = pos[ancId * 3 + 2];
      }
      placeRoundTurningStitches(turningIds, ringIds, stitches, pos);
      prevRingIds = ringIds;
      continue;
    }

    // Shaped-contour & mid-round chain-spur seeding (e.g. winged stingray body/wings/tail)
    const ringSet = new Set(ringIds);
    const spurChainSet = new Set<number>();
    const spurReturnSet = new Set<number>();
    for (const id of ringIds) {
      const ancId = stitches[id].anchors[0]?.targetStitchId;
      if (ancId !== undefined && ringSet.has(ancId) && stitches[ancId].kind === 'ch') {
        spurChainSet.add(ancId);
        spurReturnSet.add(id);
      }
    }

    if (spurChainSet.size > 0 && prevRingIds.length > 0) {
      let prevCx = 0;
      let prevCz = 0;
      let prevY = 0;
      for (const pid of prevRingIds) {
        prevCx += pos[pid * 3];
        prevY += pos[pid * 3 + 1];
        prevCz += pos[pid * 3 + 2];
      }
      prevCx /= prevRingIds.length;
      prevY /= prevRingIds.length;
      prevCz /= prevRingIds.length;

      const bodyY = isFlatJoinedMotif ? prevY : prevY + avgHeight * 0.94;
      currentY = bodyY;

      const bodyIds = ringIds.filter((id) => !spurChainSet.has(id) && !spurReturnSet.has(id));
      const bodyChildrenByParent = new Map<number, number[]>();
      for (const id of bodyIds) {
        if (stitches[id].anchors.length === 1) {
          const pid = stitches[id].anchors[0].targetStitchId;
          const list = bodyChildrenByParent.get(pid) ?? [];
          list.push(id);
          bodyChildrenByParent.set(pid, list);
        }
      }

      const prevIndexById = new Map<number, number>();
      for (let idx = 0; idx < prevRingIds.length; idx++) {
        prevIndexById.set(prevRingIds[idx], idx);
      }

      let sxx = 0;
      let sxz = 0;
      let szz = 0;
      for (const pid of prevRingIds) {
        const dx = pos[pid * 3] - prevCx;
        const dz = pos[pid * 3 + 2] - prevCz;
        sxx += dx * dx;
        sxz += dx * dz;
        szz += dz * dz;
      }
      const trace = sxx + szz;
      const diff = sxx - szz;
      const disc = Math.hypot(diff, 2 * sxz);
      const majorEval = 0.5 * (trace + disc);
      const minorEval = 0.5 * (trace - disc);
      let majX = 1;
      let majZ = 0;
      if (disc > 1e-6) {
        if (sxx >= szz) {
          majX = majorEval - szz;
          majZ = sxz;
        } else {
          majX = sxz;
          majZ = majorEval - sxx;
        }
        const mLen = Math.hypot(majX, majZ) || 1;
        majX /= mLen;
        majZ /= mLen;
      }
      const hasClearElongation = majorEval / Math.max(1e-4, minorEval) > 1.25;

      for (const id of bodyIds) {
        const st = stitches[id];
        let ax = prevCx;
        let az = prevCz;
        if (st.anchors.length > 0) {
          ax = 0;
          az = 0;
          for (const a of st.anchors) {
            ax += pos[a.targetStitchId * 3];
            az += pos[a.targetStitchId * 3 + 2];
          }
          ax /= st.anchors.length;
          az /= st.anchors.length;
        }
        let fanOffset = 0;
        let tx = 0;
        let tz = 0;
        const pid = st.anchors[0]?.targetStitchId;
        if (pid !== undefined && st.anchors.length === 1) {
          const pIdx = prevIndexById.get(pid);
          if (pIdx !== undefined && prevRingIds.length >= 3) {
            const pPrev = prevRingIds[(pIdx - 1 + prevRingIds.length) % prevRingIds.length];
            const pNext = prevRingIds[(pIdx + 1) % prevRingIds.length];
            const dx = pos[pNext * 3] - pos[pPrev * 3];
            const dz = pos[pNext * 3 + 2] - pos[pPrev * 3 + 2];
            const dLen = Math.hypot(dx, dz) || 1;
            tx = dx / dLen;
            tz = dz / dLen;
          }
          if (piece.workMode === 'spiral_rounds') {
            ax -= tx * 0.24;
            az -= tz * 0.24;
          }
          const siblings = bodyChildrenByParent.get(pid) ?? [id];
          if (siblings.length > 1) {
            fanOffset = (siblings.indexOf(id) - (siblings.length - 1) / 2) * 0.45;
          }
        }
        let radialPushX = 0;
        let radialPushZ = 0;
        if (isFlatJoinedMotif) {
          const bx = ax - prevCx;
          const bz = az - prevCz;
          const bLen = Math.hypot(bx, bz) || 1;
          radialPushX = (bx / bLen) * 0.25;
          radialPushZ = (bz / bLen) * 0.25;
        }
        pos[id * 3] = ax + tx * fanOffset + radialPushX;
        pos[id * 3 + 1] = bodyY;
        pos[id * 3 + 2] = az + tz * fanOffset + radialPushZ;
      }

      // Extract contiguous chain runs and seed each spur outward + return pass beside it
      const spurRuns: Array<{ chains: number[]; ux: number; uz: number; tx: number; tz: number }> =
        [];
      let runIdx = 0;
      while (runIdx < ringIds.length) {
        if (!spurChainSet.has(ringIds[runIdx])) {
          runIdx++;
          continue;
        }
        const chainRun: number[] = [];
        while (runIdx < ringIds.length && spurChainSet.has(ringIds[runIdx])) {
          chainRun.push(ringIds[runIdx]);
          runIdx++;
        }

        // Walk prevStitchId backward to find the body stitch where this spur sprouted;
        // if the round starts directly on a spur (e.g. star point 1), use the last body stitch so point 1 and point 2 stay separated
        let rootId = bodyIds[bodyIds.length - 1] ?? ringIds[0];
        let cursor = stitches[chainRun[0]].prevStitchId;
        let guard = 0;
        while (cursor !== null && guard < 20) {
          if (ringSet.has(cursor) && !spurChainSet.has(cursor) && !spurReturnSet.has(cursor)) {
            rootId = cursor;
            break;
          }
          cursor = stitches[cursor]?.prevStitchId ?? null;
          guard++;
        }

        const bodyIdx = bodyIds.indexOf(rootId);
        const nextBodyId =
          bodyIdx >= 0 && bodyIds.length > 1
            ? bodyIds[(bodyIdx + 1) % bodyIds.length]
            : rootId;
        const baseX = 0.7 * pos[rootId * 3] + 0.3 * pos[nextBodyId * 3];
        const baseZ = 0.7 * pos[rootId * 3 + 2] + 0.3 * pos[nextBodyId * 3 + 2];

        let ux = baseX - prevCx;
        let uz = baseZ - prevCz;
        const rawULen = Math.hypot(ux, uz) || 1;
        ux /= rawULen;
        uz /= rawULen;

        if (hasClearElongation && !isFlatJoinedMotif) {
          const spurLen = chainRun.length * 0.92;
          const sign = ux * majX + uz * majZ >= 0 ? 1 : -1;
          const baseProj = Math.abs((baseX - prevCx) * majX + (baseZ - prevCz) * majZ);
          const tipTargetX = prevCx + sign * majX * (baseProj + spurLen);
          const tipTargetZ = prevCz + sign * majZ * (baseProj + spurLen);
          ux = tipTargetX - baseX;
          uz = tipTargetZ - baseZ;
          const uLen = Math.hypot(ux, uz) || 1;
          ux /= uLen;
          uz /= uLen;
        }

        // Tangent orthogonal to u, aligned with body progression from rootId -> nextBodyId
        let tx = -uz;
        let tz = ux;
        const bdx = pos[nextBodyId * 3] - pos[rootId * 3];
        const bdz = pos[nextBodyId * 3 + 2] - pos[rootId * 3 + 2];
        if (tx * bdx + tz * bdz < 0) {
          tx = -tx;
          tz = -tz;
        }

        const spurHalfWidth = isFlatJoinedMotif ? 0.26 : 0.44;
        const spurDy = isFlatJoinedMotif ? 0 : 0.12;
        for (let k = 0; k < chainRun.length; k++) {
          const cid = chainRun[k];
          const reach = (k + 1) * 0.92;
          pos[cid * 3] = baseX + ux * reach - tx * spurHalfWidth;
          pos[cid * 3 + 1] = bodyY - spurDy;
          pos[cid * 3 + 2] = baseZ + uz * reach - tz * spurHalfWidth;
        }

        for (const rid of ringIds) {
          if (!spurReturnSet.has(rid)) continue;
          const targetCid = stitches[rid].anchors[0]?.targetStitchId;
          const kIdx = targetCid !== undefined ? chainRun.indexOf(targetCid) : -1;
          if (kIdx >= 0) {
            const reach = (kIdx + 1) * 0.92;
            pos[rid * 3] = baseX + ux * reach + tx * spurHalfWidth;
            pos[rid * 3 + 1] = bodyY + spurDy;
            pos[rid * 3 + 2] = baseZ + uz * reach + tz * spurHalfWidth;
          }
        }

        spurRuns.push({ chains: chainRun, ux, uz, tx, tz });
      }

      // Place spur turning chains at wingtips / star tips and anchor slip stitches at bases
      for (const tid of turningIds) {
        const tst = stitches[tid];
        if (tst.label === 'spur turning ch') {
          const prevId = tst.prevStitchId ?? ringIds[0];
          const matchedRun = spurRuns.find((sr) => sr.chains.includes(prevId));
          if (matchedRun) {
            if (isFlatJoinedMotif) {
              pos[tid * 3] = pos[prevId * 3] + matchedRun.ux * 0.48 + matchedRun.tx * 0.26;
              pos[tid * 3 + 1] = bodyY;
              pos[tid * 3 + 2] = pos[prevId * 3 + 2] + matchedRun.uz * 0.48 + matchedRun.tz * 0.26;
            } else {
              pos[tid * 3] = pos[prevId * 3] + matchedRun.ux * 0.48 + matchedRun.tx * 0.44;
              pos[tid * 3 + 1] = pos[prevId * 3 + 1] + 0.12;
              pos[tid * 3 + 2] = pos[prevId * 3 + 2] + matchedRun.uz * 0.48 + matchedRun.tz * 0.44;
            }
            continue;
          }
        }
        const baseId = tst.anchors[0]?.targetStitchId ?? tst.prevStitchId ?? ringIds[0];
        const prevId = tst.prevStitchId ?? baseId;
        pos[tid * 3] = (pos[prevId * 3] + pos[baseId * 3]) * 0.5;
        pos[tid * 3 + 1] = (pos[prevId * 3 + 1] + pos[baseId * 3 + 1]) * 0.5;
        pos[tid * 3 + 2] = (pos[prevId * 3 + 2] + pos[baseId * 3 + 2]) * 0.5;
      }

      let radSum = 0;
      for (const id of ringIds) {
        radSum += Math.hypot(pos[id * 3] - prevCx, pos[id * 3 + 2] - prevCz);
      }
      prevRadius = radSum / Math.max(1, ringIds.length);
      prevRingIds = ringIds;
      hasSeenSpur = true;
      continue;
    }

    if (
      usesShapedContourSeeding &&
      rIdx >= 2 &&
      prevRingIds.length >= 6 &&
      row.workMode !== 'flat_rows'
    ) {
      const { nextY, meanRadius } = evolveContourRing({
        ringIds,
        prevRingIds,
        stitches,
        pos,
        pieceWorkMode: piece.workMode,
        prevCurrentY,
        circumference,
        avgHeight,
        hasSeenSpur,
        hasDecreasesInRow,
        allowCircularRounding: true,
      });
      currentY = nextY;
      placeRoundTurningStitches(turningIds, ringIds, stitches, pos);
      prevRadius = meanRadius;
      prevRingIds = ringIds;
      continue;
    }

    if (rIdx > 0 && prevRingIds.length >= 3 && !isFlatJoinedMotif && !isOvalFoundation) {
      const prevRingSet = new Set(prevRingIds);
      const sameParentArchRuns: Array<{
        chRun: number[];
        beforeId: number;
        afterId: number;
        parentId: number;
      }> = [];
      let scanIdx = 0;
      while (scanIdx < ringIds.length) {
        const curSt = stitches[ringIds[scanIdx]];
        if (curSt.kind !== 'ch' || curSt.anchors.length > 0) {
          scanIdx++;
          continue;
        }
        const runStart = scanIdx;
        const chRun: number[] = [];
        while (
          scanIdx < ringIds.length &&
          stitches[ringIds[scanIdx]].kind === 'ch' &&
          stitches[ringIds[scanIdx]].anchors.length === 0
        ) {
          chRun.push(ringIds[scanIdx]);
          scanIdx++;
        }
        if (chRun.length >= 2 && runStart > 0 && scanIdx < ringIds.length) {
          const beforeId = ringIds[runStart - 1];
          const afterId = ringIds[scanIdx];
          const beforeAnchor = stitches[beforeId].anchors[0]?.targetStitchId;
          const afterAnchor = stitches[afterId].anchors[0]?.targetStitchId;
          if (
            beforeAnchor !== undefined &&
            beforeAnchor === afterAnchor &&
            prevRingSet.has(beforeAnchor)
          ) {
            sameParentArchRuns.push({
              chRun,
              beforeId,
              afterId,
              parentId: beforeAnchor,
            });
          }
        }
      }

      if (sameParentArchRuns.length >= 3) {
        let prevCx = 0;
        let prevY = 0;
        let prevCz = 0;
        for (const pid of prevRingIds) {
          prevCx += pos[pid * 3];
          prevY += pos[pid * 3 + 1];
          prevCz += pos[pid * 3 + 2];
        }
        prevCx /= prevRingIds.length;
        prevY /= prevRingIds.length;
        prevCz /= prevRingIds.length;

        const siblingsByParent = new Map<number, number[]>();
        for (const id of ringIds) {
          const pid = stitches[id].anchors[0]?.targetStitchId;
          if (pid !== undefined) {
            const list = siblingsByParent.get(pid) ?? [];
            list.push(id);
            siblingsByParent.set(pid, list);
          }
        }

        for (const id of ringIds) {
          const pid = stitches[id].anchors[0]?.targetStitchId;
          if (pid === undefined) continue;
          const dx = pos[pid * 3] - prevCx;
          const dz = pos[pid * 3 + 2] - prevCz;
          const dLen = Math.hypot(dx, dz) || 1;
          const ux = dx / dLen;
          const uz = dz / dLen;
          const siblings = siblingsByParent.get(pid) ?? [id];
          const sibIdx = siblings.indexOf(id);
          const fanOff = (sibIdx - (siblings.length - 1) / 2) * 0.42;

          pos[id * 3] = pos[pid * 3] + ux * 0.62 - uz * fanOff;
          pos[id * 3 + 1] = prevY + avgHeight * 0.45;
          pos[id * 3 + 2] = pos[pid * 3 + 2] + uz * 0.62 + ux * fanOff;
        }

        for (const arch of sameParentArchRuns) {
          const { chRun, beforeId, afterId, parentId } = arch;
          const m = chRun.length;
          const dx = pos[parentId * 3] - prevCx;
          const dz = pos[parentId * 3 + 2] - prevCz;
          const dLen = Math.hypot(dx, dz) || 1;
          const ux = dx / dLen;
          const uz = dz / dLen;

          const mx = (pos[beforeId * 3] + pos[afterId * 3]) * 0.5;
          const mz = (pos[beforeId * 3 + 2] + pos[afterId * 3 + 2]) * 0.5;
          let tx = pos[afterId * 3] - pos[beforeId * 3];
          let tz = pos[afterId * 3 + 2] - pos[beforeId * 3 + 2];
          const tLen = Math.hypot(tx, tz);
          if (tLen > 1e-4) {
            tx /= tLen;
            tz /= tLen;
          } else {
            tx = -uz;
            tz = ux;
          }

          for (let j = 0; j < m; j++) {
            const cid = chRun[j];
            const uFrac = (j + 1) / (m + 1);
            const reach = 0.72 + Math.sin(uFrac * Math.PI) * (0.48 * m);
            const tanShift = (j / Math.max(1, m - 1) - 0.5) * 0.65;
            pos[cid * 3] = mx + ux * reach + tx * tanShift;
            pos[cid * 3 + 1] = prevY + avgHeight * 0.55 + Math.sin(uFrac * Math.PI) * 0.25;
            pos[cid * 3 + 2] = mz + uz * reach + tz * tanShift;
          }
        }

        placeRoundTurningStitches(turningIds, ringIds, stitches, pos);
        let radSum = 0;
        for (const id of ringIds) {
          radSum += Math.hypot(pos[id * 3] - prevCx, pos[id * 3 + 2] - prevCz);
        }
        prevRadius = radSum / Math.max(1, ringIds.length);
        currentY = prevY + avgHeight * 0.55;
        prevRingIds = ringIds;
        continue;
      }
    }

    const isMixedSingleRoundMotif =
      rIdx === 0 && pieceRows.length === 1 && new Set(ringIds.map((id) => stitches[id].kind)).size >= 2;

    for (let k = 0; k < n; k++) {
      const id = ringIds[k];
      const st = stitches[id];
      const frac = k / n;
      const theta = frac * Math.PI * 2;

      // For flat lace/heart motifs with mixed stitch heights in the same round,
      // let individual stitch post height modulate local radius so tall dc lobes arch outward!
      let localRadius = targetRadius;
      if (isMixedSingleRoundMotif) {
        localRadius = 0.45 + STITCH_DIMENSIONS[st.kind].height * 0.92;
      } else if (isFlatJoinedMotif && rIdx > 0) {
        const stH = STITCH_DIMENSIONS[st.kind].height;
        localRadius = prevRadius + stH * 0.95;
      }

      let x = 0;
      let z = 0;
      if (isSquareMotif) {
        // Subtle squaring factor for 4-corner motifs so corners look crisp right from seed
        const sq =
          1 /
          Math.max(
            Math.abs(Math.cos(theta - Math.PI / 4)),
            Math.abs(Math.sin(theta - Math.PI / 4))
          );
        const rBlend = localRadius * (0.72 + 0.28 * sq);
        x = Math.cos(theta) * rBlend;
        z = Math.sin(theta) * rBlend;
      } else if (effectiveSpineHalf > 0.05) {
        // Stadium oval parameterization in XZ!
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        x =
          Math.sign(cosT) * effectiveSpineHalf * Math.pow(Math.abs(cosT), 0.55) +
          cosT * localRadius;
        z = sinT * localRadius;
      } else {
        x = Math.cos(theta) * localRadius;
        z = Math.sin(theta) * localRadius;
      }

      // Post-stitch radial relief (`FPdc` pops outward, `BPdc` recesses inward!)
      const site = st.anchors[0]?.site;
      let radialBump = 0;
      if (site === 'front_post') radialBump = 0.42;
      else if (site === 'back_post') radialBump = -0.35;
      else if (site === 'flo') radialBump = 0.16;
      else if (site === 'blo') radialBump = -0.14;
      if (STITCH_DIMENSIONS[st.kind].bulge > 0) {
        radialBump += STITCH_DIMENSIONS[st.kind].bulge * 0.7;
      }

      if (radialBump !== 0) {
        const rLen = Math.hypot(x, z) || 1;
        x += (x / rLen) * radialBump;
        z += (z / rLen) * radialBump;
      }

      // Spiral continuous-round gentle vertical ramp + phase-coherent 360-degree hyperbolic saddle wave
      const spiralLift =
        piece.workMode === 'spiral_rounds' ? (frac - 0.5) * deltaY * 0.55 : 0;
      const harmonicWeight = rIdx >= 5 ? 0.35 : 0;
      const saddleWave =
        hyperbolicAmplitude > 0
          ? (Math.sin(theta * baseLobes) * 0.8 +
              Math.sin(theta * baseLobes * 2) * harmonicWeight) *
            hyperbolicAmplitude
          : 0;

      pos[id * 3] = x;
      pos[id * 3 + 1] = currentY + spiralLift + saddleWave;
      pos[id * 3 + 2] = z;
    }

    placeRoundTurningStitches(turningIds, ringIds, stitches, pos);

    if (isMultiPartJoinRound) {
      const anchoredInRing = ringIds.filter((id) => {
        const aid = stitches[id].anchors[0]?.targetStitchId;
        return aid !== undefined && aid < row.firstStitchId;
      });
      if (anchoredInRing.length > 0) {
        let ancCx = 0;
        let ancCz = 0;
        for (const id of anchoredInRing) {
          ancCx += pos[id * 3];
          ancCz += pos[id * 3 + 2];
        }
        ancCx /= anchoredInRing.length;
        ancCz /= anchoredInRing.length;

        let prevSubCx = 0;
        let prevSubCz = 0;
        let prevSubCount = 0;
        for (const id of piece.stitchIds) {
          if (id >= row.firstStitchId) break;
          prevSubCx += pos[id * 3];
          prevSubCz += pos[id * 3 + 2];
          prevSubCount++;
        }
        if (prevSubCount > 0) {
          prevSubCx /= prevSubCount;
          prevSubCz /= prevSubCount;
          const shiftX = ancCx - prevSubCx;
          const shiftZ = ancCz - prevSubCz;
          for (const id of piece.stitchIds) {
            if (id >= row.firstStitchId) break;
            pos[id * 3] += shiftX;
            pos[id * 3 + 2] += shiftZ;
          }
        }
      }
    }

    prevRingIds = ringIds;
    prevRadius = targetRadius;
  }
}

/**
 * Taubin-smoothed 2D closed-contour evolution from a previous ring into the next round.
 */
function evolveContourRing(params: {
  ringIds: number[];
  prevRingIds: number[];
  stitches: StitchNode[];
  pos: Float32Array;
  pieceWorkMode: PieceWorkMode;
  prevCurrentY: number;
  circumference: number;
  avgHeight: number;
  hasSeenSpur: boolean;
  hasDecreasesInRow: boolean;
  allowCircularRounding: boolean;
}): { nextY: number; meanRadius: number } {
  const {
    ringIds,
    prevRingIds,
    stitches,
    pos,
    pieceWorkMode,
    prevCurrentY,
    circumference,
    avgHeight,
    hasSeenSpur,
    hasDecreasesInRow,
    allowCircularRounding,
  } = params;
  const n = ringIds.length;
  const pCount = prevRingIds.length;
  let cx = 0;
  let cz = 0;
  for (const pid of prevRingIds) {
    cx += pos[pid * 3];
    cz += pos[pid * 3 + 2];
  }
  cx /= pCount;
  cz /= pCount;

  let area2 = 0;
  for (let i = 0; i < pCount; i++) {
    const aId = prevRingIds[i];
    const bId = prevRingIds[(i + 1) % pCount];
    area2 +=
      (pos[aId * 3] - cx) * (pos[bId * 3 + 2] - cz) -
      (pos[aId * 3 + 2] - cz) * (pos[bId * 3] - cx);
  }
  const winding = area2 >= 0 ? 1 : -1;

  const parentOutX = new Map<number, number>();
  const parentOutZ = new Map<number, number>();
  const parentTanX = new Map<number, number>();
  const parentTanZ = new Map<number, number>();
  for (let i = 0; i < pCount; i++) {
    const pid = prevRingIds[i];
    const pPrev = prevRingIds[(i - 1 + pCount) % pCount];
    const pNext = prevRingIds[(i + 1) % pCount];
    let tdx = pos[pNext * 3] - pos[pPrev * 3];
    let tdz = pos[pNext * 3 + 2] - pos[pPrev * 3 + 2];
    const tLen = Math.hypot(tdx, tdz) || 1;
    tdx /= tLen;
    tdz /= tLen;
    parentTanX.set(pid, tdx);
    parentTanZ.set(pid, tdz);
    parentOutX.set(pid, winding * tdz);
    parentOutZ.set(pid, -winding * tdx);
  }

  const childrenByParent = new Map<number, number[]>();
  for (const id of ringIds) {
    if (stitches[id].anchors.length === 1) {
      const pid = stitches[id].anchors[0].targetStitchId;
      const list = childrenByParent.get(pid) ?? [];
      list.push(id);
      childrenByParent.set(pid, list);
    }
  }

  const ancX = new Float32Array(n);
  const ancZ = new Float32Array(n);
  const outNx = new Float32Array(n);
  const outNz = new Float32Array(n);
  const outTanX = new Float32Array(n);
  const outTanZ = new Float32Array(n);
  const fanOff = new Float32Array(n);
  const outPush = new Float32Array(n);
  const curX = new Float32Array(n);
  const curZ = new Float32Array(n);
  const isIncOrDec = new Uint8Array(n);

  let prevPerim = 0;
  for (let i = 0; i < pCount; i++) {
    const aId = prevRingIds[i];
    const bId = prevRingIds[(i + 1) % pCount];
    prevPerim += Math.hypot(
      pos[bId * 3] - pos[aId * 3],
      pos[bId * 3 + 2] - pos[aId * 3 + 2]
    );
  }
  const targetPerim = circumference * 0.96;
  const isExpandingRound = n > pCount;
  const isWideExpansion = isExpandingRound && n - pCount >= pCount * 0.15;
  const basePlainPush = isWideExpansion
    ? Math.min(0.45, Math.max(0, (targetPerim - prevPerim) / (2 * Math.PI)) * 0.55)
    : 0;

  for (let k = 0; k < n; k++) {
    const id = ringIds[k];
    const st = stitches[id];
    let ax = cx;
    let az = cz;
    let onx = 0;
    let onz = 0;
    let otx = 0;
    let otz = 0;

    if (st.anchors.length > 0) {
      ax = 0;
      az = 0;
      for (const a of st.anchors) {
        ax += pos[a.targetStitchId * 3];
        az += pos[a.targetStitchId * 3 + 2];
        onx += parentOutX.get(a.targetStitchId) ?? 0;
        onz += parentOutZ.get(a.targetStitchId) ?? 0;
        otx += parentTanX.get(a.targetStitchId) ?? 0;
        otz += parentTanZ.get(a.targetStitchId) ?? 0;
      }
      ax /= st.anchors.length;
      az /= st.anchors.length;
      const oLen = Math.hypot(onx, onz);
      if (oLen > 0.1) {
        onx /= oLen;
        onz /= oLen;
      } else {
        const rx = ax - cx;
        const rz = az - cz;
        const rLen = Math.hypot(rx, rz) || 1;
        onx = rx / rLen;
        onz = rz / rLen;
      }
      const tLen = Math.hypot(otx, otz) || 1;
      otx /= tLen;
      otz /= tLen;
      if (
        allowCircularRounding &&
        pieceWorkMode === 'spiral_rounds' &&
        !hasSeenSpur &&
        !hasDecreasesInRow
      ) {
        ax -= otx * 0.24;
        az -= otz * 0.24;
      }
    }

    ancX[k] = ax;
    ancZ[k] = az;
    outNx[k] = onx;
    outNz[k] = onz;
    outTanX[k] = otx;
    outTanZ[k] = otz;

    const pid = st.anchors[0]?.targetStitchId;
    const siblings =
      st.anchors.length === 1 && pid !== undefined ? (childrenByParent.get(pid) ?? [id]) : [id];

    if (siblings.length > 1) {
      isIncOrDec[k] = 1;
      const sibIdx = siblings.indexOf(id);
      fanOff[k] = (sibIdx - (siblings.length - 1) / 2) * 0.45;
      outPush[k] = 0.72;
    } else if (st.anchors.length > 1) {
      isIncOrDec[k] = 1;
      outPush[k] = -0.45;
    } else {
      outPush[k] = basePlainPush;
    }
  }

  const pushBuf = new Float32Array(n);
  for (let pass = 0; pass < 4; pass++) {
    for (let k = 0; k < n; k++) {
      const prev = (k - 1 + n) % n;
      const next = (k + 1) % n;
      pushBuf[k] = 0.25 * outPush[prev] + 0.5 * outPush[k] + 0.25 * outPush[next];
    }
    outPush.set(pushBuf);
  }

  for (let k = 0; k < n; k++) {
    curX[k] = ancX[k] + outTanX[k] * fanOff[k] + outNx[k] * outPush[k];
    curZ[k] = ancZ[k] + outTanZ[k] * fanOff[k] + outNz[k] * outPush[k];
  }

  const tmpX = new Float32Array(n);
  const tmpZ = new Float32Array(n);
  const maxReach = isExpandingRound ? 0.98 : 0.92;

  for (let iter = 0; iter < 24; iter++) {
    for (let k = 0; k < n; k++) {
      const next = (k + 1) % n;
      const dx = curX[next] - curX[k];
      const dz = curZ[next] - curZ[k];
      const d = Math.hypot(dx, dz);
      if (d > 1e-4) {
        const restW = STITCH_DIMENSIONS[stitches[ringIds[k]].kind].width * 0.96;
        const corr = ((d - restW) * 0.45 * 0.5) / d;
        curX[k] += dx * corr;
        curZ[k] += dz * corr;
        curX[next] -= dx * corr;
        curZ[next] -= dz * corr;
      }
    }

    const minSep = allowCircularRounding ? 0.72 : 0.62;
    const minSepSq = minSep * minSep;
    for (let k1 = 0; k1 < n; k1++) {
      for (let k2 = k1 + 2; k2 < n; k2++) {
        if (k1 === 0 && k2 === n - 1) continue;
        const vx = curX[k2] - curX[k1];
        const vz = curZ[k2] - curZ[k1];
        const dSq = vx * vx + vz * vz;
        if (dSq > 1e-6 && dSq < minSepSq) {
          const d = Math.sqrt(dSq);
          const push = ((minSep - d) * 0.3) / d;
          curX[k1] -= vx * push;
          curZ[k1] -= vz * push;
          curX[k2] += vx * push;
          curZ[k2] += vz * push;
        }
      }
    }

    for (let k = 0; k < n; k++) {
      const prev = (k - 1 + n) % n;
      const next = (k + 1) % n;
      tmpX[k] = curX[k] + 0.28 * (0.5 * (curX[prev] + curX[next]) - curX[k]);
      tmpZ[k] = curZ[k] + 0.28 * (0.5 * (curZ[prev] + curZ[next]) - curZ[k]);
    }
    for (let k = 0; k < n; k++) {
      const prev = (k - 1 + n) % n;
      const next = (k + 1) % n;
      curX[k] = tmpX[k] - 0.26 * (0.5 * (tmpX[prev] + tmpX[next]) - tmpX[k]);
      curZ[k] = tmpZ[k] - 0.26 * (0.5 * (tmpZ[prev] + tmpZ[next]) - tmpZ[k]);
    }

    for (let k = 0; k < n; k++) {
      const tether = isExpandingRound
        ? isWideExpansion
          ? 0.02
          : 0.04
        : isIncOrDec[k]
          ? 0.06
          : 0.08;
      curX[k] += (ancX[k] - curX[k]) * tether;
      curZ[k] += (ancZ[k] - curZ[k]) * tether;

      const offX = curX[k] - ancX[k];
      const offZ = curZ[k] - ancZ[k];
      const offDist = Math.hypot(offX, offZ);
      if (offDist > maxReach) {
        const scale = maxReach / offDist;
        curX[k] = ancX[k] + offX * scale;
        curZ[k] = ancZ[k] + offZ * scale;
      }
    }

    if (isWideExpansion) {
      let curPerim = 0;
      for (let k = 0; k < n; k++) {
        const next = (k + 1) % n;
        curPerim += Math.hypot(curX[next] - curX[k], curZ[next] - curZ[k]);
      }
      if (curPerim < targetPerim * 0.97) {
        for (let k = 0; k < n; k++) {
          const rx = curX[k] - cx;
          const rz = curZ[k] - cz;
          const rLen = Math.hypot(rx, rz) || 1;
          curX[k] += (rx / rLen) * 0.025;
          curZ[k] += (rz / rLen) * 0.025;

          const offX = curX[k] - ancX[k];
          const offZ = curZ[k] - ancZ[k];
          const offDist = Math.hypot(offX, offZ);
          if (offDist > maxReach) {
            const scale = maxReach / offDist;
            curX[k] = ancX[k] + offX * scale;
            curZ[k] = ancZ[k] + offZ * scale;
          }
        }
      }
    }
  }

  if (allowCircularRounding) {
    let maxPlainRunBetweenDecs = 0;
    let curPlainRun = 0;
    let firstPlainPrefix = 0;
    let sawDec = false;
    for (let k = 0; k < n; k++) {
      if (stitches[ringIds[k]].anchors.length > 1) {
        sawDec = true;
        curPlainRun = 0;
      } else {
        curPlainRun++;
        if (!sawDec) firstPlainPrefix = curPlainRun;
        maxPlainRunBetweenDecs = Math.max(maxPlainRunBetweenDecs, curPlainRun);
      }
    }
    if (sawDec) {
      maxPlainRunBetweenDecs = Math.max(maxPlainRunBetweenDecs, curPlainRun + firstPlainPrefix);
    }

    if (n <= 12 || (hasDecreasesInRow && maxPlainRunBetweenDecs <= 3)) {
      const circleR = Math.max(0.55, circumference / (2 * Math.PI));
      const blend = 0.28;
      for (let k = 0; k < n; k++) {
        const theta = Math.atan2(curZ[k] - cz, curX[k] - cx);
        const circX = cx + Math.cos(theta) * circleR;
        const circZ = cz + Math.sin(theta) * circleR;
        curX[k] = curX[k] * (1 - blend) + circX * blend;
        curZ[k] = curZ[k] * (1 - blend) + circZ * blend;
      }
    }
  }

  let horizSum = 0;
  for (let k = 0; k < n; k++) {
    horizSum += Math.hypot(curX[k] - ancX[k], curZ[k] - ancZ[k]);
  }
  const meanHoriz = horizSum / Math.max(1, n);
  const roundDeltaY = Math.sqrt(
    Math.max(0.18 * avgHeight * avgHeight, avgHeight * avgHeight - meanHoriz * meanHoriz)
  );
  const nextY = prevCurrentY + roundDeltaY;

  let radSum = 0;
  for (let k = 0; k < n; k++) {
    const id = ringIds[k];
    const frac = k / n;
    const spiralLift =
      pieceWorkMode === 'spiral_rounds' ? (frac - 0.5) * roundDeltaY * 0.45 : 0;
    pos[id * 3] = curX[k];
    pos[id * 3 + 1] = nextY + spiralLift;
    pos[id * 3 + 2] = curZ[k];
    radSum += Math.hypot(curX[k] - cx, curZ[k] - cz);
  }

  return { nextY, meanRadius: radSum / Math.max(1, n) };
}

/**
 * Seats multi-prong joined amigurumi pieces (3-toed feet, 3-feather tail fans) side-by-side in X
 * with aligned top rims at the join round and flat webbed contour tapering above.
 */
function seedMultiProngPiece(
  piece: PieceSummary,
  pieceRows: CompiledPattern['rows'],
  stitches: StitchNode[],
  pos: Float32Array
): void {
  const prongCount = piece.multiProngCount ?? 0;
  const prongGroups: number[][] = Array.from({ length: prongCount }, () => []);
  for (const id of piece.stitchIds) {
    const pIdx = stitches[id].subPartIndex;
    if (pIdx !== undefined && pIdx >= 0 && pIdx < prongCount) {
      prongGroups[pIdx].push(id);
    }
  }

  // Group each prong's stitches by roundNumber and measure top-round radius & total height
  const prongMeta = prongGroups.map((ids) => {
    const byRound = new Map<number, { mrId?: number; ringIds: number[]; turningIds: number[] }>();
    for (const id of ids) {
      const st = stitches[id];
      let grp = byRound.get(st.rowNumber);
      if (!grp) {
        grp = { ringIds: [], turningIds: [] };
        byRound.set(st.rowNumber, grp);
      }
      if (st.kind === 'magic_ring') grp.mrId = id;
      else if (st.isTurningChain) grp.turningIds.push(id);
      else grp.ringIds.push(id);
    }
    const rounds = [...byRound.entries()].sort((a, b) => a[0] - b[0]);
    const topRing = rounds[rounds.length - 1]?.[1].ringIds ?? [];
    const topCirc = topRing.reduce((acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].width, 0);
    const topRadius = Math.max(0.55, topCirc / (2 * Math.PI));
    let totalH = 0;
    for (let rIdx = 0; rIdx < rounds.length; rIdx++) {
      const rRing = rounds[rIdx][1].ringIds;
      const h =
        rRing.length > 0
          ? rRing.reduce((acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].height, 0) /
            rRing.length
          : 0.85;
      totalH += rIdx === 0 ? h * 0.8 : h * 0.92;
    }
    return { rounds, topRadius, totalH };
  });

  const gap = 0.24;
  const prongX: number[] = new Array(prongCount).fill(0);
  for (let pIdx = 1; pIdx < prongCount; pIdx++) {
    prongX[pIdx] =
      prongX[pIdx - 1] + prongMeta[pIdx - 1].topRadius + prongMeta[pIdx].topRadius + gap;
  }
  const midX = (prongX[0] + prongX[prongCount - 1]) * 0.5;
  for (let pIdx = 0; pIdx < prongCount; pIdx++) {
    prongX[pIdx] -= midX;
  }

  const joinBaseY = Math.max(1.2, ...prongMeta.map((m) => m.totalH));
  const prongCenterByStitch = new Map<number, { cx: number; cz: number }>();

  for (let pIdx = 0; pIdx < prongCount; pIdx++) {
    const meta = prongMeta[pIdx];
    const cx = prongX[pIdx];
    const cz = 0;
    const centerFrac = prongCount > 1 ? (pIdx - (prongCount - 1) / 2) / ((prongCount - 1) / 2) : 0;
    const baseTipY = joinBaseY - meta.totalH;

    let y = baseTipY;
    for (let rIdx = 0; rIdx < meta.rounds.length; rIdx++) {
      const [, grp] = meta.rounds[rIdx];
      const n = grp.ringIds.length;
      const avgH =
        n > 0
          ? grp.ringIds.reduce((acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].height, 0) / n
          : 0.85;
      if (rIdx === 0 && grp.mrId !== undefined) {
        const splayTip = centerFrac * 0.36;
        pos[grp.mrId * 3] = cx + splayTip;
        pos[grp.mrId * 3 + 1] = baseTipY;
        pos[grp.mrId * 3 + 2] = cz;
      }

      y += rIdx === 0 ? avgH * 0.8 : avgH * 0.92;
      const splayWeight = meta.totalH > 0 ? Math.max(0, (joinBaseY - y) / meta.totalH) : 0;
      const rxCenter = cx + centerFrac * 0.36 * splayWeight;
      const circ = grp.ringIds.reduce(
        (acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].width,
        0
      );
      const radius = Math.max(0.55, circ / (2 * Math.PI));

      for (let k = 0; k < n; k++) {
        const id = grp.ringIds[k];
        // Start at pi (-X/-Z corner) so indices [0 .. n/2-1] walk -X->+X along -Z
        // and indices [n/2 .. n-1] return +X->-X along +Z, eliminating cross-prong crossings!
        const theta = Math.PI + ((k + 0.5) / Math.max(1, n)) * Math.PI * 2;
        pos[id * 3] = rxCenter + Math.cos(theta) * radius;
        pos[id * 3 + 1] = y;
        pos[id * 3 + 2] = cz + Math.sin(theta) * radius;
        prongCenterByStitch.set(id, { cx: rxCenter, cz });
      }
      placeRoundTurningStitches(grp.turningIds, grp.ringIds, stitches, pos);
    }
  }

  // Filter pieceRows to the joined rounds (starting at the join round whose stitches lack subPartIndex)
  const joinedRows = pieceRows.filter((rw) => stitches[rw.firstStitchId]?.subPartIndex === undefined);
  let prevRingIds: number[] = [];
  let currentY = joinBaseY;

  for (let jrIdx = 0; jrIdx < joinedRows.length; jrIdx++) {
    const row = joinedRows[jrIdx];
    const ringIds: number[] = [];
    const turningIds: number[] = [];
    for (let id = row.firstStitchId; id <= row.lastStitchId; id++) {
      const st = stitches[id];
      if (st.pieceId !== piece.id || st.kind === 'magic_ring') continue;
      if (st.isTurningChain) turningIds.push(id);
      else ringIds.push(id);
    }
    const n = ringIds.length;
    if (n === 0) continue;

    const avgHeight =
      ringIds.reduce((acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].height, 0) / n;
    const circumference = ringIds.reduce(
      (acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].width,
      0
    );

    if (jrIdx === 0) {
      // Join round: anchor each stitch directly above its target prong stitch with outward XY offset
      currentY = joinBaseY + avgHeight * 0.78;
      const curX = new Float32Array(n);
      const curZ = new Float32Array(n);
      const ancX = new Float32Array(n);
      const ancZ = new Float32Array(n);

      for (let k = 0; k < n; k++) {
        const id = ringIds[k];
        const aid = stitches[id].anchors[0]?.targetStitchId;
        if (aid !== undefined) {
          const ax = pos[aid * 3];
          const az = pos[aid * 3 + 2];
          const pCenter = prongCenterByStitch.get(aid) ?? { cx: 0, cz: 0 };
          const dx = ax - pCenter.cx;
          const dz = az - pCenter.cz;
          const dLen = Math.hypot(dx, dz) || 1;
          ancX[k] = ax;
          ancZ[k] = az;
          curX[k] = ax + (dx / dLen) * 0.16;
          curZ[k] = az + (dz / dLen) * 0.22;
        }
      }

      // Light 2D closed-contour pass on the join perimeter so bridge transitions smooth cleanly
      for (let iter = 0; iter < 10; iter++) {
        for (let k = 0; k < n; k++) {
          const next = (k + 1) % n;
          const dx = curX[next] - curX[k];
          const dz = curZ[next] - curZ[k];
          const d = Math.hypot(dx, dz);
          if (d > 1e-4) {
            const restW = STITCH_DIMENSIONS[stitches[ringIds[k]].kind].width * 0.96;
            const corr = ((d - restW) * 0.28 * 0.5) / d;
            curX[k] += dx * corr;
            curZ[k] += dz * corr;
            curX[next] -= dx * corr;
            curZ[next] -= dz * corr;
          }
        }
        const minSep = 0.62;
        const minSepSq = minSep * minSep;
        for (let k1 = 0; k1 < n; k1++) {
          for (let k2 = k1 + 2; k2 < n; k2++) {
            if (k1 === 0 && k2 === n - 1) continue;
            const vx = curX[k2] - curX[k1];
            const vz = curZ[k2] - curZ[k1];
            const dSq = vx * vx + vz * vz;
            if (dSq > 1e-6 && dSq < minSepSq) {
              const d = Math.sqrt(dSq);
              const push = ((minSep - d) * 0.28) / d;
              curX[k1] -= vx * push;
              curZ[k1] -= vz * push;
              curX[k2] += vx * push;
              curZ[k2] += vz * push;
            }
          }
        }
        for (let k = 0; k < n; k++) {
          curX[k] += (ancX[k] - curX[k]) * 0.22;
          curZ[k] += (ancZ[k] - curZ[k]) * 0.22;
        }
      }

      for (let k = 0; k < n; k++) {
        const id = ringIds[k];
        pos[id * 3] = curX[k];
        pos[id * 3 + 1] = currentY;
        pos[id * 3 + 2] = curZ[k];
      }
      placeRoundTurningStitches(turningIds, ringIds, stitches, pos);
      prevRingIds = ringIds;
    } else {
      const hasDecreasesInRow = ringIds.some((id) => stitches[id].anchors.length > 1);
      const { nextY } = evolveContourRing({
        ringIds,
        prevRingIds,
        stitches,
        pos,
        pieceWorkMode: piece.workMode,
        prevCurrentY: currentY,
        circumference,
        avgHeight,
        hasSeenSpur: true,
        hasDecreasesInRow,
        allowCircularRounding: false,
      });
      currentY = nextY;
      placeRoundTurningStitches(turningIds, ringIds, stitches, pos);
      prevRingIds = ringIds;
    }
  }
}

function placeRoundTurningStitches(
  turningIds: number[],
  ringIds: number[],
  stitches: StitchNode[],
  pos: Float32Array
): void {
  // Place picots, turning chains, and join slip stitches relative to their true adjacent/base stitch (never teleporting to ringIds[0]!)
  for (let t = 0; t < turningIds.length; t++) {
    const tid = turningIds[t];
    const tst = stitches[tid];
    const baseId = tst.anchors[0]?.targetStitchId ?? tst.prevStitchId ?? ringIds[0];
    const bx = pos[baseId * 3];
    const by = pos[baseId * 3 + 1];
    const bz = pos[baseId * 3 + 2];
    const bRad = Math.hypot(bx, bz) || 1;
    const ux = bx / bRad;
    const uz = bz / bRad;

    if (tst.label.startsWith('picot ch')) {
      // Fan picot chains outward into a small teardrop peak at the tip of the petal
      const pStep = Number(tst.label.replace(/\D+/g, '')) || 1;
      const outBoost = pStep === 2 ? 0.68 : 0.36;
      const sideShift = pStep === 1 ? -0.22 : pStep === 3 ? 0.22 : 0;
      pos[tid * 3] = bx + ux * outBoost - uz * sideShift;
      pos[tid * 3 + 1] = by;
      pos[tid * 3 + 2] = bz + uz * outBoost + ux * sideShift;
    } else if (tst.label === 'sl st (close picot)') {
      pos[tid * 3] = bx + ux * 0.12;
      pos[tid * 3 + 1] = by;
      pos[tid * 3 + 2] = bz + uz * 0.12;
    } else {
      // Standard turning chain or round join slip stitch
      const prevId = tst.prevStitchId ?? baseId;
      pos[tid * 3] = (pos[prevId * 3] + bx) * 0.5;
      pos[tid * 3 + 1] = (pos[prevId * 3 + 1] + by) * 0.5;
      pos[tid * 3 + 2] = (pos[prevId * 3 + 2] + bz) * 0.5;
    }
  }
}

function patternChainSpacesInRow(ringIds: number[], stitches: StitchNode[]): number[] {
  const ids = new Set<number>();
  for (const id of ringIds) {
    const cs = stitches[id].chainSpaceId;
    if (cs !== undefined) ids.add(cs);
  }
  return [...ids];
}

function buildDistanceConstraints(
  pattern: CompiledPattern,
  pos: Float32Array,
  explodedView = false
): DistanceConstraint[] {
  const { stitches, pieces, rows, chainSpaces } = pattern;
  const constraints: DistanceConstraint[] = [];
  const flatOrHyperbolicPieces = new Set<string>();
  const cinchCrownThresholdByPiece = new Map<string, number>();
  const singleChainSpaceIds = new Set<number>();
  for (const cs of chainSpaces) {
    if (cs.chainStitchIds.length === 1) {
      singleChainSpaceIds.add(cs.chainStitchIds[0]);
    }
  }

  for (const p of pieces) {
    const pieceRows = rows.filter((r) => r.pieceId === p.id);
    const isFlatJoined = isFlatBotanicalOrLaceMotif(p, stitches, pieceRows);
    const hasDecreases = p.stitchIds.some((id) => stitches[id].anchors.length > 1);
    const activeTubeSeam = Boolean(p.tubeSeam) && !explodedView;
    if (
      isFlatJoined ||
      activeTubeSeam ||
      (!p.stuffed && !hasDecreases && p.workMode !== 'flat_rows')
    ) {
      flatOrHyperbolicPieces.add(p.id);
    }
    if (activeTubeSeam && p.tubeSeam?.cinchTop && p.stitchIds.length > 0) {
      let minY = Infinity;
      let maxY = -Infinity;
      for (const id of p.stitchIds) {
        minY = Math.min(minY, pos[id * 3 + 1]);
        maxY = Math.max(maxY, pos[id * 3 + 1]);
      }
      cinchCrownThresholdByPiece.set(p.id, minY + 0.78 * (maxY - minY));
    }
  }

  for (const st of stitches) {
    const dim = STITCH_DIMENSIONS[st.kind];
    const isFlatOrHyperbolic = flatOrHyperbolicPieces.has(st.pieceId);
    const crownThresholdY = cinchCrownThresholdByPiece.get(st.pieceId);

    // 1. Working-yarn sequential edge
    if (st.prevStitchId !== null && stitches[st.prevStitchId]?.pieceId === st.pieceId) {
      const prevSt = stitches[st.prevStitchId];
      let restW = st.isTurningChain ? Math.max(dim.height * 0.95, 0.65) : dim.width * 0.95;
      if (st.label === 'spur turning ch') {
        restW = 0.58;
      } else if (st.label === 'sl st (anchor spur)') {
        restW = 0.62;
      } else if (
        !st.isTurningChain &&
        !prevSt.isTurningChain &&
        ((singleChainSpaceIds.has(st.id) && prevSt.kind !== 'ch') ||
          (singleChainSpaceIds.has(prevSt.id) && st.kind !== 'ch'))
      ) {
        restW = Math.min(restW, 0.52);
      } else {
        const seededSeqDist = Math.hypot(
          pos[st.id * 3] - pos[prevSt.id * 3],
          pos[st.id * 3 + 1] - pos[prevSt.id * 3 + 1],
          pos[st.id * 3 + 2] - pos[prevSt.id * 3 + 2]
        );
        const isChainGapBridge =
          (st.kind === 'ch' && !st.isTurningChain && st.anchors.length === 0) ||
          (prevSt.kind === 'ch' && !prevSt.isTurningChain && prevSt.anchors.length === 0);
        if (isChainGapBridge) {
          restW = Math.max(restW, Math.min(1.25, seededSeqDist * 0.96));
        } else if (st.isTurningChain && crownThresholdY !== undefined) {
          restW = Math.max(restW, Math.min(1.5, seededSeqDist * 0.95));
        }
      }
      constraints.push({
        a: st.prevStitchId,
        b: st.id,
        restLength: Math.max(0.2, restW),
        compliance: st.isTurningChain ? 0.08 : 0.015,
        isPrimaryPost: false,
        enforceUpwardY: false,
      });
    }

    // 2. Anchor post edge(s) into parent stitch(es)
    for (let k = 0; k < st.anchors.length; k++) {
      const anc = st.anchors[k];
      if (anc.targetStitchId >= 0 && anc.targetStitchId < stitches.length) {
        let restH =
          st.label === 'sl st (anchor spur)'
            ? 0.78
            : anc.site === 'ring_center'
              ? 0.85
              : Math.max(0.25, dim.height * 0.96);
        let postCompliance =
          st.label === 'sl st (anchor spur)'
            ? 0.08
            : anc.site === 'chain_space'
              ? 0.018
              : 0.012;

        if (
          crownThresholdY !== undefined &&
          (pos[st.id * 3 + 1] > crownThresholdY ||
            pos[anc.targetStitchId * 3 + 1] > crownThresholdY)
        ) {
          const seededDist = Math.hypot(
            pos[st.id * 3] - pos[anc.targetStitchId * 3],
            pos[st.id * 3 + 1] - pos[anc.targetStitchId * 3 + 1],
            pos[st.id * 3 + 2] - pos[anc.targetStitchId * 3 + 2]
          );
          restH = Math.min(restH, Math.max(0.45, seededDist * 1.02));
          postCompliance = Math.max(postCompliance, 0.16);
        }

        const parentSt = stitches[anc.targetStitchId];
        const enforceUpwardY =
          k === 0 &&
          !isFlatOrHyperbolic &&
          !st.isTurningChain &&
          anc.site !== 'ring_center' &&
          anc.site !== 'row_end_post' &&
          (parentSt.rowNumber < st.rowNumber ||
            (parentSt.kind === 'ch' && parentSt.anchors.length === 0 && st.kind !== 'ch'));
        constraints.push({
          a: anc.targetStitchId,
          b: st.id,
          restLength: restH,
          compliance: postCompliance,
          isPrimaryPost: k === 0,
          enforceUpwardY,
        });
      }
    }
  }

  // 2.5 Tube-seam edge join: stitch together the usable foundation chain and the last active row of cylindrical flat pieces
  for (const piece of pieces) {
    if (!piece.tubeSeam || explodedView) continue;
    const pRows = rows.filter((r) => r.pieceId === piece.id && !r.isBorder);
    if (pRows.length < 2) continue;

    const firstRow = pRows[0];
    const lastRow = pRows[pRows.length - 1];
    const foundationIds: number[] = [];
    for (let id = firstRow.firstStitchId; id <= firstRow.lastStitchId; id++) {
      const st = stitches[id];
      if (st.pieceId === piece.id && st.kind === 'ch' && !st.isTurningChain && st.anchors.length === 0) {
        foundationIds.push(id);
      }
    }
    const lastRowIds: number[] = [];
    for (let id = lastRow.firstStitchId; id <= lastRow.lastStitchId; id++) {
      const st = stitches[id];
      if (st.pieceId === piece.id && !st.isTurningChain) {
        lastRowIds.push(id);
      }
    }
    if (foundationIds.length === 0 || lastRowIds.length === 0) continue;

    foundationIds.sort((a, b) => pos[a * 3 + 1] - pos[b * 3 + 1]);
    lastRowIds.sort((a, b) => pos[a * 3 + 1] - pos[b * 3 + 1]);

    const lastRowAvgH =
      lastRowIds.reduce((acc, id) => acc + STITCH_DIMENSIONS[stitches[id].kind].height, 0) /
      lastRowIds.length;
    const crownThresholdY = cinchCrownThresholdByPiece.get(piece.id);
    const pairCount = Math.min(foundationIds.length, lastRowIds.length);
    for (let k = 0; k < pairCount; k++) {
      const fid = foundationIds[k];
      const lid = lastRowIds[k];
      let seamRest = Math.max(0.8, lastRowAvgH * 0.96);
      let seamCompliance = 0.025;
      if (
        crownThresholdY !== undefined &&
        (pos[fid * 3 + 1] > crownThresholdY || pos[lid * 3 + 1] > crownThresholdY)
      ) {
        const seededDist = Math.hypot(
          pos[lid * 3] - pos[fid * 3],
          pos[lid * 3 + 1] - pos[fid * 3 + 1],
          pos[lid * 3 + 2] - pos[fid * 3 + 2]
        );
        seamRest = Math.min(seamRest, Math.max(0.45, seededDist * 1.02));
        seamCompliance = 0.16;
      }
      constraints.push({
        a: fid,
        b: lid,
        restLength: seamRest,
        compliance: seamCompliance,
        isPrimaryPost: false,
        enforceUpwardY: false,
      });
    }
  }

  // 3. Round perimeter closure edge: in multi-round spiral/joined rounds, the last stitch of a round sits
  // immediately adjacent to the first stitch of that round (so the final round doesn't splay open at the seam)!
  // Skip 1-row open-base U-turn pieces (like a 1-row blade/strap) where stitch 0 is on the +Z top base and
  // the last stitch is on the -Z bottom base!
  for (const piece of pieces) {
    if ((piece.multiProngCount ?? 0) < 2) continue;
    for (let pIdx = 0; pIdx < (piece.multiProngCount ?? 0); pIdx++) {
      const byRound = new Map<number, number[]>();
      for (const id of piece.stitchIds) {
        const st = stitches[id];
        if (st.subPartIndex !== pIdx || st.isTurningChain || st.kind === 'magic_ring') continue;
        const arr = byRound.get(st.rowNumber) ?? [];
        arr.push(id);
        byRound.set(st.rowNumber, arr);
      }
      for (const ringIds of byRound.values()) {
        if (ringIds.length >= 4) {
          const firstId = ringIds[0];
          const lastId = ringIds[ringIds.length - 1];
          const dim = STITCH_DIMENSIONS[stitches[lastId].kind];
          constraints.push({
            a: lastId,
            b: firstId,
            restLength: Math.max(0.4, dim.width * 1.05),
            compliance: 0.035,
            isPrimaryPost: false,
            enforceUpwardY: false,
          });
        }
      }
    }
  }

  const rowsByPieceId = new Map<string, typeof pattern.rows>();
  for (const row of pattern.rows) {
    const list = rowsByPieceId.get(row.pieceId) ?? [];
    list.push(row);
    rowsByPieceId.set(row.pieceId, list);
  }

  for (const pRows of rowsByPieceId.values()) {
    if (pRows.length <= 1) continue;
    let prevRingCount = 0;
    for (let rIdx = 0; rIdx < pRows.length; rIdx++) {
      const row = pRows[rIdx];
      if (row.workMode === 'flat_rows' || stitches[row.firstStitchId]?.subPartIndex !== undefined) {
        prevRingCount = 0;
        continue;
      }
      const ringIds: number[] = [];
      for (let id = row.firstStitchId; id <= row.lastStitchId; id++) {
        const st = stitches[id];
        if (!st.isTurningChain && st.kind !== 'magic_ring') {
          ringIds.push(id);
        }
      }
      const isPartialFinishingRow =
        rIdx === pRows.length - 1 &&
        prevRingCount >= 6 &&
        ringIds.length <= Math.floor(prevRingCount * 0.45);
      if (ringIds.length >= 4 && !isPartialFinishingRow) {
        const firstId = ringIds[0];
        const lastId = ringIds[ringIds.length - 1];
        const dim = STITCH_DIMENSIONS[stitches[lastId].kind];
        constraints.push({
          a: lastId,
          b: firstId,
          restLength: Math.max(0.4, dim.width * 1.05),
          compliance: 0.035,
          isPrimaryPost: false,
          enforceUpwardY: false,
        });
      }
      prevRingCount = ringIds.length;
    }
  }

  return constraints;
}

/**
 * Spatial-hash short-range repulsion ($O(N)$) so stitches don't collapse onto one another
 * and hyperbolic surfaces maintain clean non-self-intersecting 3D waves.
 */
function applyShortRangeRepulsion(
  pieceStitchIds: number[],
  pos: Float32Array,
  pinned: Uint8Array,
  minDist: number
): void {
  if (pieceStitchIds.length < 4 || pieceStitchIds.length > 4000) return;

  const cellSize = minDist;
  const grid = new Map<number, number[]>();
  const hashCell = (cx: number, cy: number, cz: number): number =>
    ((cx * 73856093) ^ (cy * 19349663) ^ (cz * 83492791)) | 0;

  for (const id of pieceStitchIds) {
    const cx = Math.floor(pos[id * 3] / cellSize);
    const cy = Math.floor(pos[id * 3 + 1] / cellSize);
    const cz = Math.floor(pos[id * 3 + 2] / cellSize);
    const h = hashCell(cx, cy, cz);
    let bucket = grid.get(h);
    if (!bucket) {
      bucket = [];
      grid.set(h, bucket);
    }
    bucket.push(id);
  }

  const minDistSq = minDist * minDist;

  for (const idA of pieceStitchIds) {
    const ax = pos[idA * 3];
    const ay = pos[idA * 3 + 1];
    const az = pos[idA * 3 + 2];
    const cx = Math.floor(ax / cellSize);
    const cy = Math.floor(ay / cellSize);
    const cz = Math.floor(az / cellSize);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(hashCell(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const idB of bucket) {
            if (idB <= idA + 1) continue; // Skip self and immediate working-yarn neighbor
            const vx = pos[idB * 3] - ax;
            const vy = pos[idB * 3 + 1] - ay;
            const vz = pos[idB * 3 + 2] - az;
            const dSq = vx * vx + vy * vy + vz * vz;
            if (dSq > 1e-6 && dSq < minDistSq) {
              const d = Math.sqrt(dSq);
              const overlap = (minDist - d) * 0.25;
              const nx = vx / d;
              const ny = vy / d;
              const nz = vz / d;
              const wA = pinned[idA] ? 0 : 0.5;
              const wB = pinned[idB] ? 0 : 0.5;
              const wSum = wA + wB;
              if (wSum > 0) {
                const sA = (wA / wSum) * overlap;
                const sB = (wB / wSum) * overlap;
                pos[idA * 3] -= nx * sA;
                pos[idA * 3 + 1] -= ny * sA;
                pos[idA * 3 + 2] -= nz * sA;
                pos[idB * 3] += nx * sB;
                pos[idB * 3 + 1] += ny * sB;
                pos[idB * 3 + 2] += nz * sB;
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Lays out all non-empty pieces separately in a centered XZ grid with Y bottoms aligned to 0.
 */
function layoutExplodedPiecesGrid(pieces: PieceSummary[], pos: Float32Array): void {
  const nonEmpty = pieces.filter((p) => p.stitchIds.length > 0);
  if (nonEmpty.length === 0) return;

  const boxes = nonEmpty.map((piece) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const id of piece.stitchIds) {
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
    return {
      piece,
      minY,
      width: Math.max(1.5, maxX - minX),
      depth: Math.max(1.5, maxZ - minZ),
      cx: (minX + maxX) * 0.5,
      cz: (minZ + maxZ) * 0.5,
    };
  });

  const count = boxes.length;
  const maxCols = count <= 3 ? count : Math.min(4, Math.ceil(Math.sqrt(count)));
  const gapX = 4.0;
  const gapZ = 4.5;

  const maxPieceWidth = Math.max(...boxes.map((b) => b.width));
  const totalArea = boxes.reduce((acc, b) => acc + (b.width + gapX) * (b.depth + gapZ), 0);
  const targetRowWidth = Math.max(maxPieceWidth, Math.sqrt(totalArea) * 1.45);

  const gridRows: (typeof boxes)[] = [];
  let curRow: typeof boxes = [];
  let curRowWidth = 0;
  for (const item of boxes) {
    const nextWidth = curRow.length === 0 ? item.width : curRowWidth + gapX + item.width;
    if (curRow.length >= maxCols || (curRow.length > 0 && nextWidth > targetRowWidth)) {
      gridRows.push(curRow);
      curRow = [item];
      curRowWidth = item.width;
    } else {
      curRow.push(item);
      curRowWidth = nextWidth;
    }
  }
  if (curRow.length > 0) {
    gridRows.push(curRow);
  }

  const rowMetrics = gridRows.map((row) => ({
    row,
    rowWidth:
      row.reduce((sum, item) => sum + item.width, 0) + gapX * Math.max(0, row.length - 1),
    rowDepth: Math.max(...row.map((item) => item.depth)),
  }));

  const totalDepth =
    rowMetrics.reduce((sum, r) => sum + r.rowDepth, 0) + gapZ * Math.max(0, rowMetrics.length - 1);

  let zCursor = -totalDepth * 0.5;
  for (const { row, rowWidth, rowDepth } of rowMetrics) {
    const targetZ = zCursor + rowDepth * 0.5;
    let xCursor = -rowWidth * 0.5;
    for (const item of row) {
      const targetX = xCursor + item.width * 0.5;
      const dx = targetX - item.cx;
      const dy = -item.minY;
      const dz = targetZ - item.cz;
      for (const id of item.piece.stitchIds) {
        pos[id * 3] += dx;
        pos[id * 3 + 1] += dy;
        pos[id * 3 + 2] += dz;
      }
      xCursor += item.width + gapX;
    }
    zCursor += rowDepth + gapZ;
  }
}

/**
 * Applies `@coil`, `@seam`, and `@attach` / `@glue` assembly transforms and constraints!
 */
function applyAssemblyTransforms(
  pattern: CompiledPattern,
  pos: Float32Array,
  pinned: Uint8Array,
  explodedView = false
): DistanceConstraint[] {
  if (explodedView) {
    layoutExplodedPiecesGrid(pattern.pieces, pos);
    return [];
  }
  const extraConstraints: DistanceConstraint[] = [];
  const { pieces, stitches, rows, assemblies, stems } = pattern;
  const handledPieceOffsets = new Set<string>();

  // 1. Handle `@coil` first (e.g., rolling a flat scalloped crochet strip into a 3D Rose!)
  for (const asm of assemblies) {
    if (asm.kind !== 'coil') continue;
    const piece = pieces.find((p) => p.id === asm.pieceId);
    if (!piece || piece.stitchIds.length === 0) continue;
    handledPieceOffsets.add(piece.id);

    // Find X range of the flat strip before coiling
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    for (const id of piece.stitchIds) {
      minX = Math.min(minX, pos[id * 3]);
      maxX = Math.max(maxX, pos[id * 3]);
      minY = Math.min(minY, pos[id * 3 + 1]);
    }
    const spanX = Math.max(1, maxX - minX);

    // Optional stem top anchor
    let stemOrigin: [number, number, number] = [0, 0, 0];
    if (asm.stemId) {
      const stem = stems.find((s) => s.id === asm.stemId);
      if (stem) {
        stemOrigin = evalPolyline(stem.points, 1.0).pos;
      }
    }

    // Map flat (x, y, z) -> cylindrical Archimedes spiral around stemOrigin!
    // Arc length s = x - minX; angle theta(s) grows smoothly as radius increases by pitch per turn!
    for (const id of piece.stitchIds) {
      const s = pos[id * 3] - minX;
      const localH = pos[id * 3 + 1] - minY;
      const localZ = pos[id * 3 + 2];

      // Convert arc-length s along spiral r(theta) = r0 + b*theta -> approximate theta
      const b = asm.pitch / (2 * Math.PI);
      const r0 = Math.max(0.25, asm.innerRadius);
      const theta =
        b > 1e-4
          ? (-r0 + Math.sqrt(r0 * r0 + 2 * b * s)) / b
          : s / r0;
      const rBase = r0 + b * theta;
      // Outer petals flare gently outward near their top edge (`localH`)!
      const petalFlare = localH * (0.12 + 0.32 * (s / spanX));
      const rFinal = rBase + petalFlare + localZ * 0.3;

      pos[id * 3] = stemOrigin[0] + Math.cos(theta) * rFinal;
      pos[id * 3 + 1] = stemOrigin[1] + localH * 0.92 - (s / spanX) * 0.45;
      pos[id * 3 + 2] = stemOrigin[2] + Math.sin(theta) * rFinal;
    }

    // Pin foundation spiral stitches so XPBD keeps the glued spiral base intact while petals relax!
    for (const eid of asm.edgeStitches) {
      pinned[eid] = 1;
    }
  }

  // 2. Apply default offsets/rotations to standalone pieces NOT governed by attach/glue/coil
  const attachedChildren = new Set(
    assemblies
      .filter((a): a is Extract<AssemblyConstraint, { kind: 'attach' | 'glue' }> =>
        a.kind === 'attach' || a.kind === 'glue'
      )
      .map((a) => a.childPiece)
  );

  for (const piece of pieces) {
    if (handledPieceOffsets.has(piece.id) || attachedChildren.has(piece.id)) continue;
    const [ox, oy, oz] = piece.defaultOffset;
    const [rx, ry, rz] = piece.defaultRotation;
    if (ox === 0 && oy === 0 && oz === 0 && rx === 0 && ry === 0 && rz === 0) continue;

    for (const id of piece.stitchIds) {
      const rot = rotateEuler([pos[id * 3], pos[id * 3 + 1], pos[id * 3 + 2]], [rx, ry, rz]);
      pos[id * 3] = rot[0] + ox;
      pos[id * 3 + 1] = rot[1] + oy;
      pos[id * 3 + 2] = rot[2] + oz;
    }
    handledPieceOffsets.add(piece.id);
  }

  // 3. Handle `@attach` and `@glue` (onto host surface round/stitches OR onto a floral wire `@stem`!)
  for (const asm of assemblies) {
    if (asm.kind !== 'attach' && asm.kind !== 'glue') continue;
    const child = pieces.find((p) => p.id === asm.childPiece);
    if (!child || child.stitchIds.length === 0) continue;

    // Compute child base centroid (from `childStitches` or first stitch)
    const anchorIds = asm.childStitches.length > 0 ? asm.childStitches : [child.stitchIds[0]];
    let cbx = 0;
    let cby = 0;
    let cbz = 0;
    for (const cid of anchorIds) {
      cbx += pos[cid * 3];
      cby += pos[cid * 3 + 1];
      cbz += pos[cid * 3 + 2];
    }
    cbx /= anchorIds.length;
    cby /= anchorIds.length;
    cbz /= anchorIds.length;

    const hostTarget = asm.hostTarget;
    if (hostTarget.kind === 'stem') {
      const stem = stems.find((s) => s.id === hostTarget.stemId);
      if (!stem) continue;
      const { pos: stemPt } = evalPolyline(stem.points, hostTarget.t);
      const yaw = hostTarget.angleRad;
      const tilt = hostTarget.tiltRad ?? 0.5;

      for (const id of child.stitchIds) {
        const lx = pos[id * 3] - cbx;
        const ly = pos[id * 3 + 1] - cby;
        const lz = pos[id * 3 + 2] - cbz;
        const rotated = rotateEuler([lx, ly, lz], [tilt, yaw, 0]);
        pos[id * 3] = stemPt[0] + rotated[0];
        pos[id * 3 + 1] = stemPt[1] + rotated[1];
        pos[id * 3 + 2] = stemPt[2] + rotated[2];
      }
      for (const cid of anchorIds) pinned[cid] = 1;
    } else {
      // Surface attachment onto `hostPiece` at `(round, startStitch..endStitch)`!
      const targetSpec = hostTarget;
      const host = pieces.find((p) => p.id === targetSpec.hostPiece);
      if (!host || host.stitchIds.length === 0) continue;

      // Host centroid (to determine outward surface normal!)
      let hcx = 0;
      let hcy = 0;
      let hcz = 0;
      for (const hid of host.stitchIds) {
        hcx += pos[hid * 3];
        hcy += pos[hid * 3 + 1];
        hcz += pos[hid * 3 + 2];
      }
      hcx /= host.stitchIds.length;
      hcy /= host.stitchIds.length;
      hcz /= host.stitchIds.length;

      const hostRow =
        rows.find((r) => r.pieceId === host.id && r.rowNumber === targetSpec.round) ??
        rows.filter((r) => r.pieceId === host.id)[
          Math.min(
            Math.max(0, targetSpec.round - 1),
            rows.filter((r) => r.pieceId === host.id).length - 1
          )
        ];

      if (!hostRow) continue;
      const rowSts: number[] = [];
      for (let id = hostRow.firstStitchId; id <= hostRow.lastStitchId; id++) {
        if (stitches[id].pieceId === host.id && !stitches[id].isTurningChain) {
          rowSts.push(id);
        }
      }
      if (rowSts.length === 0) continue;

      const hostTargets: number[] = [];
      for (let k = targetSpec.startStitch; k <= targetSpec.endStitch; k++) {
        hostTargets.push(rowSts[((k % rowSts.length) + rowSts.length) % rowSts.length]);
      }

      let tx = 0;
      let ty = 0;
      let tz = 0;
      for (const hid of hostTargets) {
        tx += pos[hid * 3];
        ty += pos[hid * 3 + 1];
        tz += pos[hid * 3 + 2];
      }
      tx /= hostTargets.length;
      ty /= hostTargets.length;
      tz /= hostTargets.length;

      // Outward normal from host center through target patch
      let nx = tx - hcx;
      let ny = ty - hcy;
      let nz = tz - hcz;
      if (host.workMode === 'flat_rows') {
        nx = 0;
        ny = 0;
        nz = 1;
      }
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      // Determine child internal growth axis (from child base centroid to child overall centroid)
      let cgx = 0;
      let cgy = 0;
      let cgz = 0;
      for (const cid of child.stitchIds) {
        cgx += pos[cid * 3];
        cgy += pos[cid * 3 + 1];
        cgz += pos[cid * 3 + 2];
      }
      cgx = cgx / child.stitchIds.length - cbx;
      cgy = cgy / child.stitchIds.length - cby;
      cgz = cgz / child.stitchIds.length - cbz;
      const cgLen = Math.hypot(cgx, cgy, cgz);

      // Align child growth axis (+Y or +Z) with outward normal `(nx, ny, nz)` using Rodrigues' rotation!
      const srcAxis: [number, number, number] =
        cgLen > 0.25 ? [cgx / cgLen, cgy / cgLen, cgz / cgLen] : [0, 0, 1];
      const offsetDist = targetSpec.offsetNormal ?? 0.25;

      for (const id of child.stitchIds) {
        const lx = pos[id * 3] - cbx;
        const ly = pos[id * 3 + 1] - cby;
        const lz = pos[id * 3 + 2] - cbz;
        const aligned = rotateVectorAToB([lx, ly, lz], srcAxis, [nx, ny, nz]);
        pos[id * 3] = tx + nx * offsetDist + aligned[0];
        pos[id * 3 + 1] = ty + ny * offsetDist + aligned[1];
        pos[id * 3 + 2] = tz + nz * offsetDist + aligned[2];
      }

      // Add soft attachment springs between child anchor stitches and host target stitches!
      for (let m = 0; m < anchorIds.length; m++) {
        const hTarget = hostTargets[m % hostTargets.length];
        extraConstraints.push({
          a: anchorIds[m],
          b: hTarget,
          restLength: Math.max(0.2, Math.abs(offsetDist) + 0.25),
          compliance: 0.02,
          isPrimaryPost: false,
          enforceUpwardY: false,
        });
      }
    }
  }

  // 4. Handle `@seam` (zipping two stitch ranges together!)
  for (const asm of assemblies) {
    if (asm.kind !== 'seam') continue;
    const pA = pieces.find((p) => p.id === asm.pieceA);
    const pB = pieces.find((p) => p.id === asm.pieceB);
    if (!pA || !pB) continue;
    const count = Math.min(asm.stitchesA.length, asm.stitchesB.length);
    for (let k = 0; k < count; k++) {
      const idA = pA.stitchIds[asm.stitchesA[k]];
      const idB = pB.stitchIds[asm.stitchesB[k]];
      if (idA !== undefined && idB !== undefined) {
        extraConstraints.push({
          a: idA,
          b: idB,
          restLength: 0.35,
          compliance: 0.01,
          isPrimaryPost: false,
          enforceUpwardY: false,
        });
      }
    }
  }

  return extraConstraints;
}

function rotateVectorAToB(
  v: [number, number, number],
  a: [number, number, number],
  b: [number, number, number]
): [number, number, number] {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (dot > 0.9995) return v;
  if (dot < -0.9995) {
    // 180-degree flip around an orthogonal axis
    const ortho: [number, number, number] =
      Math.abs(a[0]) < 0.9 ? [0, -a[2], a[1]] : [-a[2], 0, a[0]];
    const oLen = Math.hypot(ortho[0], ortho[1], ortho[2]) || 1;
    const ux = ortho[0] / oLen;
    const uy = ortho[1] / oLen;
    const uz = ortho[2] / oLen;
    const uDotV = ux * v[0] + uy * v[1] + uz * v[2];
    return [2 * ux * uDotV - v[0], 2 * uy * uDotV - v[1], 2 * uz * uDotV - v[2]];
  }
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  const cDotV = cx * v[0] + cy * v[1] + cz * v[2];
  const factor = 1 / (1 + dot);
  const kvx = cy * v[2] - cz * v[1];
  const kvy = cz * v[0] - cx * v[2];
  const kvz = cx * v[1] - cy * v[0];
  return [
    v[0] + kvx + cx * cDotV * factor - v[0] * (cx * cx + cy * cy + cz * cz) * factor,
    v[1] + kvy + cy * cDotV * factor - v[1] * (cx * cx + cy * cy + cz * cz) * factor,
    v[2] + kvz + cz * cDotV * factor - v[2] * (cx * cx + cy * cy + cz * cz) * factor,
  ];
}

export function solveStitchGeometry(
  pattern: CompiledPattern,
  options: SolveOptions = {}
): SolvedGeometry {
  const explodedView = Boolean(options.explodedView);
  const n = pattern.stitches.length;
  const positions = new Float32Array(n * 3);
  const tangents = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const stress = new Float32Array(n);
  stress.fill(1.0);

  if (n === 0) {
    return { positions, tangents, normals, stress };
  }

  const pinned = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (pattern.stitches[i].kind === 'magic_ring') {
      pinned[i] = 1;
    }
  }

  // Step 1: Constructive row-by-row geometric seeding
  seedInitialPositions(pattern, positions, explodedView);

  // Step 2: Build base XPBD constraints & run local per-piece pre-relaxation
  const baseConstraints = buildDistanceConstraints(pattern, positions, explodedView);
  const iterations = options.iterations ?? 28;
  const dtSub = 1 / 60;

  for (let iter = 0; iter < Math.floor(iterations * 0.65); iter++) {
    projectDistanceConstraints(baseConstraints, positions, pinned, dtSub);

    // Optional gentle stuffing inflation for closed 3D amigurumi pieces
    for (const piece of pattern.pieces) {
      const isStuffed =
        options.stuffingOverride !== null && options.stuffingOverride !== undefined
          ? options.stuffingOverride && piece.workMode !== 'flat_rows'
          : piece.stuffed;
      if (isStuffed && piece.stitchIds.length >= 12) {
        applyGentleStuffingInflation(piece.stitchIds, positions, pinned, 0.012);
      }
      if (iter % 4 === 3) {
        applyShortRangeRepulsion(piece.stitchIds, positions, pinned, 0.68);
      }
    }
  }

  // Step 3: Apply multi-piece / `@coil` / `@glue` / `@attach` / `@seam` assembly transforms
  const assemblyConstraints = applyAssemblyTransforms(pattern, positions, pinned, explodedView);
  const allConstraints =
    assemblyConstraints.length > 0
      ? [...baseConstraints, ...assemblyConstraints]
      : baseConstraints;

  const postIterations = Math.max(8, Math.ceil(iterations * 0.35));
  for (let iter = 0; iter < postIterations; iter++) {
    projectDistanceConstraints(allConstraints, positions, pinned, dtSub);
    if (iter % 4 === 3) {
      for (const piece of pattern.pieces) {
        applyShortRangeRepulsion(piece.stitchIds, positions, pinned, 0.65);
      }
    }
  }

  // Step 4: Compute orthonormal stitch frames (Tangents & Surface Normals) + Tension Stress
  computeFramesAndStress(pattern, allConstraints, positions, tangents, normals, stress);

  return { positions, tangents, normals, stress };
}

function projectDistanceConstraints(
  constraints: DistanceConstraint[],
  pos: Float32Array,
  pinned: Uint8Array,
  dt: number
): void {
  const dtSq = dt * dt;
  for (let i = 0; i < constraints.length; i++) {
    const c = constraints[i];
    const ia = c.a * 3;
    const ib = c.b * 3;
    const dx = pos[ib] - pos[ia];
    const dy = pos[ib + 1] - pos[ia + 1];
    const dz = pos[ib + 2] - pos[ia + 2];
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-6) continue;

    const wA = pinned[c.a] ? 0 : 1;
    const wB = pinned[c.b] ? 0 : 1;
    const wSum = wA + wB;
    if (wSum === 0) continue;

    const alpha = c.compliance / dtSq;
    const err = d - c.restLength;
    const lambda = -err / (wSum + alpha);
    const corr = lambda / d;

    if (wA > 0) {
      pos[ia] -= dx * corr * wA;
      pos[ia + 1] -= dy * corr * wA;
      pos[ia + 2] -= dz * corr * wA;
    }
    if (wB > 0) {
      pos[ib] += dx * corr * wB;
      pos[ib + 1] += dy * corr * wB;
      pos[ib + 2] += dz * corr * wB;
    }

    // Enforce upward vertical growth on primary post links so later rounds never invert below parent rounds!
    if (c.enforceUpwardY && pos[ib + 1] < pos[ia + 1] + 0.25) {
      const deficit = 0.28 - (pos[ib + 1] - pos[ia + 1]);
      if (deficit > 0) {
        if (wA > 0 && wB > 0) {
          pos[ia + 1] -= deficit * 0.35;
          pos[ib + 1] += deficit * 0.65;
        } else if (wB > 0) {
          pos[ib + 1] += deficit;
        }
      }
    }
  }
}

function applyGentleStuffingInflation(
  stitchIds: number[],
  pos: Float32Array,
  pinned: Uint8Array,
  strength: number
): void {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const id of stitchIds) {
    cx += pos[id * 3];
    cy += pos[id * 3 + 1];
    cz += pos[id * 3 + 2];
  }
  const inv = 1 / stitchIds.length;
  cx *= inv;
  cy *= inv;
  cz *= inv;

  for (const id of stitchIds) {
    if (pinned[id]) continue;
    const dx = pos[id * 3] - cx;
    const dy = pos[id * 3 + 1] - cy;
    const dz = pos[id * 3 + 2] - cz;
    const d = Math.hypot(dx, dy, dz) || 1;
    pos[id * 3] += (dx / d) * strength;
    pos[id * 3 + 1] += (dy / d) * strength * 0.55;
    pos[id * 3 + 2] += (dz / d) * strength;
  }
}

function computeFramesAndStress(
  pattern: CompiledPattern,
  constraints: DistanceConstraint[],
  pos: Float32Array,
  tangents: Float32Array,
  normals: Float32Array,
  stress: Float32Array
): void {
  const { stitches, pieces } = pattern;

  // Map piece centroids for fallback outward normal orientation on round pieces
  const pieceCenters = new Map<string, [number, number, number]>();
  for (const p of pieces) {
    if (p.stitchIds.length === 0) continue;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const id of p.stitchIds) {
      cx += pos[id * 3];
      cy += pos[id * 3 + 1];
      cz += pos[id * 3 + 2];
    }
    pieceCenters.set(p.id, [
      cx / p.stitchIds.length,
      cy / p.stitchIds.length,
      cz / p.stitchIds.length,
    ]);
  }

  for (let i = 0; i < stitches.length; i++) {
    const st = stitches[i];
    const ix = i * 3;

    // Working-yarn tangent T
    let tx = 1;
    let ty = 0;
    let tz = 0;
    const prevId = st.prevStitchId;
    const nextSt = stitches[i + 1]?.pieceId === st.pieceId ? stitches[i + 1] : null;

    if (prevId !== null && stitches[prevId]?.pieceId === st.pieceId && nextSt) {
      tx = pos[nextSt.id * 3] - pos[prevId * 3];
      ty = pos[nextSt.id * 3 + 1] - pos[prevId * 3 + 1];
      tz = pos[nextSt.id * 3 + 2] - pos[prevId * 3 + 2];
    } else if (prevId !== null && stitches[prevId]?.pieceId === st.pieceId) {
      tx = pos[ix] - pos[prevId * 3];
      ty = pos[ix + 1] - pos[prevId * 3 + 1];
      tz = pos[ix + 2] - pos[prevId * 3 + 2];
    } else if (nextSt) {
      tx = pos[nextSt.id * 3] - pos[ix];
      ty = pos[nextSt.id * 3 + 1] - pos[ix + 1];
      tz = pos[nextSt.id * 3 + 2] - pos[ix + 2];
    }
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;
    tangents[ix] = tx;
    tangents[ix + 1] = ty;
    tangents[ix + 2] = tz;

    // Growth vector B (from parent anchor -> stitch)
    let bx = 0;
    let by = 1;
    let bz = 0;
    if (st.anchors.length > 0) {
      const aid = st.anchors[0].targetStitchId;
      bx = pos[ix] - pos[aid * 3];
      by = pos[ix + 1] - pos[aid * 3 + 1];
      bz = pos[ix + 2] - pos[aid * 3 + 2];
      const bLen = Math.hypot(bx, by, bz);
      if (bLen > 1e-4) {
        bx /= bLen;
        by /= bLen;
        bz /= bLen;
      }
    }

    // Surface normal N = T x B (flipped on WS so Front Loop vs Back Loop matches the hook holder's view!)
    let nx = ty * bz - tz * by;
    let ny = tz * bx - tx * bz;
    let nz = tx * by - ty * bx;
    const nLen = Math.hypot(nx, ny, nz);

    if (nLen > 1e-4) {
      const sign = st.isRightSide ? 1 : -1;
      nx = (nx / nLen) * sign;
      ny = (ny / nLen) * sign;
      nz = (nz / nLen) * sign;
    } else {
      const pc = pieceCenters.get(st.pieceId) ?? [0, 0, 0];
      const rx = pos[ix] - pc[0];
      const rz = pos[ix + 2] - pc[2];
      const rLen = Math.hypot(rx, rz);
      if (rLen > 1e-3) {
        nx = rx / rLen;
        ny = 0;
        nz = rz / rLen;
      } else {
        nx = 0;
        ny = 0;
        nz = st.isRightSide ? 1 : -1;
      }
    }

    normals[ix] = nx;
    normals[ix + 1] = ny;
    normals[ix + 2] = nz;
  }

  // Stress ratio per stitch (max deviation across its connected edges)
  const counts = new Uint16Array(stitches.length);
  const accum = new Float32Array(stitches.length);
  for (const c of constraints) {
    const dx = pos[c.b * 3] - pos[c.a * 3];
    const dy = pos[c.b * 3 + 1] - pos[c.a * 3 + 1];
    const dz = pos[c.b * 3 + 2] - pos[c.a * 3 + 2];
    const actual = Math.hypot(dx, dy, dz);
    const ratio = actual / Math.max(0.15, c.restLength);
    accum[c.b] += ratio;
    counts[c.b]++;
  }
  for (let i = 0; i < stitches.length; i++) {
    if (counts[i] > 0) {
      stress[i] = accum[i] / counts[i];
    }
  }
}
