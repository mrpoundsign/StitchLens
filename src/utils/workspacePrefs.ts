export type EditorLayoutMode = 'split' | 'wide' | 'focus';
export type OutlineDockMode = 'bottom' | 'side';
export type MobilePaneMode = 'editor' | 'viewport' | 'split';

export interface WorkspacePrefs {
  editorWidth: number;
  editorLayout: EditorLayoutMode;
  editorFontSize: number;
  outlineHeight: number;
  outlineCollapsed: boolean;
  outlineDock: OutlineDockMode;
  showPieceLabels: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const STORAGE_KEY_WORKSPACE_PREFS = 'stitchlens.workspacePrefs.v1';

export const DEFAULT_WORKSPACE_PREFS: WorkspacePrefs = {
  editorWidth: 480,
  editorLayout: 'split',
  editorFontSize: 13,
  outlineHeight: 148,
  outlineCollapsed: false,
  outlineDock: 'bottom',
  showPieceLabels: true,
};

export function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function getEditorLineHeight(fontSize: number): number {
  const clamped = clampNumber(fontSize, 11, 18, DEFAULT_WORKSPACE_PREFS.editorFontSize);
  return Math.round(clamped * 1.54);
}

function sanitizePrefs(raw: unknown): WorkspacePrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_WORKSPACE_PREFS };
  }
  const rec = raw as Record<string, unknown>;
  const editorLayout: EditorLayoutMode =
    rec.editorLayout === 'split' || rec.editorLayout === 'wide' || rec.editorLayout === 'focus'
      ? rec.editorLayout
      : DEFAULT_WORKSPACE_PREFS.editorLayout;
  const outlineDock: OutlineDockMode =
    rec.outlineDock === 'bottom' || rec.outlineDock === 'side'
      ? rec.outlineDock
      : DEFAULT_WORKSPACE_PREFS.outlineDock;

  return {
    editorWidth: clampNumber(
      typeof rec.editorWidth === 'number' ? rec.editorWidth : NaN,
      280,
      1200,
      DEFAULT_WORKSPACE_PREFS.editorWidth
    ),
    editorLayout,
    editorFontSize: clampNumber(
      typeof rec.editorFontSize === 'number' ? rec.editorFontSize : NaN,
      11,
      18,
      DEFAULT_WORKSPACE_PREFS.editorFontSize
    ),
    outlineHeight: clampNumber(
      typeof rec.outlineHeight === 'number' ? rec.outlineHeight : NaN,
      72,
      480,
      DEFAULT_WORKSPACE_PREFS.outlineHeight
    ),
    outlineCollapsed:
      typeof rec.outlineCollapsed === 'boolean'
        ? rec.outlineCollapsed
        : DEFAULT_WORKSPACE_PREFS.outlineCollapsed,
    outlineDock,
    showPieceLabels:
      typeof rec.showPieceLabels === 'boolean'
        ? rec.showPieceLabels
        : DEFAULT_WORKSPACE_PREFS.showPieceLabels,
  };
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadWorkspacePrefs(storage?: StorageLike | null): WorkspacePrefs {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return { ...DEFAULT_WORKSPACE_PREFS };
  try {
    const raw = target.getItem(STORAGE_KEY_WORKSPACE_PREFS);
    if (!raw) return { ...DEFAULT_WORKSPACE_PREFS };
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WORKSPACE_PREFS };
  }
}

export function saveWorkspacePrefs(
  prefs: WorkspacePrefs,
  storage?: StorageLike | null
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return false;
  try {
    target.setItem(STORAGE_KEY_WORKSPACE_PREFS, JSON.stringify(sanitizePrefs(prefs)));
    return true;
  } catch {
    return false;
  }
}
