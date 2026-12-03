const EXAMPLE_IDS = [
  'shield_and_sword',
  'capy_head_muzzle',
  'starlight_dragon_plushie',
  'amigurumi_sphere',
  'oval_foot_base',
  'blo_ribbed_basket',
  'rolled_rose_bouquet',
  'granny_square',
  'short_row_bend',
  'hyperbolic_coral',
  'flat_swatch_sampler',
  'vintage_medallion_1918',
];

const waitForViewportReady = () => `(() => {
  const canvas = document.querySelector('.viewport-canvas-host canvas');
  const readout = document.querySelector('.slider-readout')?.textContent?.trim();
  return Boolean(canvas && canvas.width > 0 && canvas.height > 0 && readout && readout !== '0 / 0');
})()`;

function makeExampleShot(id) {
  return {
    name: `${id}.png`,
    url: `/app/?example=${id}`,
    viewport: { width: 960, height: 600, deviceScaleFactor: 1 },
    colorScheme: 'dark',
    localStorage: { 'color-scheme': 'dark' },
    waitForSelector: '.viewport-canvas-host canvas',
    waitForFunction: waitForViewportReady(),
    actions: [
      {
        type: 'eval',
        fn: () => {
          const style = document.createElement('style');
          style.id = 'docshot-solo';
          style.textContent = `
            .app-shell {
              grid-template-rows: 1fr !important;
            }
            .top-header,
            .editor-pane,
            .col-resizer,
            .stitch-spotlight-card,
            .scrubber-bar,
            .piece-3d-label {
              display: none !important;
            }
            .workspace-main {
              grid-template-columns: 1fr !important;
              grid-template-rows: 1fr !important;
            }
            .viewport-pane {
              display: block !important;
              width: 100vw !important;
              height: 100vh !important;
            }
          `;
          document.head.appendChild(style);
          window.dispatchEvent(new Event('resize'));
        },
      },
      { type: 'wait', ms: 160 },
      {
        type: 'eval',
        fn: () => {
          const resetBtn = Array.from(document.querySelectorAll('.hud-card button')).find((b) =>
            b.textContent?.includes('Reset')
          );
          resetBtn?.click();
          const style = document.getElementById('docshot-solo');
          if (style) {
            style.textContent += '\n.viewport-top-hud { display: none !important; }';
          }
        },
      },
    ],
    settleMs: 700,
  };
}

export default {
  appName: 'StitchLens',
  brandBrief: 'CC0 & Public-Domain Starter Pattern 3D Gallery Previews',
  buildDir: 'dist',
  outDir: 'public/screenshots/examples',
  shots: EXAMPLE_IDS.map(makeExampleShot),
};
