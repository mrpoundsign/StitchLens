const FIXED_UPDATED_AT = 1796250000000;

const SHIELD_AND_SWORD_PATTERN = `Shield [royal]:
1. Ch 2, sc in 2nd ch from hook (1)
2. Chain, turn, inc (2)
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

Sword [silver]:
@place 11 -1 0
1. 6 sc in a magic ring (6)
2. [sc, inc] x 3 (9)
3-8. 9 sc (9)
9. CC: to gold, FLO 9 hdc (9)
10. CC: to royal, BLO [sc, dec] x 3 (6)
11-13. 6 sc (6)
Glue or sew sword and shield props onto character`;

const CAPY_HEAD_MUZZLE_PATTERN = `Head [tan]:
Rnd 1: 6 sc in a magic ring (6)
Rnd 2: 6 inc (12)
Rnd 3: [sc, inc] x 6 (18)
Rnd 4: [2 sc, inc] x 6 (24)
Rnd 5: 8 sc, [brown] 5 sc, [tan] 11 sc (24)
Rnd 6: 8 sc, [brown] 6 sc, [tan] 10 sc (24)
Rnd 7: 9 sc, [brown] 6 sc, [tan] 9 sc (24)
Rnd 8: 9 sc, [brown] 5 sc, [tan] 10 sc (24)
Rnd 9: [2 sc, dec] x 6 (18)
Rnd 10: [sc, dec] x 6 (12)
Stuff firmly before closing
Rnd 11: 6 dec (6)

Left Ear [chestnut]:
Rnd 1: 6 sc in a magic ring (6)
Rnd 2: [sc, inc] x 3 (9)
Rnd 3: 9 sc (9)

Right Ear [chestnut]:
Rnd 1: 6 sc in a magic ring (6)
Rnd 2: [sc, inc] x 3 (9)
Rnd 3: 9 sc (9)

Attach Left Ear to left of Head at Rnd 4
Attach Right Ear to right of Head at Rnd 4`;

const GRANNY_SQUARE_UK_PATTERN = `Granny Square [gold]:
@stuffed false
Foundation: ch 4, join with sl st to first ch to form a ring
Rnd 1: ch 3, 2 tr in ring, ch 2, [3 tr in ring, ch 2] x 3, join
Rnd 2: CC: to coral, ch 3, (2 tr, ch 2, 3 tr) in next ch-2 sp, ch 1, [(3 tr, ch 2, 3 tr) in next ch-2 sp, ch 1] x 3, join`;

const DIAGNOSTICS_MISMATCH_PATTERN = `Plushie Body [sky]:
Rnd 1: 6 sc in a magic ring (6)
Rnd 2: 6 inc (12)
Rnd 3: [sc, inc] x 6 (20)
Rnd 4: [2 sc, inc] x 6 (24)
Rnd 5: 24 sc (24)
Rnd 6: [2 sc, dec] x 6 (18)
Rnd 7: [sc, dec] x 6 (12)
Stuff firmly before closing
Rnd 8: 6 dec (6)
Mystery row with no valid stitches`;

function buildBufferStore({ activeBufferId, activeOverride }) {
  const baseBuffers = [
    {
      id: 'buf-shield',
      name: 'Crest Shield & Sword',
      patternText: SHIELD_AND_SWORD_PATTERN,
      dialect: 'US',
      updatedAt: FIXED_UPDATED_AT,
      sourceExampleId: 'shield_and_sword',
    },
    {
      id: 'buf-capy',
      name: 'Plushie Head + Ears',
      patternText: CAPY_HEAD_MUZZLE_PATTERN,
      dialect: 'US',
      updatedAt: FIXED_UPDATED_AT - 1000,
      sourceExampleId: 'capy_head_muzzle',
    },
    {
      id: 'buf-granny-uk',
      name: 'Granny Square (UK)',
      patternText: GRANNY_SQUARE_UK_PATTERN,
      dialect: 'UK',
      updatedAt: FIXED_UPDATED_AT - 2000,
      sourceExampleId: null,
    },
  ];

  const buffers = activeOverride ? [activeOverride, ...baseBuffers] : baseBuffers;

  return JSON.stringify({
    version: 1,
    activeBufferId,
    buffers,
    legacyMigrated: true,
  });
}

const waitForViewportReady = (expectedText = '') => {
  const escaped = JSON.stringify(expectedText);
  return `(() => {
    const canvas = document.querySelector('.viewport-canvas-host canvas');
    const readout = document.querySelector('.slider-readout')?.textContent?.trim();
    const textareaVal = document.querySelector('.pattern-textarea')?.value || '';
    const hasText = ${escaped} ? textareaVal.includes(${escaped}) : true;
    return Boolean(canvas && canvas.width > 0 && canvas.height > 0 && readout && readout !== '0 / 0' && hasText);
  })()`;
};

export default {
  appName: 'StitchLens',
  brandBrief:
    'Web SPA (React + Three.js), Obsidian Slate + Electric Sky (#38bdf8) + Emerald Mint (#34d399), light/dark dual theme',
  buildDir: 'dist',
  outDir: 'docs/screenshots',
  shots: [
    {
      name: 'app-laptop-1280-dark.png',
      url: '/app/?example=shield_and_sword',
      viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
      colorScheme: 'dark',
      localStorage: {
        'color-scheme': 'dark',
        'stitchlens.buffers.v1': buildBufferStore({ activeBufferId: 'buf-shield' }),
      },
      waitForSelector: '.viewport-canvas-host canvas',
      waitForFunction: waitForViewportReady('Shield [royal]'),
      settleMs: 700,
    },
    {
      name: 'app-desktop-1440-dark.png',
      url: '/app/?example=capy_head_muzzle',
      viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      colorScheme: 'dark',
      localStorage: {
        'color-scheme': 'dark',
        'stitchlens.buffers.v1': buildBufferStore({ activeBufferId: 'buf-capy' }),
      },
      waitForSelector: '.viewport-canvas-host canvas',
      waitForFunction: waitForViewportReady('Head [tan]'),
      settleMs: 700,
    },
    {
      name: 'app-desktop-1440-light.png',
      url: '/app/?example=capy_head_muzzle',
      viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      colorScheme: 'light',
      localStorage: {
        'color-scheme': 'light',
        'stitchlens.buffers.v1': buildBufferStore({ activeBufferId: 'buf-capy' }),
      },
      waitForSelector: '.viewport-canvas-host canvas',
      waitForFunction: waitForViewportReady('Head [tan]'),
      settleMs: 700,
    },
    {
      name: 'app-diagnostics-1280-dark.png',
      url: '/app/',
      viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
      colorScheme: 'dark',
      localStorage: {
        'color-scheme': 'dark',
        'stitchlens.buffers.v1': buildBufferStore({
          activeBufferId: 'buf-diag',
          activeOverride: {
            id: 'buf-diag',
            name: 'Debug WIP Body',
            patternText: DIAGNOSTICS_MISMATCH_PATTERN,
            dialect: 'US',
            updatedAt: FIXED_UPDATED_AT + 1000,
            sourceExampleId: null,
          },
        }),
      },
      waitForSelector: '.diagnostics-strip',
      waitForFunction: waitForViewportReady('Plushie Body [sky]'),
      settleMs: 700,
    },
    {
      name: 'app-diagram-mode-1440-dark.png',
      url: '/app/?example=blo_ribbed_basket',
      viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      colorScheme: 'dark',
      localStorage: {
        'color-scheme': 'dark',
        'stitchlens.buffers.v1': buildBufferStore({ activeBufferId: 'buf-shield' }),
      },
      waitForSelector: '.viewport-canvas-host canvas',
      waitForFunction: waitForViewportReady('Basket [oatmeal]'),
      actions: [
        {
          type: 'eval',
          fn: () => {
            const btns = Array.from(document.querySelectorAll('.hud-card button'));
            const diagBtn = btns.find((b) => b.textContent?.includes('Diagram'));
            if (diagBtn) diagBtn.click();
          },
        },
        {
          type: 'select',
          selector: '.hud-card select:has(option[value="stitch_type"])',
          value: 'stitch_type',
        },
        {
          type: 'eval',
          fn: () => {
            const slider = document.querySelector('input[type="range"].stitch-slider');
            if (!slider) return;
            const max = Number(slider.max || 100);
            const target = Math.max(1, Math.floor(max * 0.7));
            const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            desc?.set?.call(slider, String(target));
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            slider.dispatchEvent(new Event('change', { bubbles: true }));
          },
        },
      ],
      settleMs: 700,
    },
    {
      name: 'app-editor-expanded-1280-dark.png',
      url: '/app/?example=shield_and_sword',
      viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
      colorScheme: 'dark',
      localStorage: {
        'color-scheme': 'dark',
        'stitchlens.buffers.v1': buildBufferStore({ activeBufferId: 'buf-shield' }),
        'stitchlens.workspacePrefs.v1': JSON.stringify({
          editorWidth: 480,
          editorLayout: 'wide',
          editorFontSize: 12,
          outlineHeight: 148,
          outlineCollapsed: true,
          outlineDock: 'bottom',
          showPieceLabels: true,
        }),
      },
      waitForSelector: '.viewport-canvas-host canvas',
      waitForFunction: waitForViewportReady('Shield [royal]'),
      settleMs: 700,
    },
    {
      name: 'app-mobile-390-dark.png',
      url: '/app/?example=amigurumi_sphere',
      viewport: { width: 390, height: 844, deviceScaleFactor: 2 },
      mobile: true,
      colorScheme: 'dark',
      localStorage: {
        'color-scheme': 'dark',
        'stitchlens.buffers.v1': buildBufferStore({ activeBufferId: 'buf-capy' }),
      },
      waitForSelector: '.viewport-canvas-host canvas',
      waitForFunction: waitForViewportReady('Sphere [sky]'),
      settleMs: 700,
    },
  ],
};
