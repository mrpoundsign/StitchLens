import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKSPACE_PREFS,
  getEditorLineHeight,
  loadWorkspacePrefs,
  saveWorkspacePrefs,
  STORAGE_KEY_WORKSPACE_PREFS,
  StorageLike,
} from '../workspacePrefs';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('workspacePrefs', () => {
  it('returns defaults when storage is empty or unavailable', () => {
    expect(loadWorkspacePrefs(null)).toEqual(DEFAULT_WORKSPACE_PREFS);
    expect(loadWorkspacePrefs(createMemoryStorage())).toEqual(DEFAULT_WORKSPACE_PREFS);
  });

  it('falls back to defaults on corrupted JSON', () => {
    const storage = createMemoryStorage();
    storage.setItem(STORAGE_KEY_WORKSPACE_PREFS, '{bad-json');
    expect(loadWorkspacePrefs(storage)).toEqual(DEFAULT_WORKSPACE_PREFS);
  });

  it('clamps out-of-range values and sanitizes invalid enums', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      STORAGE_KEY_WORKSPACE_PREFS,
      JSON.stringify({
        editorWidth: 50,
        editorLayout: 'giant',
        editorFontSize: 32,
        outlineHeight: 10,
        outlineCollapsed: true,
        outlineDock: 'floating',
        showPieceLabels: false,
      })
    );
    expect(loadWorkspacePrefs(storage)).toEqual({
      editorWidth: 280,
      editorLayout: 'split',
      editorFontSize: 18,
      outlineHeight: 72,
      outlineCollapsed: true,
      outlineDock: 'bottom',
      showPieceLabels: false,
    });
  });

  it('persists and reloads valid preferences', () => {
    const storage = createMemoryStorage();
    const custom = {
      editorWidth: 640,
      editorLayout: 'wide' as const,
      editorFontSize: 12,
      outlineHeight: 190,
      outlineCollapsed: true,
      outlineDock: 'side' as const,
      showPieceLabels: false,
    };
    expect(saveWorkspacePrefs(custom, storage)).toBe(true);
    expect(loadWorkspacePrefs(storage)).toEqual(custom);
  });

  it('computes crisp integer editor line heights across font sizes', () => {
    expect(getEditorLineHeight(11)).toBe(17);
    expect(getEditorLineHeight(12)).toBe(18);
    expect(getEditorLineHeight(13)).toBe(20);
    expect(getEditorLineHeight(14)).toBe(22);
    expect(getEditorLineHeight(16)).toBe(25);
    expect(getEditorLineHeight(18)).toBe(28);
  });
});
