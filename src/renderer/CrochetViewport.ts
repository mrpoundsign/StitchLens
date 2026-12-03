import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  AttachmentSite,
  CompiledPattern,
  SolvedGeometry,
  StitchNode,
} from '../core/model/types';
import {
  buildDiagramData,
  buildPlushYarnData,
  ColorSchemeMode,
  computeScopeStepRange,
  findNearestStitchId,
  getAttachmentSiteWorldPos,
  getSolvedVec3,
  RenderViewMode,
  STITCH_TYPE_COLORS,
  STITCH_TYPE_EXTRA_COLORS,
  ViewportSettings,
} from './viewportGeometry';

export type { ColorSchemeMode, RenderViewMode, ViewportSettings };
export { STITCH_TYPE_COLORS, STITCH_TYPE_EXTRA_COLORS };

function createTwistedYarnBumpTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 128, 128);
    // Diagonal 3-ply yarn twist ridges + subtle fiber noise
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const ply = Math.sin(((x * 2 + y * 3.5) / 128) * Math.PI * 6);
        const micro = Math.sin(x * 0.9 - y * 0.7) * 0.25;
        const val = Math.max(0, Math.min(255, Math.round(128 + ply * 68 + micro * 35)));
        ctx.fillStyle = `rgb(${val},${val},${val})`;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 2);
  return tex;
}

export class CrochetViewport {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private resizeObserver: ResizeObserver;
  private animFrameId = 0;
  private clock = new THREE.Clock();

  private rootGroup = new THREE.Group();
  private solidGroup = new THREE.Group();
  private ghostGroup = new THREE.Group();
  private highlightGroup = new THREE.Group();
  private stemGroup = new THREE.Group();
  private labelGroup = new THREE.Group();
  private gridHelper: THREE.GridHelper;

  private yarnBumpMap: THREE.CanvasTexture;
  private pickableStitchMap = new Map<THREE.Object3D, number>();
  private pickablePieceMap = new Map<THREE.Object3D, string>();
  private raycaster = new THREE.Raycaster();
  private pointerDownPos = new THREE.Vector2();

  private currentPattern: CompiledPattern | null = null;
  private currentGeometry: SolvedGeometry | null = null;
  private settings: ViewportSettings;
  private onSelectStitch?: (stitchId: number) => void;
  private onSelectPiece?: (pieceId: string) => void;

  private targetRingMeshes: THREE.Mesh[] = [];
  private hookIndicatorGroup: THREE.Group | null = null;
  private desiredCameraTarget: THREE.Vector3 | null = null;

  constructor(
    container: HTMLElement,
    initialSettings: ViewportSettings,
    onSelectStitch?: (stitchId: number) => void,
    onSelectPiece?: (pieceId: string) => void
  ) {
    this.container = container;
    this.settings = { ...initialSettings };
    this.onSelectStitch = onSelectStitch;
    this.onSelectPiece = onSelectPiece;

    this.scene = new THREE.Scene();
    this.updateThemeColors(initialSettings.isDarkTheme);

    const w = Math.max(200, container.clientWidth);
    const h = Math.max(200, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 400);
    this.camera.position.set(0, 7, 22);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 2.5;
    this.controls.maxDistance = 120;
    this.controls.zoomToCursor = true;

    // Warm studio 3-point + hemisphere lighting so yarn strands have crisp readable depth
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x334155, 1.15);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(14, 22, 18);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.65);
    rimLight.position.set(-16, 10, -14);
    this.scene.add(rimLight);

    const bottomFill = new THREE.DirectionalLight(0xfde68a, 0.35);
    bottomFill.position.set(0, -15, 8);
    this.scene.add(bottomFill);

    this.gridHelper = new THREE.GridHelper(36, 36, 0x334155, 0x1e293b);
    this.gridHelper.position.y = -1.2;
    (this.gridHelper.material as THREE.Material).transparent = true;
    (this.gridHelper.material as THREE.Material).opacity = 0.35;
    this.scene.add(this.gridHelper);

    this.rootGroup.add(this.stemGroup);
    this.rootGroup.add(this.solidGroup);
    this.rootGroup.add(this.ghostGroup);
    this.rootGroup.add(this.highlightGroup);
    this.rootGroup.add(this.labelGroup);
    this.scene.add(this.rootGroup);

    this.yarnBumpMap = createTwistedYarnBumpTexture();

    // Pointer click picking
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.animate();
  }

  public dispose(): void {
    cancelAnimationFrame(this.animFrameId);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.clearGroup(this.solidGroup);
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.highlightGroup);
    this.clearGroup(this.stemGroup);
    this.clearGroup(this.labelGroup);
    this.yarnBumpMap.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }

  public setData(
    pattern: CompiledPattern,
    geometry: SolvedGeometry,
    settings: ViewportSettings,
    autoFit = false
  ): void {
    this.currentPattern = pattern;
    this.currentGeometry = geometry;
    this.settings = { ...settings };
    this.updateThemeColors(settings.isDarkTheme);
    this.rebuildScene();
    if (autoFit) {
      this.fitCameraToVisible();
    }
  }

  public updateSettings(next: ViewportSettings): void {
    const prev = this.settings;
    this.settings = { ...next };

    if (prev.isDarkTheme !== next.isDarkTheme) {
      this.updateThemeColors(next.isDarkTheme);
    }

    const needsFullRebuild =
      prev.viewMode !== next.viewMode ||
      prev.colorMode !== next.colorMode ||
      prev.leftHanded !== next.leftHanded ||
      prev.soloPieceId !== next.soloPieceId ||
      prev.showGhostFuture !== next.showGhostFuture ||
      prev.currentStep !== next.currentStep ||
      prev.isDarkTheme !== next.isDarkTheme ||
      (prev.showPieceLabels ?? true) !== (next.showPieceLabels ?? true) ||
      (prev.explodedView ?? false) !== (next.explodedView ?? false);

    if (needsFullRebuild && this.currentPattern && this.currentGeometry) {
      this.rebuildScene();
    }

    if (prev.soloPieceId !== next.soloPieceId) {
      this.fitCameraToVisible();
    }
  }

  public fitCameraToVisible(): void {
    if (!this.currentPattern || !this.currentGeometry || this.currentPattern.stitches.length === 0) {
      return;
    }
    const box = new THREE.Box3();
    let count = 0;
    for (const st of this.currentPattern.stitches) {
      if (this.settings.soloPieceId && st.pieceId !== this.settings.soloPieceId) continue;
      const p = this.getVec3(this.currentGeometry.positions, st.id);
      box.expandByPoint(p);
      count++;
    }
    if (count === 0) return;

    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const maxDim = Math.max(4, size.x, size.y, size.z);
    const dist = maxDim * 1.9;
    const framedTarget = new THREE.Vector3(center.x, center.y + size.y * 0.04, center.z);

    this.controls.maxDistance = Math.max(120, dist * 2.5);
    if (dist * 6 > this.camera.far) {
      this.camera.far = dist * 6;
      this.camera.updateProjectionMatrix();
    }
    this.controls.target.copy(framedTarget);
    this.desiredCameraTarget = null;
    this.camera.position.set(
      framedTarget.x + dist * 0.28,
      framedTarget.y + dist * 0.35,
      framedTarget.z + dist
    );
    this.controls.update();

    this.gridHelper.position.y = box.min.y - 0.8;
  }

  private updateThemeColors(isDark: boolean): void {
    this.scene.background = new THREE.Color(isDark ? 0x0b1120 : 0xf1f5f9);
    if (this.gridHelper) {
      const mat = this.gridHelper.material as THREE.LineBasicMaterial;
      mat.color.setHex(isDark ? 0x334155 : 0xcbd5e1);
    }
  }

  private handleResize(): void {
    const w = Math.max(100, this.container.clientWidth);
    const h = Math.max(100, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private handlePointerDown = (e: PointerEvent): void => {
    this.pointerDownPos.set(e.clientX, e.clientY);
  };

  private handlePointerUp = (e: PointerEvent): void => {
    const moveDist = Math.hypot(
      e.clientX - this.pointerDownPos.x,
      e.clientY - this.pointerDownPos.y
    );
    if (moveDist > 5) return; // Ignore orbit drags

    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    // 1. Check floating 3D piece markers first when viewing All Pieces
    if (this.onSelectPiece && this.pickablePieceMap.size > 0) {
      const labelHits = this.raycaster.intersectObjects(this.labelGroup.children, true);
      for (const hit of labelHits) {
        const pieceId = this.pickablePieceMap.get(hit.object);
        if (pieceId) {
          this.onSelectPiece(pieceId);
          return;
        }
      }
    }

    // 2. Check individual stitch meshes (or nearest stitch on a merged color-batch mesh / ghost future mesh)
    if (!this.onSelectStitch) return;
    const hits = this.raycaster.intersectObjects(this.solidGroup.children, true);
    if (hits.length > 0) {
      const firstHit = hits[0];
      const directStId = this.pickableStitchMap.get(firstHit.object);
      if (directStId !== undefined) {
        this.onSelectStitch(directStId);
        return;
      }
      if (this.currentPattern && this.currentGeometry) {
        const maxStep = Math.max(
          0,
          Math.min(this.currentPattern.stitches.length - 1, this.settings.currentStep)
        );
        const bestId = findNearestStitchId(
          this.currentPattern,
          this.currentGeometry,
          firstHit.point,
          0,
          maxStep,
          this.settings.soloPieceId,
          this.settings.leftHanded
        );
        if (bestId >= 0) {
          this.onSelectStitch(bestId);
        }
      }
      return;
    }

    // 3. Fall back to ghosted future stitches so clicking a ghosted area advances the slider forward
    if (
      this.settings.showGhostFuture &&
      this.ghostGroup.children.length > 0 &&
      this.currentPattern &&
      this.currentGeometry
    ) {
      const prevLineThreshold = this.raycaster.params.Line.threshold;
      const prevPointsThreshold = this.raycaster.params.Points.threshold;
      this.raycaster.params.Line.threshold = 0.45;
      this.raycaster.params.Points.threshold = 0.45;
      const ghostHits = this.raycaster.intersectObjects(this.ghostGroup.children, true);
      this.raycaster.params.Line.threshold = prevLineThreshold;
      this.raycaster.params.Points.threshold = prevPointsThreshold;

      if (ghostHits.length > 0) {
        const maxStep = Math.max(
          0,
          Math.min(this.currentPattern.stitches.length - 1, this.settings.currentStep)
        );
        const bestGhostId = findNearestStitchId(
          this.currentPattern,
          this.currentGeometry,
          ghostHits[0].point,
          maxStep + 1,
          this.currentPattern.stitches.length - 1,
          this.settings.soloPieceId,
          this.settings.leftHanded
        );
        if (bestGhostId >= 0) {
          this.onSelectStitch(bestGhostId);
        }
      }
    }
  };

  private animate = (): void => {
    this.animFrameId = requestAnimationFrame(this.animate);
    const t = this.clock.getElapsedTime();

    // Gentle pulse on target insertion ring(s) & bob on hook indicator
    for (let i = 0; i < this.targetRingMeshes.length; i++) {
      const pulse = 1 + Math.sin(t * 5.5 + i) * 0.14;
      this.targetRingMeshes[i].scale.setScalar(pulse);
    }
    if (this.hookIndicatorGroup) {
      this.hookIndicatorGroup.position.y += Math.sin(t * 4.5) * 0.0025;
    }

    if (this.desiredCameraTarget) {
      this.controls.target.lerp(this.desiredCameraTarget, 0.12);
      if (this.controls.target.distanceTo(this.desiredCameraTarget) < 0.02) {
        this.desiredCameraTarget = null;
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const obj = group.children.pop()!;
      obj.traverse((child) => {
        if ((child as THREE.Mesh).geometry) {
          (child as THREE.Mesh).geometry.dispose();
        }
        const mat = (child as THREE.Mesh | THREE.Sprite).material;
        const disposeMat = (m: THREE.Material) => {
          const spriteMat = m as THREE.SpriteMaterial;
          if (spriteMat.map && spriteMat.map !== this.yarnBumpMap) {
            spriteMat.map.dispose();
          }
          m.dispose();
        };
        if (Array.isArray(mat)) {
          mat.forEach(disposeMat);
        } else if (mat) {
          disposeMat(mat);
        }
      });
    }
  }

  private getVec3(arr: Float32Array, id: number): THREE.Vector3 {
    return getSolvedVec3(arr, id, this.settings.leftHanded);
  }

  private getAttachmentSiteWorldPos(targetId: number, site: AttachmentSite): THREE.Vector3 {
    return getAttachmentSiteWorldPos(
      this.currentPattern,
      this.currentGeometry,
      targetId,
      site,
      this.settings.leftHanded
    );
  }

  private rebuildScene(): void {
    this.clearGroup(this.solidGroup);
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.highlightGroup);
    this.clearGroup(this.stemGroup);
    this.clearGroup(this.labelGroup);
    this.pickableStitchMap.clear();
    this.pickablePieceMap.clear();
    this.targetRingMeshes = [];
    this.hookIndicatorGroup = null;

    const pattern = this.currentPattern;
    const geom = this.currentGeometry;
    if (!pattern || !geom || pattern.stitches.length === 0) return;

    // 1. Render any floral wire stems (unless soloing an unrelated piece or viewing exploded layout)
    if (!this.settings.soloPieceId && !this.settings.explodedView) {
      for (const stem of pattern.stems) {
        if (stem.points.length < 2) continue;
        const mirrorSign = this.settings.leftHanded ? -1 : 1;
        const curvePts = stem.points.map(
          (p) => new THREE.Vector3(p[0] * mirrorSign, p[1], p[2])
        );
        const curve = new THREE.CatmullRomCurve3(curvePts);
        const tubeGeo = new THREE.TubeGeometry(curve, 32, stem.radius, 10, false);
        const mat = new THREE.MeshStandardMaterial({
          color: stem.colorHex,
          roughness: 0.75,
          bumpMap: this.yarnBumpMap,
          bumpScale: 0.03,
        });
        this.stemGroup.add(new THREE.Mesh(tubeGeo, mat));
      }
    }

    const { maxStep, isScrubbingMidPattern } = computeScopeStepRange(pattern, this.settings);

    if (this.settings.viewMode === 'yarn') {
      this.buildPlushYarnScene(pattern, geom, maxStep, isScrubbingMidPattern);
    } else {
      this.buildDiagramScene(pattern, geom, maxStep);
    }

    // 2. When viewing All Pieces on a multi-piece pattern, render floating 3D piece markers with stitch counts!
    if (!this.settings.soloPieceId && pattern.pieces.length > 1) {
      this.buildPieceMarkers(pattern, geom);
    }

    // 3. Build Active Stitch Halo + Target Parent Loop Ring(s) + 3D Hook Vector when scrubbing mid-pattern!
    const activeStitch = pattern.stitches[maxStep];
    if (
      isScrubbingMidPattern &&
      activeStitch &&
      (!this.settings.soloPieceId || activeStitch.pieceId === this.settings.soloPieceId)
    ) {
      this.buildActiveStitchSpotlight(activeStitch, geom);
      if (this.settings.autoFollowHook) {
        this.desiredCameraTarget = this.getVec3(geom.positions, activeStitch.id);
      }
    }
  }

  private buildPlushYarnScene(
    pattern: CompiledPattern,
    geom: SolvedGeometry,
    maxStep: number,
    isScrubbingMidPattern: boolean
  ): void {
    const { batches, ghostLineVertices, ghostPoints } = buildPlushYarnData(
      pattern,
      geom,
      this.settings,
      maxStep,
      isScrubbingMidPattern
    );

    for (const batch of batches) {
      const mat = new THREE.MeshStandardMaterial({
        color: batch.color,
        emissive: batch.isCurrent
          ? batch.color.clone().multiplyScalar(0.38)
          : new THREE.Color(0x000000),
        roughness: 0.84,
        metalness: 0.02,
        bumpMap: this.yarnBumpMap,
        bumpScale: 0.055,
      });
      this.solidGroup.add(new THREE.Mesh(batch.geometry, mat));
    }

    if (ghostLineVertices.length > 0) {
      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(ghostLineVertices, 3));
      const lineMat = new THREE.LineBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.18,
      });
      this.ghostGroup.add(new THREE.LineSegments(lineGeo, lineMat));
    }

    if (ghostPoints.length > 0) {
      const dotGeo = new THREE.BufferGeometry().setFromPoints(ghostPoints);
      const dotMat = new THREE.PointsMaterial({
        color: 0x94a3b8,
        size: 0.18,
        transparent: true,
        opacity: 0.25,
      });
      this.ghostGroup.add(new THREE.Points(dotGeo, dotMat));
    }
  }

  private buildDiagramScene(
    pattern: CompiledPattern,
    geom: SolvedGeometry,
    maxStep: number
  ): void {
    const { batches, workingPaths, ghostLineVertices } = buildDiagramData(
      pattern,
      geom,
      this.settings,
      maxStep
    );

    for (const pathPoints of workingPaths) {
      const pathGeo = new THREE.BufferGeometry().setFromPoints(pathPoints);
      const pathMat = new THREE.LineBasicMaterial({
        color: this.settings.isDarkTheme ? 0x64748b : 0x475569,
        transparent: true,
        opacity: 0.65,
      });
      this.solidGroup.add(new THREE.Line(pathGeo, pathMat));
    }

    for (const batch of batches) {
      const mat = new THREE.MeshStandardMaterial({
        color: batch.color,
        roughness: 0.48,
      });
      this.solidGroup.add(new THREE.Mesh(batch.geometry, mat));
    }

    if (ghostLineVertices.length > 0) {
      const gGeo = new THREE.BufferGeometry();
      gGeo.setAttribute('position', new THREE.Float32BufferAttribute(ghostLineVertices, 3));
      const gMat = new THREE.LineBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.15,
      });
      this.ghostGroup.add(new THREE.LineSegments(gGeo, gMat));
    }
  }

  private buildPieceMarkers(pattern: CompiledPattern, geom: SolvedGeometry): void {
    if (this.settings.showPieceLabels === false) {
      return;
    }
    const isDark = this.settings.isDarkTheme;
    for (const piece of pattern.pieces) {
      if (piece.stitchIds.length === 0) continue;

      const box = new THREE.Box3();
      for (const stId of piece.stitchIds) {
        box.expandByPoint(this.getVec3(geom.positions, stId));
      }
      const center = new THREE.Vector3();
      box.getCenter(center);

      const firstSt = pattern.stitches[piece.stitchIds[0]];
      const dotColor = firstSt?.colorHex ?? '#38bdf8';
      const titleText = piece.name;
      const countText = `${piece.stitchIds.length} sts`;

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const fontTitle = '600 20px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
      const fontCount = '600 17px "JetBrains Mono", Consolas, monospace';

      let wTitle = titleText.length * 12;
      let wCount = countText.length * 10;
      if (ctx) {
        ctx.font = fontTitle;
        wTitle = ctx.measureText(titleText).width;
        ctx.font = fontCount;
        wCount = ctx.measureText(countText).width;
      }

      const padX = 18;
      const dotSpace = 22;
      const gap = 12;
      const pillW = Math.ceil(padX * 2 + dotSpace + wTitle + gap + wCount + 18);
      const pillH = 44;
      canvas.width = pillW;
      canvas.height = pillH;

      if (ctx) {
        // Outer rounded pill background
        const r = 22;
        ctx.beginPath();
        ctx.roundRect(2, 2, pillW - 4, pillH - 4, r);
        ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.88)' : 'rgba(255, 255, 255, 0.96)';
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = isDark ? '#334155' : '#cbd5e1';
        ctx.stroke();

        // Yarn color dot
        ctx.beginPath();
        ctx.arc(padX + 6, pillH / 2, 7, 0, Math.PI * 2);
        ctx.fillStyle = dotColor;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.6)' : 'rgba(15,23,42,0.35)';
        ctx.stroke();

        // Piece title
        ctx.font = fontTitle;
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
        ctx.fillText(titleText, padX + dotSpace, pillH / 2 + 1);

        // Stitch count chip
        const chipX = padX + dotSpace + wTitle + gap - 4;
        const chipW = wCount + 16;
        const chipH = 26;
        ctx.beginPath();
        ctx.roundRect(chipX, (pillH - chipH) / 2, chipW, chipH, 13);
        ctx.fillStyle = isDark ? 'rgba(52, 211, 153, 0.16)' : 'rgba(5, 150, 105, 0.12)';
        ctx.fill();

        ctx.font = fontCount;
        ctx.fillStyle = isDark ? '#34d399' : '#047857';
        ctx.fillText(countText, chipX + 8, pillH / 2 + 1);
      }

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const spriteMat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
      });
      const sprite = new THREE.Sprite(spriteMat);
      const markerY = box.max.y + 1.05;
      sprite.position.set(center.x, markerY, center.z);
      const scaleH = 0.68;
      sprite.scale.set((pillW / pillH) * scaleH, scaleH, 1);
      sprite.renderOrder = 10;

      this.pickablePieceMap.set(sprite, piece.id);
      this.labelGroup.add(sprite);

      // Subtle vertical stem line connecting the floating marker down to the top of the piece
      const stemTop = new THREE.Vector3(center.x, markerY - scaleH * 0.48, center.z);
      const stemBottom = new THREE.Vector3(center.x, box.max.y + 0.14, center.z);
      const stemGeo = new THREE.BufferGeometry().setFromPoints([stemBottom, stemTop]);
      const stemMat = new THREE.LineBasicMaterial({
        color: isDark ? 0x64748b : 0x94a3b8,
        transparent: true,
        opacity: 0.55,
      });
      this.labelGroup.add(new THREE.Line(stemGeo, stemMat));
    }
  }

  private buildActiveStitchSpotlight(activeStitch: StitchNode, geom: SolvedGeometry): void {
    const pos = this.getVec3(geom.positions, activeStitch.id);
    const normal = this.getVec3(geom.normals, activeStitch.id).normalize();

    // 1. Active stitch 3D torus collar (never a flat 2D RingGeometry that slices into yarn!)
    const activeHaloGeo = new THREE.TorusGeometry(0.42, 0.048, 10, 24);
    const activeHaloMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
    });
    const activeHalo = new THREE.Mesh(activeHaloGeo, activeHaloMat);
    activeHalo.position.copy(pos);
    activeHalo.lookAt(pos.clone().add(normal));
    this.highlightGroup.add(activeHalo);

    // 2. Highlight every target parent loop this stitch enters + stylized 3D Crochet Hook Tip!
    for (let k = 0; k < activeStitch.anchors.length; k++) {
      const anc = activeStitch.anchors[k];
      const targetPos = this.getAttachmentSiteWorldPos(anc.targetStitchId, anc.site);
      const targetNormal = this.getVec3(geom.normals, anc.targetStitchId).normalize();

      const torusGeo = new THREE.TorusGeometry(0.28, 0.055, 10, 24);
      const torusMat = new THREE.MeshBasicMaterial({
        color: 0x34d399, // Emerald Mint "Insert Hook Here" target ring!
      });
      const torus = new THREE.Mesh(torusGeo, torusMat);
      torus.position.copy(targetPos);
      torus.lookAt(targetPos.clone().add(targetNormal));
      this.highlightGroup.add(torus);
      this.targetRingMeshes.push(torus);

      // Stylized 3D Crochet Hook entering the first target loop along the surface normal!
      if (k === 0) {
        const hookGroup = new THREE.Group();
        const shaftMat = new THREE.MeshStandardMaterial({
          color: 0xf8fafc,
          metalness: 0.55,
          roughness: 0.25,
          emissive: new THREE.Color(0x0ea5e9),
          emissiveIntensity: 0.25,
        });
        const shaftGeo = new THREE.CylinderGeometry(0.055, 0.075, 1.55, 12);
        shaftGeo.translate(0, 0.85, 0);
        const shaft = new THREE.Mesh(shaftGeo, shaftMat);

        const tipGeo = new THREE.ConeGeometry(0.095, 0.28, 12);
        tipGeo.rotateX(Math.PI); // Point downward toward origin (target loop!)
        const tip = new THREE.Mesh(tipGeo, shaftMat);

        hookGroup.add(shaft);
        hookGroup.add(tip);
        hookGroup.position.copy(targetPos);

        // Align hook shaft +Y axis along outward targetNormal so tip points straight into the loop!
        const up = new THREE.Vector3(0, 1, 0);
        const quat = new THREE.Quaternion().setFromUnitVectors(up, targetNormal);
        hookGroup.quaternion.copy(quat);

        this.highlightGroup.add(hookGroup);
        this.hookIndicatorGroup = hookGroup;
      }
    }
  }
}
