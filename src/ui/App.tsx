import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { compilePattern } from '../core/compiler/virtualHook';
import {
  AttachmentSite,
  CompiledPattern,
  CrochetDialect,
  SolvedGeometry,
} from '../core/model/types';
import {
  detectPatternDialect,
  DIALECT_LABELS,
  transcribePatternDialect,
} from '../core/parser/transcribeDialect';
import { hasPatternAttachments, solveStitchGeometry } from '../core/physics/solver';
import { EXAMPLE_PATTERNS, ExamplePattern } from '../examples/catalog';
import {
  ColorSchemeMode,
  CrochetViewport,
  RenderViewMode,
  STITCH_TYPE_COLORS,
  STITCH_TYPE_EXTRA_COLORS,
} from '../renderer/CrochetViewport';
import { decodeShareHash, encodeShareHash } from '../utils/shareCodec';
import {
  extractLineLinksMap,
  findUrlAtOffset,
  formatShortUrlLabel,
} from '../utils/editorLinks';
import {
  createBuffer,
  deleteBuffer,
  duplicateBuffer,
  getActiveBuffer,
  inferBufferNameFromPattern,
  loadBufferStore,
  mergeExternalBufferStore,
  openPatternInSmartBuffer,
  parseBufferStore,
  PatternBufferStore,
  renameBuffer,
  saveBufferStore,
  STORAGE_KEY_BUFFERS,
  stripTxtExtension,
  toDownloadFileName,
  updateBufferContent,
} from '../utils/patternBuffers';
import type { SimWorkerRequest, SimWorkerResponse } from '../workers/sim.worker';
import {
  clampNumber,
  EditorLayoutMode,
  getEditorLineHeight,
  loadWorkspacePrefs,
  MobilePaneMode,
  saveWorkspacePrefs,
  WorkspacePrefs,
} from '../utils/workspacePrefs';
import { AboutCreditsDialog } from './AboutCreditsDialog';
import { BufferBar } from './BufferBar';
import { ExampleGalleryDialog } from './ExampleGalleryDialog';
import { SyntaxGuideDialog } from './SyntaxGuideDialog';
import { highlightPatternLine } from './syntaxHighlight';
import { useLightDismissDialog } from './useLightDismissDialog';

const SITE_LABELS: Record<AttachmentSite, string> = {
  both_loops: 'both top loops',
  flo: 'Front Loop Only (FLO)',
  blo: 'Back Loop Only (BLO)',
  front_post: 'Front Post (around stitch stem)',
  back_post: 'Back Post (around stitch stem)',
  chain_space: 'chain-space arch',
  chain_underside: 'underside of foundation chain',
  row_end_post: 'side row-end edge',
  ring_center: 'center of Magic Ring',
};

function detectDarkTheme(): boolean {
  if (typeof document === 'undefined') return true;
  const meta = document.querySelector('meta[name="color-scheme"]')?.getAttribute('content');
  if (meta === 'dark') return true;
  if (meta === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
}

/**
 * Fast O(N) 32-bit FNV-1a hash of the compiled 3D stitch topology & colors.
 * Prevents re-running 3D XPBD physics or rebuilding Three.js buffers when editing comments,
 * notes, or incomplete lines that don't alter the actual stitch graph!
 */
export function computeGraphFingerprint(
  pattern: CompiledPattern,
  stuffingOverride: boolean | null,
  explodedView = false
): string {
  let h = 2166136261;
  const mix = (val: number) => {
    h ^= val | 0;
    h = Math.imul(h, 16777619);
  };
  const mixStr = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      mix(s.charCodeAt(i));
    }
  };

  mix(stuffingOverride === null ? 0 : stuffingOverride ? 1 : 2);
  mix(explodedView ? 1 : 0);
  mix(pattern.stitches.length);
  for (let i = 0; i < pattern.stitches.length; i++) {
    const st = pattern.stitches[i];
    mixStr(st.kind);
    mixStr(st.colorHex);
    mix(st.rowNumber);
    mix(st.isTurningChain ? 1 : 0);
    mix(st.anchors.length);
    for (let a = 0; a < st.anchors.length; a++) {
      mix(st.anchors[a].targetStitchId);
      mixStr(st.anchors[a].site);
    }
  }
  for (let p = 0; p < pattern.pieces.length; p++) {
    const pc = pattern.pieces[p];
    mixStr(pc.id);
    mixStr(pc.name);
    mix(pc.stuffed ? 1 : 0);
    mix(pc.stitchIds.length);
  }
  mixStr(JSON.stringify(pattern.assemblies));
  mixStr(JSON.stringify(pattern.stems));
  return `${pattern.stitches.length}:${h >>> 0}`;
}

export function App() {
  const [bufferStore, setBufferStore] = useState<PatternBufferStore>(() => loadBufferStore());
  const activeBuffer = getActiveBuffer(bufferStore);
  const dialect = activeBuffer.dialect;

  const [patternText, setPatternText] = useState<string>(() => activeBuffer.patternText);
  const [debouncedPatternText, setDebouncedPatternText] = useState<string>(
    () => activeBuffer.patternText
  );

  const activeExampleId =
    activeBuffer.sourceExampleId && patternText === activeBuffer.patternText
      ? activeBuffer.sourceExampleId
      : 'custom';

  const [viewMode, setViewMode] = useState<RenderViewMode>('yarn');
  const [colorMode, setColorMode] = useState<ColorSchemeMode>('yarn');
  const [leftHanded, setLeftHanded] = useState<boolean>(false);
  const [showGhostFuture, setShowGhostFuture] = useState<boolean>(true);
  const [autoFollowHook, setAutoFollowHook] = useState<boolean>(false);
  const [stuffingOverride, setStuffingOverride] = useState<boolean | null>(null);
  const [explodedView, setExplodedView] = useState<boolean>(false);
  const [soloPieceId, setSoloPieceId] = useState<string | null>(null);

  const [currentStep, setCurrentStep] = useState<number>(999999);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [mobilePane, setMobilePane] = useState<MobilePaneMode>('editor');
  const [isDarkTheme, setIsDarkTheme] = useState<boolean>(detectDarkTheme);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [workspacePrefs, setWorkspacePrefs] = useState<WorkspacePrefs>(() => loadWorkspacePrefs());
  const [draggingAxis, setDraggingAxis] = useState<'col' | 'row' | null>(null);
  const [pinningPieceId, setPinningPieceId] = useState<string | null>(null);
  const [hoveredDiagLine, setHoveredDiagLine] = useState<{ line: number; topPx: number } | null>(
    null
  );
  const hoverCloseTimerRef = useRef<number | null>(null);
  const [hoveredLinkLine, setHoveredLinkLine] = useState<{ line: number; topPx: number } | null>(
    null
  );
  const [isModKeyHeld, setIsModKeyHeld] = useState<boolean>(false);
  const linkHoverCloseTimerRef = useRef<number | null>(null);

  const sliderId = useId();
  const activeTabId = useId();
  const dialectSelectId = useId();
  const colorModeSelectId = useId();
  const pinPieceSelectId = useId();
  const soloPieceSelectId = useId();
  const morePopoverId = useId();
  const filePopoverId = useId();
  const viewPopoverId = useId();

  const galleryModal = useLightDismissDialog();
  const guideModal = useLightDismissDialog();
  const aboutModal = useLightDismissDialog();

  const morePopoverRef = useRef<HTMLDivElement | null>(null);
  const filePopoverRef = useRef<HTMLDivElement | null>(null);
  const viewPopoverRef = useRef<HTMLDivElement | null>(null);

  const editorFontSize = workspacePrefs.editorFontSize;
  const editorLineHeight = getEditorLineHeight(editorFontSize);
  const editorPadTop = 10;

  useEffect(() => {
    saveWorkspacePrefs(workspacePrefs);
  }, [workspacePrefs]);

  const closePopover = useCallback((ref: React.RefObject<HTMLDivElement | null>) => {
    const el = ref.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
    try {
      el?.hidePopover?.();
    } catch {
      // Ignore when already closed
    }
  }, []);

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const editorPaneRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<CrochetViewport | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightBackdropRef = useRef<HTMLPreElement | null>(null);
  const lineGutterRef = useRef<HTMLDivElement | null>(null);
  const editorScrollViewportRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sliderRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const reqCounterRef = useRef<number>(0);
  const needsCameraFitRef = useRef<boolean>(true);

  const bufferStoreRef = useRef<PatternBufferStore>(bufferStore);
  const patternTextRef = useRef<string>(patternText);
  const quotaWarnedRef = useRef<boolean>(false);

  useEffect(() => {
    bufferStoreRef.current = bufferStore;
  }, [bufferStore]);

  useEffect(() => {
    patternTextRef.current = patternText;
  }, [patternText]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const persistAndSetStore = useCallback(
    (nextStore: PatternBufferStore) => {
      bufferStoreRef.current = nextStore;
      setBufferStore(nextStore);
      const res = saveBufferStore(nextStore);
      if (!res.ok && res.error === 'quota') {
        if (!quotaWarnedRef.current) {
          quotaWarnedRef.current = true;
          showToast('Browser storage is full — export a .txt backup or delete old buffers.');
        }
      } else if (res.ok) {
        quotaWarnedRef.current = false;
      }
    },
    [showToast]
  );

  const flushActiveBufferEdits = useCallback((): PatternBufferStore => {
    const curStore = bufferStoreRef.current;
    const curActive = getActiveBuffer(curStore);
    const latestText = patternTextRef.current;
    if (latestText === curActive.patternText) {
      return curStore;
    }
    const updated = updateBufferContent(curStore, curActive.id, {
      patternText: latestText,
      sourceExampleId: null,
    });
    persistAndSetStore(updated);
    return updated;
  }, [persistAndSetStore]);

  const activateBufferState = useCallback(
    (
      nextStore: PatternBufferStore,
      opts?: { fitCamera?: boolean; clearUrl?: boolean; step?: number }
    ) => {
      const nextActive = getActiveBuffer(nextStore);
      persistAndSetStore(nextStore);
      patternTextRef.current = nextActive.patternText;
      setPatternText(nextActive.patternText);
      setDebouncedPatternText(nextActive.patternText);
      setIsPlaying(false);
      setSoloPieceId(null);
      setExplodedView(false);
      setPinningPieceId(null);
      setHoveredDiagLine(null);
      setHoveredLinkLine(null);
      if (opts?.fitCamera !== false) {
        needsCameraFitRef.current = true;
      }
      setCurrentStep(opts?.step ?? 999999);
      if (opts?.clearUrl && (window.location.hash || window.location.search)) {
        history.replaceState(null, '', window.location.pathname);
      }
    },
    [persistAndSetStore]
  );

  // Load `?example=<id>` query parameter or compressed `#z=...` share state non-destructively on startup
  useEffect(() => {
    let cancelled = false;

    const params = new URLSearchParams(window.location.search);
    const requestedExId = params.get('example');
    if (requestedExId) {
      const found = EXAMPLE_PATTERNS.find((e) => e.id === requestedExId);
      if (found) {
        const result = openPatternInSmartBuffer(bufferStoreRef.current, {
          name: found.title,
          patternText: found.patternText,
          dialect: found.dialect,
          sourceExampleId: found.id,
          reuseUnmodifiedExample: true,
        });
        activateBufferState(result.store, { fitCamera: true, clearUrl: false });
      }
    }

    if (window.location.hash.length > 3) {
      void decodeShareHash(window.location.hash).then((decoded) => {
        if (cancelled || !decoded || !decoded.p) return;
        const result = openPatternInSmartBuffer(bufferStoreRef.current, {
          name: inferBufferNameFromPattern(decoded.p, 'Shared Pattern'),
          patternText: decoded.p,
          dialect: decoded.d ?? 'US',
          sourceExampleId: null,
          reuseUnmodifiedExample: false,
          reuseExactMatch: true,
        });
        activateBufferState(result.store, {
          fitCamera: true,
          clearUrl: false,
          step: typeof decoded.s === 'number' ? decoded.s : 999999,
        });
        if (decoded.m) setViewMode(decoded.m);
        if (decoded.h === 'L') setLeftHanded(true);
        if (decoded.e === 1) setExplodedView(true);
      });
    }

    return () => {
      cancelled = true;
    };
  }, [activateBufferState]);

  // Debounce pattern compilation & buffer persistence so rapid typing in large patterns stays 60fps instant
  useEffect(() => {
    patternTextRef.current = patternText;
    const timer = window.setTimeout(() => {
      setDebouncedPatternText(patternText);
      const curStore = bufferStoreRef.current;
      const curActive = getActiveBuffer(curStore);
      if (patternText !== curActive.patternText) {
        const updated = updateBufferContent(curStore, curActive.id, {
          patternText,
          sourceExampleId: null,
        });
        persistAndSetStore(updated);
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [patternText, persistAndSetStore]);

  // Flush unsaved debounced keystrokes before tab close or backgrounding
  useEffect(() => {
    const onBeforeUnload = () => {
      flushActiveBufferEdits();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushActiveBufferEdits();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushActiveBufferEdits]);

  // Sync buffers added/updated/deleted in another browser tab without overwriting this tab's active buffer
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY_BUFFERS || !e.newValue) return;
      const external = parseBufferStore(e.newValue);
      if (!external) return;
      const merged = mergeExternalBufferStore(
        bufferStoreRef.current,
        external,
        patternTextRef.current
      );
      bufferStoreRef.current = merged;
      setBufferStore(merged);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Listen to OS color-scheme changes
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setIsDarkTheme(detectDarkTheme());
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Compile pattern on debounced edit so typing never blocks the main thread
  const compiled: CompiledPattern = useMemo(
    () => compilePattern(debouncedPatternText, { dialect }),
    [debouncedPatternText, dialect]
  );

  const hasAttachments = useMemo(() => hasPatternAttachments(compiled), [compiled]);
  const effectiveExplodedView = explodedView && hasAttachments;

  const onStitchClickRef = useRef<(clickedStitchId: number) => void>(() => {});
  useEffect(() => {
    onStitchClickRef.current = (clickedStitchId: number) => {
      if (pinningPieceId) {
        const clickedSt = compiled.stitches[clickedStitchId];
        const childPiece = compiled.pieces.find((p) => p.id === pinningPieceId);
        const hostPiece = compiled.pieces.find((p) => p.id === clickedSt?.pieceId);
        if (clickedSt && childPiece && hostPiece && childPiece.id !== hostPiece.id) {
          const stNum = clickedSt.indexInRow + 1;
          const newSentence = `Attach ${childPiece.name} to ${hostPiece.name} at Rnd ${clickedSt.rowNumber}, Stitch ${stNum}`;
          const escapedChild = childPiece.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const existingRegex = new RegExp(
            `^(?:(?:attach|glue|pin|sew)\\s+${escapedChild}\\s+to\\b.*|@(?:attach|glue)\\s+${childPiece.id}\\b.*)$`,
            'im'
          );

          setPatternText((prev) => {
            const next = existingRegex.test(prev)
              ? prev.replace(existingRegex, newSentence)
              : `${prev.trimEnd()}\n\n${newSentence}`;
            patternTextRef.current = next;
            return next;
          });
          setPinningPieceId(null);
          if (explodedView) {
            setExplodedView(false);
            needsCameraFitRef.current = true;
          }
          showToast(
            `Pinned ${childPiece.name} to ${hostPiece.name} (Rnd ${clickedSt.rowNumber}, Stitch ${stNum})!`
          );
          return;
        }
      }
      setIsPlaying(false);
      setCurrentStep(clickedStitchId);
    };
  }, [compiled, pinningPieceId, showToast]);

  const onPieceClickRef = useRef<(clickedPieceId: string) => void>(() => {});
  useEffect(() => {
    onPieceClickRef.current = (clickedPieceId: string) => {
      setIsPlaying(false);
      setSoloPieceId(clickedPieceId);
      const p = compiled.pieces.find((item) => item.id === clickedPieceId);
      const lastId = p?.stitchIds[p.stitchIds.length - 1];
      if (lastId !== undefined) {
        setCurrentStep(lastId);
      }
      if (p) {
        jumpEditorToLine(p.sourceLine);
      }
    };
  }, [compiled]);

  const totalStitches = compiled.stitches.length;
  const soloPieceObj = useMemo(
    () => (soloPieceId ? compiled.pieces.find((p) => p.id === soloPieceId) ?? null : null),
    [compiled.pieces, soloPieceId]
  );
  const effectiveSoloPieceId = soloPieceObj?.id ?? null;

  useEffect(() => {
    if (soloPieceId !== null && !soloPieceObj) {
      setSoloPieceId(null);
    }
  }, [soloPieceId, soloPieceObj]);

  const scopeMinStep =
    soloPieceObj && soloPieceObj.stitchIds.length > 0 ? soloPieceObj.stitchIds[0] : 0;
  const scopeMaxStep =
    soloPieceObj && soloPieceObj.stitchIds.length > 0
      ? soloPieceObj.stitchIds[soloPieceObj.stitchIds.length - 1]
      : Math.max(0, totalStitches - 1);
  const scopeTotalStitches =
    soloPieceObj && soloPieceObj.stitchIds.length > 0
      ? soloPieceObj.stitchIds.length
      : totalStitches;

  const clampedStep = Math.max(scopeMinStep, Math.min(scopeMaxStep, currentStep));
  const displayStepInScope = scopeTotalStitches > 0 ? clampedStep - scopeMinStep + 1 : 0;

  // Sync CSS custom properties on `<input type="range">` for cross-browser filled-track progress
  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    slider.style.setProperty('--attr-min', String(scopeMinStep));
    slider.style.setProperty('--attr-max', String(Math.max(scopeMinStep + 1, scopeMaxStep)));
    slider.style.setProperty('--control-value', String(clampedStep));
  }, [clampedStep, scopeMinStep, scopeMaxStep]);

  // Initialize Three.js Viewport once
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    const vp = new CrochetViewport(
      host,
      {
        viewMode,
        colorMode,
        currentStep: clampedStep,
        showGhostFuture,
        leftHanded,
        soloPieceId: effectiveSoloPieceId,
        autoFollowHook,
        isDarkTheme,
        showPieceLabels: workspacePrefs.showPieceLabels,
        explodedView: effectiveExplodedView,
      },
      (clickedStitchId) => {
        onStitchClickRef.current(clickedStitchId);
      },
      (clickedPieceId) => {
        onPieceClickRef.current(clickedPieceId);
      }
    );
    viewportRef.current = vp;
    needsCameraFitRef.current = true;

    return () => {
      vp.dispose();
      viewportRef.current = null;
    };
  }, []);

  // Initialize Web Worker for 3D XPBD physics relaxation (with main-thread fallback)
  const [solvedState, setSolvedState] = useState<{
    pattern: CompiledPattern;
    geometry: SolvedGeometry;
  }>(() => ({
    pattern: compiled,
    geometry: solveStitchGeometry(compiled, {
      iterations: 28,
      stuffingOverride,
      explodedView: effectiveExplodedView,
    }),
  }));
  const pendingCompiledRef = useRef<CompiledPattern>(compiled);
  const lastSolvedFingerprintRef = useRef<string>(
    computeGraphFingerprint(compiled, stuffingOverride, effectiveExplodedView)
  );

  useEffect(() => {
    try {
      const worker = new Worker(new URL('../workers/sim.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;
      worker.onmessage = (e: MessageEvent<SimWorkerResponse>) => {
        if (e.data.requestId === reqCounterRef.current) {
          setSolvedState({
            pattern: pendingCompiledRef.current,
            geometry: e.data.geometry,
          });
        }
      };
      return () => {
        worker.terminate();
        workerRef.current = null;
      };
    } catch {
      workerRef.current = null;
    }
  }, []);

  // Re-solve 3D geometry only when the compiled 3D stitch topology, stuffing, or exploded view setting actually changes!
  useEffect(() => {
    const nextFingerprint = computeGraphFingerprint(
      compiled,
      stuffingOverride,
      effectiveExplodedView
    );
    if (nextFingerprint === lastSolvedFingerprintRef.current) {
      return;
    }
    lastSolvedFingerprintRef.current = nextFingerprint;

    const reqId = ++reqCounterRef.current;
    pendingCompiledRef.current = compiled;
    if (workerRef.current) {
      const payload: SimWorkerRequest = {
        requestId: reqId,
        pattern: compiled,
        stuffingOverride,
        explodedView: effectiveExplodedView,
      };
      workerRef.current.postMessage(payload);
    } else {
      setSolvedState({
        pattern: compiled,
        geometry: solveStitchGeometry(compiled, {
          iterations: 28,
          stuffingOverride,
          explodedView: effectiveExplodedView,
        }),
      });
    }
  }, [compiled, stuffingOverride, effectiveExplodedView]);

  const prevStitchCountRef = useRef<number>(compiled.stitches.length);
  const prevPieceIdsRef = useRef<Set<string>>(
    new Set(compiled.pieces.filter((p) => p.stitchIds.length > 0).map((p) => p.id))
  );

  // Push new pattern + geometry into Three.js Viewport only once per solved frame
  useEffect(() => {
    const vp = viewportRef.current;
    const { pattern: solvedPattern, geometry: solvedGeometry } = solvedState;
    if (!vp || solvedGeometry.positions.length !== solvedPattern.stitches.length * 3) return;
    const transitionedFromEmpty =
      prevStitchCountRef.current === 0 && solvedPattern.stitches.length > 0;
    prevStitchCountRef.current = solvedPattern.stitches.length;

    const prevPieceIds = prevPieceIdsRef.current;
    const nextPieceIds = new Set(
      solvedPattern.pieces.filter((p) => p.stitchIds.length > 0).map((p) => p.id)
    );
    const piecesCompletelyReplaced =
      prevPieceIds.size > 0 &&
      nextPieceIds.size > 0 &&
      ![...nextPieceIds].some((id) => prevPieceIds.has(id));
    prevPieceIdsRef.current = nextPieceIds;

    const shouldFit =
      needsCameraFitRef.current || transitionedFromEmpty || piecesCompletelyReplaced;
    needsCameraFitRef.current = false;
    vp.setData(
      solvedPattern,
      solvedGeometry,
      {
        viewMode,
        colorMode,
        currentStep: clampedStep,
        showGhostFuture,
        leftHanded,
        soloPieceId: effectiveSoloPieceId,
        autoFollowHook,
        isDarkTheme,
        showPieceLabels: workspacePrefs.showPieceLabels,
        explodedView: effectiveExplodedView,
      },
      shouldFit
    );
  }, [solvedState]);

  // Push lightweight scrubber/toggle updates into Three.js Viewport
  useEffect(() => {
    viewportRef.current?.updateSettings({
      viewMode,
      colorMode,
      currentStep: clampedStep,
      showGhostFuture,
      leftHanded,
      soloPieceId: effectiveSoloPieceId,
      autoFollowHook,
      isDarkTheme,
      showPieceLabels: workspacePrefs.showPieceLabels,
      explodedView: effectiveExplodedView,
    });
  }, [
    viewMode,
    colorMode,
    clampedStep,
    showGhostFuture,
    leftHanded,
    effectiveSoloPieceId,
    autoFollowHook,
    isDarkTheme,
    workspacePrefs.showPieceLabels,
    effectiveExplodedView,
  ]);

  // Step-by-step Play timer
  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      setCurrentStep((prev) => {
        const cur = Math.max(scopeMinStep, Math.min(prev, scopeMaxStep));
        if (cur >= scopeMaxStep) {
          setIsPlaying(false);
          return scopeMaxStep;
        }
        return cur + 1;
      });
    }, 110);
    return () => window.clearInterval(timer);
  }, [isPlaying, scopeMinStep, scopeMaxStep]);

  // Global keyboard shortcuts (Ctrl/Alt+Shift+E toggles Focus Editor; arrow/space scrub when outside inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.altKey) && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setWorkspacePrefs((prev) => ({
          ...prev,
          editorLayout: prev.editorLayout === 'focus' ? 'split' : 'focus',
        }));
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
      if (targetEl?.closest('[role="tablist"], dialog[open]')) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        setCurrentStep((s) =>
          Math.min(scopeMaxStep, Math.max(scopeMinStep, Math.min(s, scopeMaxStep)) + 1)
        );
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        setCurrentStep((s) =>
          Math.max(scopeMinStep, Math.max(scopeMinStep, Math.min(s, scopeMaxStep)) - 1)
        );
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsPlaying((p) => {
          if (!p && clampedStep >= scopeMaxStep) {
            setCurrentStep(scopeMinStep);
          }
          return !p;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clampedStep, scopeMinStep, scopeMaxStep]);

  const activeStitch = compiled.stitches[clampedStep] ?? null;
  const activePiece = useMemo(
    () => compiled.pieces.find((p) => p.id === activeStitch?.pieceId) ?? null,
    [compiled.pieces, activeStitch]
  );
  const activeRow = useMemo(
    () =>
      compiled.rows.find(
        (r) =>
          activeStitch &&
          activeStitch.id >= r.firstStitchId &&
          activeStitch.id <= r.lastStitchId
      ) ?? null,
    [compiled.rows, activeStitch]
  );

  const activeMilestone = useMemo(() => {
    if (!activeStitch) return null;
    return (
      compiled.annotations.find(
        (a) =>
          a.pieceId === activeStitch.pieceId &&
          Math.abs(a.afterStitchId - activeStitch.id) <= 1
      ) ?? null
    );
  }, [compiled.annotations, activeStitch]);

  const scopedRows = useMemo(
    () => compiled.rows.filter((r) => !soloPieceId || r.pieceId === soloPieceId),
    [compiled.rows, soloPieceId]
  );

  const stepByRow = (delta: -1 | 1) => {
    setIsPlaying(false);
    if (scopedRows.length === 0) return;
    const curRowIdx = scopedRows.findIndex(
      (r) => clampedStep >= r.firstStitchId && clampedStep <= r.lastStitchId
    );
    const nextIdx = Math.max(
      0,
      Math.min(scopedRows.length - 1, (curRowIdx >= 0 ? curRowIdx : 0) + delta)
    );
    setCurrentStep(scopedRows[nextIdx].lastStitchId);
  };

  const handleSelectBuffer = (id: string) => {
    if (id === activeBuffer.id) return;
    const flushed = flushActiveBufferEdits();
    if (!flushed.buffers.some((b) => b.id === id)) return;
    activateBufferState(
      { ...flushed, activeBufferId: id },
      { fitCamera: true, clearUrl: true }
    );
  };

  const handleCreateBuffer = () => {
    const flushed = flushActiveBufferEdits();
    const { store } = createBuffer(flushed);
    activateBufferState(store, { fitCamera: true, clearUrl: true });
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleRenameBuffer = (id: string, nextName: string) => {
    const flushed = flushActiveBufferEdits();
    persistAndSetStore(renameBuffer(flushed, id, nextName));
  };

  const handleDuplicateBuffer = (id: string) => {
    const flushed = flushActiveBufferEdits();
    const { store, buffer } = duplicateBuffer(flushed, id);
    activateBufferState(store, { fitCamera: false, clearUrl: true });
    showToast(`Duplicated to "${buffer.name}"`);
  };

  const handleDeleteBuffer = (id: string) => {
    const flushed = flushActiveBufferEdits();
    const target = flushed.buffers.find((b) => b.id === id);
    const { store, clearedLast } = deleteBuffer(flushed, id);
    activateBufferState(store, { fitCamera: true, clearUrl: true });
    showToast(clearedLast ? 'Cleared buffer' : `Deleted "${target?.name ?? 'buffer'}"`);
  };

  const handleSelectExample = (ex: ExamplePattern) => {
    const flushed = flushActiveBufferEdits();
    const { store, mode } = openPatternInSmartBuffer(flushed, {
      name: ex.title,
      patternText: ex.patternText,
      dialect: ex.dialect,
      sourceExampleId: ex.id,
      reuseUnmodifiedExample: true,
    });
    activateBufferState(store, { fitCamera: true, clearUrl: true });
    if (mode === 'created-new') {
      showToast(`Opened "${ex.title}" in a new buffer`);
    }
  };

  const loadTxtFile = async (file: File) => {
    try {
      const text = await file.text();
      const detected = detectPatternDialect(text);
      const flushed = flushActiveBufferEdits();
      const curActive = getActiveBuffer(flushed);
      const { store, mode } = openPatternInSmartBuffer(flushed, {
        name: stripTxtExtension(file.name),
        patternText: text,
        dialect: detected ?? curActive.dialect,
        sourceExampleId: null,
        reuseUnmodifiedExample: false,
      });
      activateBufferState(store, { fitCamera: true, clearUrl: true });
      const dialectLabel = detected ? ` (${DIALECT_LABELS[detected]})` : '';
      const newBufNote = mode === 'created-new' ? ' in a new buffer' : '';
      showToast(`Loaded "${file.name}"${dialectLabel}${newBufNote}`);
    } catch {
      showToast('Could not read that .txt file.');
    }
  };

  const handleChangeDialect = (nextDialect: CrochetDialect) => {
    const flushed = flushActiveBufferEdits();
    const curActive = getActiveBuffer(flushed);
    const prevDialect = curActive.dialect;
    if (nextDialect === prevDialect) return;

    const currentText = patternTextRef.current;
    if (!currentText.trim()) {
      const updated = updateBufferContent(flushed, curActive.id, { dialect: nextDialect });
      persistAndSetStore(updated);
      showToast(`Switched terms to ${DIALECT_LABELS[nextDialect]}`);
      return;
    }

    const { text: convertedText, replacedCount } = transcribePatternDialect(
      currentText,
      prevDialect,
      nextDialect
    );
    if (replacedCount > 0) {
      const updated = updateBufferContent(flushed, curActive.id, {
        dialect: nextDialect,
        patternText: convertedText,
        sourceExampleId: null,
      });
      patternTextRef.current = convertedText;
      setPatternText(convertedText);
      setDebouncedPatternText(convertedText);
      persistAndSetStore(updated);
      showToast(
        `Transcribed ${replacedCount} stitch term${replacedCount === 1 ? '' : 's'} from ${prevDialect} to ${DIALECT_LABELS[nextDialect]}!`
      );
    } else {
      const updated = updateBufferContent(flushed, curActive.id, { dialect: nextDialect });
      persistAndSetStore(updated);
      showToast(`Switched terms to ${DIALECT_LABELS[nextDialect]}`);
    }
  };

  const handleSaveTxtFile = () => {
    const baseName = toDownloadFileName(activeBuffer.name, compiled.pieces[0]?.name);

    const blob = new Blob([patternText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = baseName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(`Saved "${baseName}"`);
  };

  // Two-state comfort theme toggle per modern-web-guidance (`dark-mode-toggle`)
  const handleToggleTheme = () => {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (!meta) return;
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const targetDark = !isDarkTheme;
    if (targetDark === systemDark) {
      try {
        localStorage.removeItem('color-scheme');
      } catch {
        // Ignore storage block
      }
      meta.setAttribute('content', 'light dark');
    } else {
      const literal = targetDark ? 'dark' : 'light';
      try {
        localStorage.setItem('color-scheme', literal);
      } catch {
        // Ignore storage block
      }
      meta.setAttribute('content', literal);
    }
    setIsDarkTheme(targetDark);
  };

  const handleToggleExplodedView = () => {
    const next = !effectiveExplodedView;
    setExplodedView(next);
    if (next && soloPieceId !== null) {
      setSoloPieceId(null);
      setCurrentStep(999999);
    }
    needsCameraFitRef.current = true;
  };

  const handleShareLink = async () => {
    const hash = await encodeShareHash({
      p: patternText,
      s: clampedStep < totalStitches - 1 ? clampedStep : undefined,
      d: dialect !== 'US' ? dialect : undefined,
      m: viewMode !== 'yarn' ? viewMode : undefined,
      h: leftHanded ? 'L' : undefined,
      e: effectiveExplodedView ? 1 : undefined,
    });
    const fullUrl = `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`;
    history.replaceState(null, '', hash);
    try {
      await navigator.clipboard.writeText(fullUrl);
      showToast('Shareable 3D pattern link copied to clipboard!');
    } catch {
      showToast('URL updated in address bar — copy it to share!');
    }
  };

  // Helper for live pattern authors: inserts explicit "Chain, turn, " on rows that relied on implicit turns!
  const implicitTurnRows = useMemo(
    () => compiled.rows.filter((r) => r.implicitTurn),
    [compiled.rows]
  );

  const applyImmediatePatternEdit = (updated: string) => {
    patternTextRef.current = updated;
    setPatternText(updated);
    setDebouncedPatternText(updated);
    const curStore = bufferStoreRef.current;
    const curActive = getActiveBuffer(curStore);
    persistAndSetStore(
      updateBufferContent(curStore, curActive.id, {
        patternText: updated,
        sourceExampleId: null,
      })
    );
  };

  const handleInsertExplicitTurns = () => {
    const targetLines = new Set(implicitTurnRows.map((r) => r.sourceLine));
    const updated = patternText
      .split('\n')
      .map((line, idx) => {
        if (!targetLines.has(idx + 1)) return line;
        return line.replace(
          /^(\s*(?:(?:(?:rnds?|rounds?|rows?|r)\s*)?\d+(?:\s*[-–—to]+\s*\d+)?(?:\s*\([^)]*\))?(?:\s*\[(?:RS|WS)\])?\s*[.):-])\s*)/i,
          '$1Chain, turn, '
        );
      })
      .join('\n');
    applyImmediatePatternEdit(updated);
    showToast(`Added explicit "Chain, turn," to ${targetLines.size} flat row(s)!`);
  };

  const jumpEditorToLine = (lineNum: number) => {
    const ta = textareaRef.current;
    const scrollEl = editorScrollViewportRef.current;
    if (!ta) return;
    const lines = patternText.split('\n');
    let offset = 0;
    for (let i = 0; i < Math.min(lineNum - 1, lines.length); i++) {
      offset += lines[i].length + 1;
    }
    const lineLen = lines[lineNum - 1]?.length ?? 0;
    ta.focus();
    ta.setSelectionRange(offset, offset + lineLen);

    if (scrollEl) {
      const targetTop = Math.max(
        0,
        editorPadTop + (lineNum - 1) * editorLineHeight - scrollEl.clientHeight * 0.32
      );
      scrollEl.scrollTop = targetTop;
    }
  };

  const sliderAriaText = activeStitch
    ? `Stitch ${displayStepInScope} of ${scopeTotalStitches}: ${activePiece?.name ?? 'Piece'}, ${activeRow?.label ?? `Row ${activeStitch.rowNumber}`}, ${activeStitch.label}`
    : 'No stitches compiled';

  const lineDiagnosticsMap = useMemo(() => {
    const map = new Map<number, CompiledPattern['diagnostics']>();
    for (const d of compiled.diagnostics) {
      const list = map.get(d.line) ?? [];
      list.push(d);
      map.set(d.line, list);
    }
    return map;
  }, [compiled.diagnostics]);

  const lineSeverityMap = useMemo(() => {
    const map = new Map<number, 'error' | 'warning' | 'info'>();
    for (const d of compiled.diagnostics) {
      const existing = map.get(d.line);
      if (
        !existing ||
        d.severity === 'error' ||
        (d.severity === 'warning' && existing === 'info')
      ) {
        map.set(d.line, d.severity);
      }
    }
    return map;
  }, [compiled.diagnostics]);

  const lineLinksMap = useMemo(() => extractLineLinksMap(patternText), [patternText]);

  const highlightedLines = useMemo(
    () =>
      patternText
        .split('\n')
        .map((line, idx) => highlightPatternLine(line, idx, lineSeverityMap.get(idx + 1))),
    [patternText, lineSeverityMap]
  );

  useEffect(() => {
    const syncMod = (e: KeyboardEvent) => {
      setIsModKeyHeld(e.ctrlKey || e.metaKey);
    };
    const clearMod = () => setIsModKeyHeld(false);
    window.addEventListener('keydown', syncMod);
    window.addEventListener('keyup', syncMod);
    window.addEventListener('blur', clearMod);
    return () => {
      window.removeEventListener('keydown', syncMod);
      window.removeEventListener('keyup', syncMod);
      window.removeEventListener('blur', clearMod);
      if (hoverCloseTimerRef.current !== null) {
        window.clearTimeout(hoverCloseTimerRef.current);
      }
      if (linkHoverCloseTimerRef.current !== null) {
        window.clearTimeout(linkHoverCloseTimerRef.current);
      }
    };
  }, []);

  const openDiagHover = (line: number, topPx: number) => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
    setHoveredDiagLine({ line, topPx });
  };

  const scheduleCloseDiagHover = () => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
    }
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoveredDiagLine(null);
      hoverCloseTimerRef.current = null;
    }, 220);
  };

  const openLinkHover = (line: number, topPx: number) => {
    if (linkHoverCloseTimerRef.current !== null) {
      window.clearTimeout(linkHoverCloseTimerRef.current);
      linkHoverCloseTimerRef.current = null;
    }
    setHoveredLinkLine({ line, topPx });
  };

  const scheduleCloseLinkHover = () => {
    if (linkHoverCloseTimerRef.current !== null) {
      window.clearTimeout(linkHoverCloseTimerRef.current);
    }
    linkHoverCloseTimerRef.current = window.setTimeout(() => {
      setHoveredLinkLine(null);
      linkHoverCloseTimerRef.current = null;
    }, 240);
  };

  const getLineBottomInStackPx = (ta: HTMLTextAreaElement, lineNum: number): number => {
    const stackEl = ta.closest('.editor-highlight-stack');
    if (!stackEl) return 28;
    const taRect = ta.getBoundingClientRect();
    const stackRect = stackEl.getBoundingClientRect();
    const lineBottom = taRect.top - stackRect.top + editorPadTop + lineNum * editorLineHeight + 2;
    return Math.max(24, Math.min(stackRect.height - 40, lineBottom));
  };

  const handleApplyDeclaredCountFix = (lineNum: number, expectedCount: number) => {
    const updated = patternText
      .split('\n')
      .map((line, idx) => {
        if (idx + 1 !== lineNum) return line;
        // Replace trailing (N) or [N] or — N sts
        if (
          /(\(\s*\d+\s*(?:sts?|stitches|pts?|puntos?)?\s*\)|\[\s*\d+\s*(?:sts?|stitches|pts?|puntos?)?\s*\])(\s*(?:\/\/.*|#.*)?)$/i.test(
            line
          )
        ) {
          return line.replace(
            /(\(\s*\d+\s*(?:sts?|stitches|pts?|puntos?)?\s*\)|\[\s*\d+\s*(?:sts?|stitches|pts?|puntos?)?\s*\])(\s*(?:\/\/.*|#.*)?)$/i,
            `(${expectedCount})$2`
          );
        }
        return `${line.trimEnd()} (${expectedCount})`;
      })
      .join('\n');
    applyImmediatePatternEdit(updated);
    setHoveredDiagLine(null);
    showToast(`Updated Line ${lineNum} stitch count to (${expectedCount})!`);
  };

  const startColResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW =
      editorPaneRef.current?.getBoundingClientRect().width ?? workspacePrefs.editorWidth;
    setDraggingAxis('col');
    const onMove = (ev: PointerEvent) => {
      const maxW = Math.max(360, Math.floor(window.innerWidth * 0.78));
      const nextW = clampNumber(startW + (ev.clientX - startX), 280, maxW, 480);
      setWorkspacePrefs((prev) => ({
        ...prev,
        editorLayout: 'split',
        editorWidth: nextW,
      }));
    };
    const onUp = () => {
      setDraggingAxis(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startRowResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = workspacePrefs.outlineHeight;
    setDraggingAxis('row');
    const onMove = (ev: PointerEvent) => {
      const paneH = editorPaneRef.current?.clientHeight ?? 600;
      const maxH = Math.max(140, Math.floor(paneH * 0.65));
      const nextH = clampNumber(startH - (ev.clientY - startY), 72, maxH, 148);
      setWorkspacePrefs((prev) => ({
        ...prev,
        outlineCollapsed: false,
        outlineHeight: nextH,
      }));
    };
    const onUp = () => {
      setDraggingAxis(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const setEditorLayout = (editorLayout: EditorLayoutMode) => {
    setWorkspacePrefs((prev) => ({ ...prev, editorLayout }));
  };

  const stepEditorFontSize = (delta: -1 | 1) => {
    setWorkspacePrefs((prev) => ({
      ...prev,
      editorFontSize: clampNumber(prev.editorFontSize + delta, 11, 18, 13),
    }));
  };

  const errorDiagCount = compiled.diagnostics.filter((d) => d.severity === 'error').length;
  const canDockOutlineSide =
    workspacePrefs.editorLayout !== 'split' || workspacePrefs.editorWidth >= 560;
  const effectiveOutlineDock =
    !workspacePrefs.outlineCollapsed && canDockOutlineSide && workspacePrefs.outlineDock === 'side'
      ? 'side'
      : 'bottom';

  return (
    <div className="app-shell" data-mobile-pane={mobilePane}>
      <header className="top-header">
        <div className="brand-lockup">
          <svg
            width="24"
            height="24"
            viewBox="0 0 64 64"
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          >
            <rect width="64" height="64" rx="15" fill="#0f172a" />
            <circle cx="28" cy="34" r="16" fill="none" stroke="#38bdf8" strokeWidth="5" />
            <path
              d="M36 46 L52 14 C54 10, 49 9, 47 13"
              fill="none"
              stroke="#34d399"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
          </svg>
          <h1>StitchLens</h1>
          <span className="brand-badge">v0.0.13</span>
        </div>

        <div className="mobile-only segmented-group" role="group" aria-label="Workspace view">
          {(['editor', 'viewport', 'split'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`btn btn-seg ${mobilePane === mode ? 'btn-active' : ''}`}
              aria-pressed={mobilePane === mode}
              onClick={() => setMobilePane(mode)}
            >
              {mode === 'editor' ? 'Editor' : mode === 'viewport' ? '3D' : 'Split'}
            </button>
          ))}
        </div>

        <div className="header-actions">
          <button
            type="button"
            className="btn btn-primary desktop-only-inline"
            onClick={galleryModal.openModal}
          >
            Examples ({EXAMPLE_PATTERNS.length})
          </button>

          <button
            type="button"
            className="btn desktop-only-inline"
            onClick={guideModal.openModal}
          >
            Syntax Guide
          </button>

          <button
            type="button"
            className="btn desktop-only-inline"
            onClick={() => void handleShareLink()}
          >
            Share
          </button>

          <button
            type="button"
            className="btn desktop-only-inline"
            onClick={handleToggleTheme}
            aria-label={isDarkTheme ? 'Switch to light theme' : 'Switch to dark theme'}
            title={isDarkTheme ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {isDarkTheme ? (
                <>
                  <circle cx="8" cy="8" r="3" />
                  <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
                </>
              ) : (
                <path d="M13.2 10.4A5.5 5.5 0 0 1 5.6 2.8a5.5 5.5 0 1 0 7.6 7.6Z" />
              )}
            </svg>
            <span>{isDarkTheme ? 'Light' : 'Dark'}</span>
          </button>

          <button
            type="button"
            className="btn"
            aria-label="More navigation and links"
            {...({ popoverTarget: morePopoverId } as Record<string, string>)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle cx="3.5" cy="8" r="1.25" />
              <circle cx="8" cy="8" r="1.25" />
              <circle cx="12.5" cy="8" r="1.25" />
            </svg>
            <span className="desktop-only-inline">More</span>
          </button>

          <div
            ref={morePopoverRef}
            id={morePopoverId}
            className="action-popover"
            {...({ popover: 'auto' } as Record<string, string>)}
          >
            <button
              type="button"
              className="popover-item mobile-only-flex"
              onClick={() => {
                closePopover(morePopoverRef);
                galleryModal.openModal();
              }}
            >
              Examples ({EXAMPLE_PATTERNS.length})
            </button>
            <button
              type="button"
              className="popover-item mobile-only-flex"
              onClick={() => {
                closePopover(morePopoverRef);
                guideModal.openModal();
              }}
            >
              Syntax Guide
            </button>
            <button
              type="button"
              className="popover-item mobile-only-flex"
              onClick={() => {
                closePopover(morePopoverRef);
                void handleShareLink();
              }}
            >
              Share Link
            </button>
            <button
              type="button"
              className="popover-item mobile-only-flex"
              onClick={() => {
                closePopover(morePopoverRef);
                handleToggleTheme();
              }}
            >
              {isDarkTheme ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
            </button>
            <a
              href="../"
              className="popover-item"
              onClick={() => closePopover(morePopoverRef)}
            >
              Home Landing Page
            </a>
            <button
              type="button"
              className="popover-item"
              onClick={() => {
                closePopover(morePopoverRef);
                aboutModal.openModal();
              }}
            >
              About &amp; Credits
            </button>
            <a
              href="https://github.com/mrpoundsign/StitchLens/issues"
              target="_blank"
              rel="noopener noreferrer"
              className="popover-item popover-item-caution"
              onClick={() => closePopover(morePopoverRef)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 2.2 14.2 13H1.8L8 2.2Z" />
                <path d="M8 6.3v3.2M8 11.4h.01" />
              </svg>
              <span>Report Issue</span>
            </a>
          </div>
        </div>
      </header>

      <main
        className="workspace-main"
        data-mobile-pane={mobilePane}
        data-editor-layout={workspacePrefs.editorLayout}
        style={{ '--editor-width': `${workspacePrefs.editorWidth}px` } as React.CSSProperties}
      >
        {/* Left Pane: Multi-Buffer Tabs + Live Crochet Scratchpad + Stitch-Count Outline */}
        <aside
          ref={editorPaneRef}
          className="editor-pane"
          aria-label="Pattern Scratchpad and Row Counts"
          data-outline-collapsed={workspacePrefs.outlineCollapsed}
          data-outline-dock={effectiveOutlineDock}
          style={
            {
              '--outline-height': `${workspacePrefs.outlineHeight}px`,
              '--editor-font-size': `${editorFontSize}px`,
              '--editor-line-height': `${editorLineHeight}px`,
              '--editor-gutter-width': editorFontSize <= 12 ? '3.15rem' : '3.5rem',
              '--editor-pad-top': `${editorPadTop}px`,
            } as React.CSSProperties
          }
        >
          <BufferBar
            buffers={bufferStore.buffers}
            activeBufferId={activeBuffer.id}
            activeTabId={activeTabId}
            onSelectBuffer={handleSelectBuffer}
            onCreateBuffer={handleCreateBuffer}
            onRenameBuffer={handleRenameBuffer}
            onDuplicateBuffer={handleDuplicateBuffer}
            onDeleteBuffer={handleDeleteBuffer}
          />

          <div
            className="editor-tabpanel"
            role="tabpanel"
            aria-labelledby={activeTabId}
          >
            <div className="pane-toolbar">
              <div className="pane-toolbar-group">
                <label htmlFor={dialectSelectId} className="visually-hidden">
                  Crochet terminology
                </label>
                <select
                  id={dialectSelectId}
                  className="select-compact"
                  value={dialect}
                  onChange={(e) => handleChangeDialect(e.target.value as CrochetDialect)}
                >
                  <option value="US">US Terms</option>
                  <option value="UK">UK Terms</option>
                  <option value="ES">ES Terms</option>
                </select>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,text/plain"
                  className="visually-hidden"
                  aria-label="Load pattern from .txt file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      void loadTxtFile(file);
                    }
                    e.target.value = '';
                  }}
                />

                <button
                  type="button"
                  className="btn btn-toolbar-compact"
                  {...({ popoverTarget: filePopoverId } as Record<string, string>)}
                >
                  File
                </button>

                <div
                  ref={filePopoverRef}
                  id={filePopoverId}
                  className="action-popover"
                  {...({ popover: 'auto' } as Record<string, string>)}
                >
                  <button
                    type="button"
                    className="popover-item"
                    onClick={() => {
                      closePopover(filePopoverRef);
                      fileInputRef.current?.click();
                    }}
                  >
                    Load .txt file…
                  </button>
                  <button
                    type="button"
                    className="popover-item"
                    onClick={() => {
                      closePopover(filePopoverRef);
                      handleSaveTxtFile();
                    }}
                  >
                    Save as .txt
                  </button>
                </div>

                <button
                  type="button"
                  className="btn btn-toolbar-compact"
                  title="Copy pattern text"
                  onClick={() => {
                    void navigator.clipboard.writeText(patternText);
                    showToast('Pattern text copied to clipboard!');
                  }}
                >
                  Copy
                </button>
              </div>

              <div className="pane-toolbar-group">
                <div className="segmented-group" role="group" aria-label="Editor font size">
                  <button
                    type="button"
                    className="btn btn-seg"
                    onClick={() => stepEditorFontSize(-1)}
                    disabled={editorFontSize <= 11}
                    aria-label="Decrease editor font size"
                    title="Smaller editor font"
                  >
                    A&minus;
                  </button>
                  <span className="seg-readout" aria-live="polite">
                    {editorFontSize}px
                  </span>
                  <button
                    type="button"
                    className="btn btn-seg"
                    onClick={() => stepEditorFontSize(1)}
                    disabled={editorFontSize >= 18}
                    aria-label="Increase editor font size"
                    title="Larger editor font"
                  >
                    A+
                  </button>
                </div>

                <div
                  className="segmented-group desktop-only-inline"
                  role="group"
                  aria-label="Editor pane width"
                >
                  <button
                    type="button"
                    className={`btn btn-seg ${workspacePrefs.editorLayout === 'split' ? 'btn-active' : ''}`}
                    aria-pressed={workspacePrefs.editorLayout === 'split'}
                    title="Balanced split view"
                    onClick={() => setEditorLayout('split')}
                  >
                    Split
                  </button>
                  <button
                    type="button"
                    className={`btn btn-seg ${workspacePrefs.editorLayout === 'wide' ? 'btn-active' : ''}`}
                    aria-pressed={workspacePrefs.editorLayout === 'wide'}
                    title="Widen editor (62%)"
                    onClick={() => setEditorLayout('wide')}
                  >
                    Wide
                  </button>
                  <button
                    type="button"
                    className={`btn btn-seg ${workspacePrefs.editorLayout === 'focus' ? 'btn-active' : ''}`}
                    aria-pressed={workspacePrefs.editorLayout === 'focus'}
                    title="Full-width editor (Ctrl+Shift+E)"
                    onClick={() => setEditorLayout('focus')}
                  >
                    Focus
                  </button>
                </div>
              </div>
            </div>

            <div className="editor-body-split">
              <div className="editor-code-column">
                <div
                  className="editor-highlight-stack"
                  onMouseLeave={scheduleCloseDiagHover}
                >
                  <div
                    ref={editorScrollViewportRef}
                    className="editor-scroll-viewport"
                    onScroll={() => setHoveredDiagLine(null)}
                  >
                    <div
                      ref={lineGutterRef}
                      className="pattern-line-gutter"
                      aria-hidden="true"
                    >
                      {highlightedLines.map((_, idx) => {
                        const lineNum = idx + 1;
                        const sev = lineSeverityMap.get(lineNum);
                        const diags = lineDiagnosticsMap.get(lineNum);
                        return (
                          <span
                            key={lineNum}
                            className={`gutter-line-num ${sev ? `gutter-line-diag-${sev} gutter-line-has-diag` : ''}`}
                            title={diags ? diags.map((d) => d.message).join('\n') : undefined}
                            onMouseEnter={(e) => {
                              if (!diags) return;
                              const stackRect = e.currentTarget
                                .closest('.editor-highlight-stack')
                                ?.getBoundingClientRect();
                              const rowRect = e.currentTarget.getBoundingClientRect();
                              const topPx = stackRect ? rowRect.bottom - stackRect.top + 2 : 28;
                              openDiagHover(lineNum, topPx);
                            }}
                            onClick={() => {
                              if (diags) {
                                jumpEditorToLine(lineNum);
                              }
                            }}
                          >
                            {sev && (
                              <span
                                className={`gutter-diag-marker gutter-diag-marker-${sev}`}
                                aria-hidden="true"
                              >
                                {sev === 'error' ? '!' : sev === 'warning' ? '?' : 'i'}
                              </span>
                            )}
                            <span>{lineNum}</span>
                          </span>
                        );
                      })}
                    </div>
                    <div className="editor-code-grid">
                      <pre
                        ref={highlightBackdropRef}
                        className="pattern-highlight-backdrop"
                        aria-hidden="true"
                      >
                        {highlightedLines.map((node, idx) => {
                          const sev = lineSeverityMap.get(idx + 1);
                          return (
                            <div
                              key={idx}
                              className={`backdrop-line ${sev ? `backdrop-line-diag-${sev}` : ''}`}
                            >
                              {node}
                            </div>
                          );
                        })}
                      </pre>
                      <textarea
                        ref={textareaRef}
                        className={`pattern-textarea${
                          isModKeyHeld && hoveredLinkLine ? ' pattern-textarea-link-mod' : ''
                        }`}
                        aria-label="Crochet pattern instructions"
                        placeholder={
                          'Paste or type a crochet pattern here, drop a .txt file, or click "Examples" above...\n\nExample:\nHead [tan]:\n1. 6 sc in a magic ring (6)\n2. 6 inc (12)\n3. (sc, inc) x 6 (18)'
                        }
                        spellCheck={false}
                        autoCapitalize="off"
                        autoComplete="off"
                        autoCorrect="off"
                        value={patternText}
                        onMouseMove={(e) => {
                          if (compiled.diagnostics.length === 0 && lineLinksMap.size === 0) return;
                          const ta = textareaRef.current;
                          if (!ta) return;
                          const taRect = ta.getBoundingClientRect();
                          const relY = e.clientY - taRect.top - editorPadTop;
                          const lineNum = Math.floor(relY / editorLineHeight) + 1;
                          if (lineDiagnosticsMap.has(lineNum)) {
                            openDiagHover(lineNum, getLineBottomInStackPx(ta, lineNum));
                            if (hoveredLinkLine !== null) setHoveredLinkLine(null);
                          } else {
                            if (hoveredDiagLine !== null) {
                              scheduleCloseDiagHover();
                            }
                            if (lineLinksMap.has(lineNum)) {
                              openLinkHover(lineNum, getLineBottomInStackPx(ta, lineNum));
                            } else if (hoveredLinkLine !== null) {
                              scheduleCloseLinkHover();
                            }
                          }
                        }}
                        onMouseLeave={() => {
                          if (hoveredDiagLine !== null) scheduleCloseDiagHover();
                          if (hoveredLinkLine !== null) scheduleCloseLinkHover();
                        }}
                        onClick={(e) => {
                          const ta = e.currentTarget;
                          const clickedUrl = findUrlAtOffset(ta.value, ta.selectionStart);
                          if (clickedUrl && (e.ctrlKey || e.metaKey)) {
                            e.preventDefault();
                            window.open(clickedUrl, '_blank', 'noopener,noreferrer');
                            return;
                          }
                          if (clickedUrl) {
                            const lineNum = ta.value.slice(0, ta.selectionStart).split('\n').length;
                            openLinkHover(lineNum, getLineBottomInStackPx(ta, lineNum));
                          } else if (hoveredLinkLine !== null) {
                            setHoveredLinkLine(null);
                          }
                        }}
                        onKeyUp={(e) => {
                          const ta = e.currentTarget;
                          const caretUrl = findUrlAtOffset(ta.value, ta.selectionStart);
                          if (caretUrl) {
                            const lineNum = ta.value.slice(0, ta.selectionStart).split('\n').length;
                            openLinkHover(lineNum, getLineBottomInStackPx(ta, lineNum));
                          } else if (hoveredLinkLine !== null) {
                            setHoveredLinkLine(null);
                          }
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                        }}
                        onDrop={(e) => {
                          const file = e.dataTransfer?.files?.[0];
                          if (
                            file &&
                            (file.name.toLowerCase().endsWith('.txt') || file.type === 'text/plain')
                          ) {
                            e.preventDefault();
                            void loadTxtFile(file);
                          }
                        }}
                        onPaste={(e) => {
                          const ta = e.currentTarget;
                          if (
                            ta.value.trim().length === 0 ||
                            (ta.selectionStart === 0 && ta.selectionEnd === ta.value.length)
                          ) {
                            needsCameraFitRef.current = true;
                            setSoloPieceId(null);
                            setCurrentStep(999999);
                          }
                        }}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          patternTextRef.current = nextVal;
                          setPatternText(nextVal);
                        }}
                      />
                    </div>
                  </div>

                  {hoveredDiagLine && lineDiagnosticsMap.has(hoveredDiagLine.line) && (
                    <div
                      className="editor-diag-popover"
                      style={{ top: `${hoveredDiagLine.topPx}px` }}
                      onMouseEnter={() => {
                        if (hoverCloseTimerRef.current !== null) {
                          window.clearTimeout(hoverCloseTimerRef.current);
                          hoverCloseTimerRef.current = null;
                        }
                      }}
                      onMouseLeave={scheduleCloseDiagHover}
                    >
                      {lineDiagnosticsMap.get(hoveredDiagLine.line)!.map((d, dIdx) => (
                        <div key={dIdx} className="editor-diag-popover-item">
                          <div className={`editor-diag-popover-header diag-${d.severity}`}>
                            <span>
                              {d.severity === 'error'
                                ? 'Stitch Count Mismatch'
                                : d.severity === 'warning'
                                  ? 'Pattern Note'
                                  : 'Compiler Hint'}{' '}
                              (Line {d.line})
                            </span>
                          </div>
                          <div>{d.message}</div>
                          {d.suggestion && (
                            <div style={{ color: 'var(--text-secondary)', fontSize: '0.72rem' }}>
                              {d.suggestion}
                            </div>
                          )}
                          {d.fixAction?.kind === 'update_declared_count' && (
                            <button
                              type="button"
                              className="editor-diag-quickfix-btn"
                              onClick={() =>
                                handleApplyDeclaredCountFix(
                                  d.line,
                                  d.fixAction!.kind === 'update_declared_count'
                                    ? d.fixAction!.expectedCount
                                    : 0
                                )
                              }
                            >
                              Quick Fix: Change declared count to ({d.fixAction.expectedCount})
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {hoveredLinkLine &&
                    !hoveredDiagLine &&
                    lineLinksMap.has(hoveredLinkLine.line) && (
                      <div
                        className="editor-link-popover"
                        style={{ top: `${hoveredLinkLine.topPx}px` }}
                        onMouseEnter={() => {
                          if (linkHoverCloseTimerRef.current !== null) {
                            window.clearTimeout(linkHoverCloseTimerRef.current);
                            linkHoverCloseTimerRef.current = null;
                          }
                        }}
                        onMouseLeave={scheduleCloseLinkHover}
                      >
                        {lineLinksMap.get(hoveredLinkLine.line)!.map((span) => (
                          <a
                            key={`${span.start}-${span.url}`}
                            href={span.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="editor-link-action"
                            title={span.url}
                          >
                            <span className="editor-link-label">
                              Open {formatShortUrlLabel(span.url)} ↗
                            </span>
                            <span className="editor-link-hint">
                              {/Mac|iPhone|iPad/i.test(navigator.platform)
                                ? '⌘+Click'
                                : 'Ctrl+Click'}
                            </span>
                          </a>
                        ))}
                      </div>
                    )}
                </div>

                {(compiled.diagnostics.length > 0 || implicitTurnRows.length > 0) && (
                  <div className="diagnostics-strip" role="status" aria-live="polite">
                    {implicitTurnRows.length > 0 && (
                      <div className="diag-row-action">
                        <span className="diag-item diag-info">
                          <span>Hint:</span>
                          <span>
                            {implicitTurnRows.length} flat row
                            {implicitTurnRows.length === 1 ? '' : 's'} using inferred turn
                          </span>
                        </span>
                        <button
                          type="button"
                          className="editor-diag-quickfix-btn"
                          onClick={handleInsertExplicitTurns}
                        >
                          + Fix {implicitTurnRows.length} Turns
                        </button>
                      </div>
                    )}
                    {compiled.diagnostics.map((d, idx) => (
                      <div key={`${d.line}-${idx}`} className="diag-row-action">
                        <button
                          type="button"
                          className={`diag-item diag-${d.severity}`}
                          onClick={() => jumpEditorToLine(d.line)}
                          title={`Click to jump to Line ${d.line}`}
                        >
                          <span
                            className={`gutter-diag-marker gutter-diag-marker-${d.severity}`}
                            aria-hidden="true"
                          >
                            {d.severity === 'error' ? '!' : d.severity === 'warning' ? '?' : 'i'}
                          </span>
                          <span>
                            {d.severity === 'error'
                              ? 'Mismatch'
                              : d.severity === 'warning'
                                ? 'Note'
                                : 'Hint'}{' '}
                            (L{d.line}): {d.message}
                          </span>
                        </button>
                        {d.fixAction?.kind === 'update_declared_count' && (
                          <button
                            type="button"
                            className="editor-diag-quickfix-btn"
                            style={{ flexShrink: 0, marginBlockStart: 0 }}
                            onClick={() =>
                              handleApplyDeclaredCountFix(
                                d.line,
                                d.fixAction!.kind === 'update_declared_count'
                                  ? d.fixAction!.expectedCount
                                  : 0
                              )
                            }
                          >
                            Fix to ({d.fixAction.expectedCount})
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {effectiveOutlineDock === 'bottom' && !workspacePrefs.outlineCollapsed && (
                <div
                  className="row-resizer"
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="Resize pattern editor and row list (double-click to reset)"
                  data-dragging={draggingAxis === 'row'}
                  onPointerDown={startRowResize}
                  onDoubleClick={() =>
                    setWorkspacePrefs((prev) => ({ ...prev, outlineHeight: 148 }))
                  }
                />
              )}

              <section className="row-outline-section" aria-label="Live row and stitch counts">
                <div className="row-outline-header">
                  <button
                    type="button"
                    className="row-outline-toggle"
                    aria-expanded={!workspacePrefs.outlineCollapsed}
                    onClick={() =>
                      setWorkspacePrefs((prev) => ({
                        ...prev,
                        outlineCollapsed: !prev.outlineCollapsed,
                      }))
                    }
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      style={{
                        transform: workspacePrefs.outlineCollapsed
                          ? 'rotate(-90deg)'
                          : 'rotate(0deg)',
                        transition: 'transform 0.14s ease',
                      }}
                    >
                      <path d="M4 6l4 4 4-4" />
                    </svg>
                    <span>
                      {soloPieceObj
                        ? `${soloPieceObj.name} (${scopeTotalStitches} sts)`
                        : `Row Counts (${totalStitches} sts)`}
                    </span>
                    {errorDiagCount > 0 && (
                      <span className="count-chip count-chip-mismatch">
                        {errorDiagCount} mismatch{errorDiagCount === 1 ? '' : 'es'}
                      </span>
                    )}
                  </button>

                  <div className="row-outline-header-actions">
                    {soloPieceId && (
                      <button
                        type="button"
                        className="btn btn-toolbar-mini"
                        onClick={() => {
                          setSoloPieceId(null);
                          setCurrentStep(999999);
                        }}
                      >
                        Show All
                      </button>
                    )}
                    {!workspacePrefs.outlineCollapsed && canDockOutlineSide && (
                      <button
                        type="button"
                        className="btn btn-toolbar-mini desktop-only-inline"
                        title={
                          effectiveOutlineDock === 'side'
                            ? 'Move row counts below editor'
                            : 'Move row counts beside editor'
                        }
                        onClick={() =>
                          setWorkspacePrefs((prev) => ({
                            ...prev,
                            outlineDock: prev.outlineDock === 'side' ? 'bottom' : 'side',
                          }))
                        }
                      >
                        {effectiveOutlineDock === 'side' ? 'Dock Bottom' : 'Dock Side'}
                      </button>
                    )}
                  </div>
                </div>

                {!workspacePrefs.outlineCollapsed && (
                  <div className="row-outline-body">
                    <ul className="row-pill-list" role="list">
                      {(soloPieceObj ? [soloPieceObj] : compiled.pieces).map((piece) => {
                        const pieceRows = compiled.rows.filter((r) => r.pieceId === piece.id);
                        const firstStitchColor =
                          compiled.stitches[piece.stitchIds[0]]?.colorHex ?? '#38bdf8';

                        return (
                          <li
                            key={piece.id}
                            style={{ display: 'flex', flexDirection: 'column', gap: '0.22rem' }}
                          >
                            {compiled.pieces.length > 1 && (
                              <button
                                type="button"
                                className="piece-group-header"
                                onClick={() => {
                                  setIsPlaying(false);
                                  if (soloPieceId === piece.id) {
                                    setSoloPieceId(null);
                                    setCurrentStep(999999);
                                  } else {
                                    setSoloPieceId(piece.id);
                                    const lastId = piece.stitchIds[piece.stitchIds.length - 1];
                                    if (lastId !== undefined) setCurrentStep(lastId);
                                  }
                                  jumpEditorToLine(piece.sourceLine);
                                }}
                              >
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.4rem',
                                  }}
                                >
                                  <span
                                    className="color-dot"
                                    style={{ backgroundColor: firstStitchColor }}
                                    aria-hidden="true"
                                  />
                                  <span>{piece.name}</span>
                                </span>
                                <span className="count-chip">{piece.stitchIds.length} sts</span>
                              </button>
                            )}
                            {pieceRows.map((row, idx) => {
                              const isCurrent =
                                activeStitch !== null &&
                                activeStitch.id >= row.firstStitchId &&
                                activeStitch.id <= row.lastStitchId;
                              const hasMismatch =
                                row.declaredCount !== null &&
                                compiled.diagnostics.some(
                                  (d) => d.severity === 'error' && d.line === row.sourceLine
                                );

                              return (
                                <button
                                  key={`${row.pieceId}-${row.rowNumber}-${idx}`}
                                  type="button"
                                  className={`row-pill ${isCurrent ? 'row-pill-current' : ''}`}
                                  onClick={() => {
                                    setIsPlaying(false);
                                    setCurrentStep(row.lastStitchId);
                                    jumpEditorToLine(row.sourceLine);
                                  }}
                                >
                                  <span>
                                    {row.label}
                                    {row.implicitTurn && (
                                      <span className="implicit-badge">auto turn</span>
                                    )}
                                  </span>
                                  <span
                                    className={`count-chip ${hasMismatch ? 'count-chip-mismatch' : ''}`}
                                  >
                                    {hasMismatch
                                      ? `${row.emittedStitchCount} != (${row.declaredCount})`
                                      : `${row.emittedStitchCount} sts`}
                                  </span>
                                </button>
                              );
                            })}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </section>
            </div>
          </div>
        </aside>

        <div
          className="col-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize pattern editor and 3D viewport (double-click to reset)"
          data-dragging={draggingAxis === 'col'}
          onPointerDown={startColResize}
          onDoubleClick={() =>
            setWorkspacePrefs((prev) => ({
              ...prev,
              editorLayout: 'split',
              editorWidth: 480,
            }))
          }
        />

        {/* Right Pane: Interactive 3D Viewport */}
        <section className="viewport-pane" aria-label="3D Crochet Viewport">
          <div ref={canvasHostRef} className="viewport-canvas-host" />

          {/* Top Floating HUD */}
          <div className="viewport-top-hud">
            {/* Piece Switcher & Interactive 3D Click-to-Pin */}
            <div className="hud-card">
              {compiled.pieces.length <= 3 ? (
                <div className="segmented-group" role="group" aria-label="Filter pieces">
                  <button
                    type="button"
                    className={`btn btn-seg ${soloPieceId === null ? 'btn-active' : ''}`}
                    onClick={() => {
                      setSoloPieceId(null);
                      setCurrentStep(999999);
                    }}
                  >
                    All ({compiled.pieces.length})
                  </button>
                  {compiled.pieces.length > 1 &&
                    compiled.pieces.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`btn btn-seg ${soloPieceId === p.id ? 'btn-active' : ''}`}
                        onClick={() => {
                          setSoloPieceId(p.id);
                          const lastId = p.stitchIds[p.stitchIds.length - 1];
                          if (lastId !== undefined) setCurrentStep(lastId);
                        }}
                      >
                        {p.name} ({p.stitchIds.length})
                      </button>
                    ))}
                </div>
              ) : (
                <>
                  <label htmlFor={soloPieceSelectId} className="visually-hidden">
                    Select piece to inspect
                  </label>
                  <select
                    id={soloPieceSelectId}
                    className="select-compact"
                    value={soloPieceId ?? ''}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      setSoloPieceId(val);
                      if (val) {
                        const p = compiled.pieces.find((item) => item.id === val);
                        const lastId = p?.stitchIds[p.stitchIds.length - 1];
                        if (lastId !== undefined) setCurrentStep(lastId);
                      } else {
                        setCurrentStep(999999);
                      }
                    }}
                  >
                    <option value="">All Pieces ({compiled.pieces.length})</option>
                    {compiled.pieces.map((p, idx) => (
                      <option key={p.id} value={p.id}>
                        {idx + 1}. {p.name} ({p.stitchIds.length})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-toolbar-compact"
                    onClick={() => {
                      const curIdx = compiled.pieces.findIndex((p) => p.id === soloPieceId);
                      const prevIdx =
                        curIdx <= 0 ? compiled.pieces.length - 1 : curIdx - 1;
                      const p = compiled.pieces[prevIdx];
                      setSoloPieceId(p.id);
                      const lastId = p.stitchIds[p.stitchIds.length - 1];
                      if (lastId !== undefined) setCurrentStep(lastId);
                    }}
                    aria-label="Previous piece"
                    title="Previous piece"
                  >
                    &lsaquo;
                  </button>
                  <button
                    type="button"
                    className="btn btn-toolbar-compact"
                    onClick={() => {
                      const curIdx = compiled.pieces.findIndex((p) => p.id === soloPieceId);
                      const nextIdx =
                        curIdx < 0 || curIdx >= compiled.pieces.length - 1 ? 0 : curIdx + 1;
                      const p = compiled.pieces[nextIdx];
                      setSoloPieceId(p.id);
                      const lastId = p.stitchIds[p.stitchIds.length - 1];
                      if (lastId !== undefined) setCurrentStep(lastId);
                    }}
                    aria-label="Next piece"
                    title="Next piece"
                  >
                    &rsaquo;
                  </button>
                </>
              )}

              {compiled.pieces.length > 1 && (
                <>
                  <label htmlFor={pinPieceSelectId} className="visually-hidden">
                    Pin piece in 3D by clicking a target stitch
                  </label>
                  <select
                    id={pinPieceSelectId}
                    className="select-compact select-pin-piece"
                    title="Pin a piece onto another piece in 3D"
                    value={pinningPieceId ?? ''}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      setPinningPieceId(val);
                      if (val) {
                        setSoloPieceId(null);
                        const pName =
                          compiled.pieces.find((p) => p.id === val)?.name ?? 'Piece';
                        showToast(
                          `Click any stitch on another piece in 3D to attach ${pName} there!`
                        );
                      }
                    }}
                  >
                    <option value="">Pin Piece…</option>
                    {compiled.pieces.slice(1).map((p) => (
                      <option key={p.id} value={p.id}>
                        Pin &ldquo;{p.name}&rdquo; &rarr; Click 3D Stitch
                      </option>
                    ))}
                  </select>
                  {pinningPieceId && (
                    <button
                      type="button"
                      className="btn btn-active btn-toolbar-compact"
                      onClick={() => setPinningPieceId(null)}
                    >
                      Cancel
                    </button>
                  )}
                </>
              )}

              {hasAttachments && (
                <button
                  type="button"
                  className={`btn btn-toolbar-compact ${effectiveExplodedView ? 'btn-active' : ''}`}
                  aria-pressed={effectiveExplodedView}
                  title={
                    effectiveExplodedView
                      ? 'Show assembled pattern with attachments'
                      : 'Exploded view: lay out attached pieces separately'
                  }
                  onClick={handleToggleExplodedView}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="2" y="2" width="4.5" height="4.5" rx="1" />
                    <rect x="9.5" y="2" width="4.5" height="4.5" rx="1" />
                    <rect x="2" y="9.5" width="4.5" height="4.5" rx="1" />
                    <rect x="9.5" y="9.5" width="4.5" height="4.5" rx="1" />
                  </svg>
                  <span>Exploded</span>
                </button>
              )}
            </div>

            {/* Render & Color Controls */}
            <div className="hud-card">
              <div className="segmented-group" role="group" aria-label="3D render mode">
                <button
                  type="button"
                  className={`btn btn-seg ${viewMode === 'yarn' ? 'btn-active' : ''}`}
                  aria-pressed={viewMode === 'yarn'}
                  onClick={() => setViewMode('yarn')}
                >
                  Yarn
                </button>
                <button
                  type="button"
                  className={`btn btn-seg ${viewMode === 'diagram' ? 'btn-active' : ''}`}
                  aria-pressed={viewMode === 'diagram'}
                  onClick={() => setViewMode('diagram')}
                >
                  Diagram
                </button>
              </div>

              <label htmlFor={colorModeSelectId} className="visually-hidden">
                Color coding mode
              </label>
              <select
                id={colorModeSelectId}
                className="select-compact"
                value={colorMode}
                onChange={(e) => setColorMode(e.target.value as ColorSchemeMode)}
              >
                <option value="yarn">Color: Yarn</option>
                <option value="rows">Color: Rows</option>
                <option value="stitch_type">Color: Stitch Type</option>
                <option value="tension">Color: Tension</option>
              </select>

              <button
                type="button"
                className="btn btn-toolbar-compact"
                title="Reset 3D camera framing"
                aria-label="Reset 3D camera"
                onClick={() => viewportRef.current?.fitCameraToVisible()}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M2.5 6.5V3.2h3.3M13.5 9.5v3.3h-3.3" />
                  <path d="M13 5.2A5.5 5.5 0 0 0 3.2 4.3M3 10.8a5.5 5.5 0 0 0 9.8.9" />
                </svg>
                <span className="desktop-only-inline">Reset</span>
              </button>

              <button
                type="button"
                className="btn btn-toolbar-compact"
                {...({ popoverTarget: viewPopoverId } as Record<string, string>)}
              >
                View
              </button>

              <div
                ref={viewPopoverRef}
                id={viewPopoverId}
                className="action-popover"
                {...({ popover: 'auto' } as Record<string, string>)}
              >
                <button
                  type="button"
                  className="popover-item"
                  onClick={() => setLeftHanded((h) => !h)}
                >
                  <span>Handedness</span>
                  <span className="meta-pill">{leftHanded ? 'Left' : 'Right'}</span>
                </button>
                <button
                  type="button"
                  className="popover-item"
                  onClick={() =>
                    setWorkspacePrefs((prev) => ({
                      ...prev,
                      showPieceLabels: !prev.showPieceLabels,
                    }))
                  }
                >
                  <span>3D Piece Labels</span>
                  <span className="meta-pill">
                    {workspacePrefs.showPieceLabels ? 'On' : 'Off'}
                  </span>
                </button>
                {hasAttachments && (
                  <button
                    type="button"
                    className="popover-item"
                    onClick={handleToggleExplodedView}
                  >
                    <span>Exploded View</span>
                    <span className="meta-pill">{effectiveExplodedView ? 'On' : 'Off'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="popover-item mobile-only-flex"
                  onClick={() => setShowGhostFuture((g) => !g)}
                >
                  <span>Ghost Future</span>
                  <span className="meta-pill">{showGhostFuture ? 'On' : 'Off'}</span>
                </button>
                <button
                  type="button"
                  className="popover-item mobile-only-flex"
                  onClick={() => setAutoFollowHook((f) => !f)}
                >
                  <span>Follow Hook</span>
                  <span className="meta-pill">{autoFollowHook ? 'On' : 'Off'}</span>
                </button>
                <button
                  type="button"
                  className="popover-item mobile-only-flex"
                  onClick={() =>
                    setStuffingOverride(!(stuffingOverride ?? (activePiece?.stuffed ?? true)))
                  }
                >
                  <span>Stuffing</span>
                  <span className="meta-pill">
                    {(stuffingOverride ?? (activePiece?.stuffed ?? true)) ? 'On' : 'Off'}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Active Stitch & Hook Insertion Spotlight Card */}
          {activeStitch && (
            <div className="stitch-spotlight-card">
              <div className="spotlight-header">
                <span
                  className="color-dot"
                  style={{ backgroundColor: activeStitch.colorHex }}
                  aria-hidden="true"
                />
                <span>
                  {activePiece?.name ?? 'Piece'} &middot;{' '}
                  {activeRow?.label ?? `Row ${activeStitch.rowNumber}`} &middot;{' '}
                  {activeStitch.isRightSide ? 'Right Side (RS)' : 'Wrong Side (WS)'}
                </span>
              </div>
              <p className="spotlight-main">
                Stitch {displayStepInScope} of {scopeTotalStitches}
                {soloPieceObj ? ` (${soloPieceObj.name})` : ''}: <code>{activeStitch.label}</code>
              </p>
              <p className="spotlight-sub">
                {activeStitch.anchors.length === 0 ? (
                  'Yarn over and pull through loop on hook (unanchored chain).'
                ) : activeStitch.anchors.length === 1 ? (
                  <>
                    Insert hook into{' '}
                    <strong>{SITE_LABELS[activeStitch.anchors[0].site]}</strong> of Stitch #
                    {activeStitch.anchors[0].targetStitchId + 1} (glowing green ring).
                  </>
                ) : (
                  <>
                    Decrease across{' '}
                    <strong>{activeStitch.anchors.length} parent stitches</strong> (#
                    {activeStitch.anchors.map((a) => a.targetStitchId + 1).join(' & #')}).
                  </>
                )}
              </p>
              {activeMilestone && (
                <div className="milestone-callout">
                  <strong>Craft Step:</strong> {activeMilestone.text}
                </div>
              )}
            </div>
          )}

          {/* Color Legend when Stitch Type or Tension Heatmap is active */}
          {colorMode === 'stitch_type' && (
            <div className="legend-card">
              {[
                { key: 'ch', label: 'ch', color: STITCH_TYPE_COLORS.ch },
                { key: 'sl_st', label: 'sl st', color: STITCH_TYPE_COLORS.sl_st },
                { key: 'sc', label: 'sc', color: STITCH_TYPE_COLORS.sc },
                { key: 'inc', label: 'inc', color: STITCH_TYPE_EXTRA_COLORS.inc },
                { key: 'dec', label: 'dec', color: STITCH_TYPE_EXTRA_COLORS.dec },
                { key: 'hdc', label: 'hdc', color: STITCH_TYPE_COLORS.hdc },
                { key: 'dc', label: 'dc', color: STITCH_TYPE_COLORS.dc },
                { key: 'tr', label: 'tr', color: STITCH_TYPE_COLORS.tr },
                { key: 'loop', label: 'BLO/FLO', color: STITCH_TYPE_EXTRA_COLORS.loop },
                ...(compiled.stitches.some(
                  (s) =>
                    s.anchors[0]?.site === 'front_post' || s.anchors[0]?.site === 'back_post'
                )
                  ? [{ key: 'post', label: 'FP/BP', color: STITCH_TYPE_EXTRA_COLORS.post }]
                  : []),
                ...(['cluster', 'bobble', 'puff', 'popcorn'] as const)
                  .filter((k) => compiled.stitches.some((s) => s.kind === k))
                  .map((k) => ({ key: k, label: k, color: STITCH_TYPE_COLORS[k] })),
              ].map((item) => (
                <span
                  key={item.key}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.28rem' }}
                >
                  <span
                    className="color-dot"
                    style={{ backgroundColor: item.color }}
                    aria-hidden="true"
                  />
                  {item.label}
                </span>
              ))}
            </div>
          )}

          {colorMode === 'tension' && (
            <div className="legend-card">
              <span>Blue: Loose/Compressed</span>
              <span>Green: Relaxed (1.0x)</span>
              <span>Red: High Stretch (&gt;1.4x)</span>
            </div>
          )}
        </section>
      </main>

      {/* Bottom Interactive Stitch & Row Scrubber */}
      <footer className="scrubber-bar">
        <div className="transport-buttons">
          <button
            type="button"
            className="btn btn-transport-icon"
            onClick={() => {
              setIsPlaying(false);
              setCurrentStep(scopeMinStep);
            }}
            disabled={clampedStep <= scopeMinStep}
            aria-label="Jump to first stitch"
            title="First stitch"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M3 3h1.8v10H3V3Zm9.8.6L6.2 8l6.6 4.4V3.6Z" />
            </svg>
          </button>

          <button
            type="button"
            className="btn btn-transport"
            onClick={() => stepByRow(-1)}
            disabled={clampedStep <= scopeMinStep}
            title="Previous row"
          >
            &minus;Row
          </button>

          <button
            type="button"
            className="btn btn-transport"
            onClick={() => {
              setIsPlaying(false);
              setCurrentStep(Math.max(scopeMinStep, clampedStep - 1));
            }}
            disabled={clampedStep <= scopeMinStep}
            title="Previous stitch"
          >
            &lsaquo; St
          </button>

          <button
            type="button"
            className="btn btn-primary btn-transport-play"
            onClick={() => {
              if (!isPlaying && clampedStep >= scopeMaxStep) {
                setCurrentStep(scopeMinStep);
              }
              setIsPlaying((p) => !p);
            }}
          >
            {isPlaying ? (
              <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M3.5 3h3v10h-3V3Zm6 0h3v10h-3V3Z" />
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M4.2 2.8 13.2 8l-9 5.2V2.8Z" />
              </svg>
            )}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            className="btn btn-transport"
            onClick={() => {
              setIsPlaying(false);
              setCurrentStep(Math.min(scopeMaxStep, clampedStep + 1));
            }}
            disabled={clampedStep >= scopeMaxStep}
            title="Next stitch"
          >
            St &rsaquo;
          </button>

          <button
            type="button"
            className="btn btn-transport"
            onClick={() => stepByRow(1)}
            disabled={clampedStep >= scopeMaxStep}
            title="Next row"
          >
            +Row
          </button>

          <button
            type="button"
            className="btn btn-transport-icon"
            onClick={() => {
              setIsPlaying(false);
              setCurrentStep(scopeMaxStep);
            }}
            disabled={clampedStep >= scopeMaxStep}
            aria-label="Jump to finished piece"
            title="Finished piece"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M11.2 3H13v10h-1.8V3Zm-8 .6L9.8 8l-6.6 4.4V3.6Z" />
            </svg>
          </button>
        </div>

        <div className="slider-wrap">
          <label htmlFor={sliderId} className="visually-hidden">
            Scrub through stitches
          </label>
          <input
            ref={sliderRef}
            id={sliderId}
            type="range"
            className="stitch-slider"
            min={scopeMinStep}
            max={scopeMaxStep}
            step={1}
            value={clampedStep}
            aria-valuetext={sliderAriaText}
            onChange={(e) => {
              setIsPlaying(false);
              setCurrentStep(Number(e.target.value));
            }}
          />
          <span className="slider-readout">
            {scopeTotalStitches > 0
              ? `${displayStepInScope} / ${scopeTotalStitches}`
              : '0 / 0'}
          </span>
        </div>

        <div className="scrubber-toggles desktop-only-flex">
          <label className="checkbox-label toggle-chip">
            <input
              type="checkbox"
              checked={showGhostFuture}
              onChange={(e) => setShowGhostFuture(e.target.checked)}
            />
            <span>Ghost Future</span>
          </label>

          <label className="checkbox-label toggle-chip">
            <input
              type="checkbox"
              checked={autoFollowHook}
              onChange={(e) => setAutoFollowHook(e.target.checked)}
            />
            <span>Follow Hook</span>
          </label>

          <label className="checkbox-label toggle-chip">
            <input
              type="checkbox"
              checked={stuffingOverride ?? (activePiece?.stuffed ?? true)}
              onChange={(e) => setStuffingOverride(e.target.checked)}
            />
            <span>Stuffing</span>
          </label>
        </div>
      </footer>

      {toastMsg && (
        <div className="toast-banner" role="status" aria-live="polite">
          {toastMsg}
        </div>
      )}

      <ExampleGalleryDialog
        dialogRef={galleryModal.dialogRef}
        activeExampleId={activeExampleId}
        onSelectExample={handleSelectExample}
      />

      <SyntaxGuideDialog dialogRef={guideModal.dialogRef} />

      <AboutCreditsDialog dialogRef={aboutModal.dialogRef} />
    </div>
  );
}
