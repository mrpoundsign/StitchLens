import { ReactNode, RefObject, useId } from 'react';
import { highlightClause, highlightPatternLine } from './syntaxHighlight';

interface Props {
  dialogRef: RefObject<HTMLDialogElement | null>;
}

type CodeKind = 'clause' | 'line' | 'piece' | 'comment' | 'directive';

function Code({
  kind = 'clause',
  children,
}: {
  kind?: CodeKind;
  children: string;
}) {
  let content: ReactNode;
  switch (kind) {
    case 'piece':
      content = <span className="syn-piece-header">{children}</span>;
      break;
    case 'comment':
      content = <span className="syn-comment">{children}</span>;
      break;
    case 'directive':
      content = <span className="syn-directive">{children}</span>;
      break;
    case 'line':
      content = highlightPatternLine(children);
      break;
    case 'clause':
    default:
      content = highlightClause(children);
      break;
  }
  return <code className="guide-code">{content}</code>;
}

const EDITOR_COLOR_KEY = [
  { label: 'Pieces:', cls: 'syn-piece-header' },
  { label: 'Rnd 1:', cls: 'syn-row-num' },
  { label: '6 sc', cls: 'syn-stitch' },
  { label: 'BLO / [tan]', cls: 'syn-modifier' },
  { label: 'x 6 / repeat', cls: 'syn-repeat' },
  { label: 'turn / skip', cls: 'syn-keyword' },
  { label: '(24)', cls: 'syn-count' },
  { label: '@attach / Sew', cls: 'syn-directive' },
  { label: '# Note', cls: 'syn-comment' },
];

export function SyntaxGuideDialog({ dialogRef }: Props) {
  const titleId = useId();

  return (
    <dialog
      ref={dialogRef}
      className="modal-sheet"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-header">
        <h2 id={titleId}>Pattern Syntax &amp; Shorthand Guide</h2>
        <form method="dialog">
          <button type="submit" className="btn" autoFocus>
            Close
          </button>
        </form>
      </div>

      <div className="dialog-body" style={{ fontSize: '0.86rem' }}>
        <p className="guide-intro">
          <strong>StitchLens</strong> accepts both standard Craft Yarn Council patterns and casual
          Word/notebook shorthand—no programming required. Examples below match the live editor
          highlighting:
        </p>

        <div className="guide-legend" aria-label="Editor syntax color key">
          <span className="guide-legend-title">Editor Key:</span>
          {EDITOR_COLOR_KEY.map((item) => (
            <span key={item.label} className={`guide-legend-pill ${item.cls}`}>
              <span className="guide-legend-dot" aria-hidden="true" />
              <span>{item.label}</span>
            </span>
          ))}
        </div>

        <div className="guide-sections">
          <section className="guide-section guide-section--amber">
            <div className="guide-section-header">
              <span className="guide-step-badge" aria-hidden="true">
                1
              </span>
              <h3>Rows, Rounds &amp; Multi-Piece Headers</h3>
            </div>
            <ul className="guide-list">
              <li>
                <strong>Pieces:</strong> End a title line with a colon (e.g.{' '}
                <Code kind="piece">Shield [royal]:</Code>, <Code kind="piece">Legs 4x:</Code>,{' '}
                <Code kind="piece">Head [tan]:</Code>). Leading titles or notes before the first
                header—and empty container headers before sub-pieces—attach cleanly without creating
                an empty 0-stitch piece.
              </li>
              <li>
                <strong>Numbered Lines:</strong> <Code kind="line">Rnd 1: ...</Code>,{' '}
                <Code kind="line">Row 2: ...</Code>,{' '}
                <Code kind="line">Rnds 5-8: 24 sc (24)</Code>, or plain numbered lists like{' '}
                <Code kind="line">3. Chain, turn, 2 inc (4)</Code>.
              </li>
              <li>
                <strong>Smart Flat-Row Memory:</strong> Once a piece uses{' '}
                <Code kind="clause">turn</Code>, later rows automatically remember to{' '}
                <Code kind="clause">ch 1, turn</Code> even if you omit typing it!
              </li>
            </ul>
          </section>

          <section className="guide-section guide-section--sky">
            <div className="guide-section-header">
              <span className="guide-step-badge" aria-hidden="true">
                2
              </span>
              <h3>Supported Stitches &amp; Shaping</h3>
            </div>
            <ul className="guide-list">
              <li>
                <strong>Basic Stitches:</strong> <Code>ch</Code> (or <Code>Chain</Code>),{' '}
                <Code>sl st</Code>, <Code>sc</Code>, <Code>hdc</Code>, <Code>dc</Code>,{' '}
                <Code>tr</Code>, <Code>V-st</Code>, <Code>picot</Code>, <Code>bobble</Code>,{' '}
                <Code>puff</Code>, <Code>popcorn</Code>.
              </li>
              <li>
                <strong>Increases, Clusters &amp; Decreases:</strong> <Code>inc</Code>,{' '}
                <Code>2 inc</Code>, <Code>3 sc in same st</Code>,{' '}
                <Code>2 hdc in next 2 st</Code>, <Code>+</Code>-separated clusters (
                <Code>hdc + 2 dc + trc + 2 dc + hdc in next st</Code>), and <Code>dec</Code> /{' '}
                <Code>invdec</Code> / <Code>sc2tog</Code> / <Code>dc2tog</Code>.
              </li>
              <li>
                <strong>Web-Pattern Phrasing &amp; Repeats:</strong> Natural web copy/paste
                phrasing like <Code>start 6 sc in a magic ring</Code>,{' '}
                <Code>sc in all 6 st</Code>, <Code>sc in next 3 st</Code>, <Code>inc 6 times</Code>,{' '}
                <Code>(sc in next 2 st, dec) repeat 2 times</Code>, <Code>repeat 10 st</Code>,{' '}
                <Code>repeat this 3 times</Code>, and inline descriptive prefixes before a colon
                (e.g. <Code>going through both layers: sc in next 3 st</Code>).
              </li>
              <li>
                <strong>Spurs, Cutouts &amp; Multi-Prong Joins:</strong> Supports mid-round chain
                spurs (
                <Code>
                  ch 6, start in second ch from hook, sc in next 5 st, slst in the 8th stitch of
                  the last round
                </Code>
                ), flat-row cutouts (<Code>ch 9, skip next 9 st</Code>), and multi-part prong
                joins (<Code>sc in next 2 st on the third toe</Code>,{' '}
                <Code>sc in next 3 st on the big feather part</Code>).
              </li>
              <li>
                <strong>Loops &amp; Posts:</strong> <Code>BLO</Code> (back loop only),{' '}
                <Code>FLO</Code> (front loop only), <Code>FPdc</Code> / <Code>BPdc</Code>{' '}
                (front/back post), <Code>in next ch-2 sp</Code>,{' '}
                <Code>working on opposite side of ch</Code> (3D ovals).
              </li>
              <li>
                <strong>Borders:</strong>{' '}
                <Code kind="line">CC: to grey, sc a border around and do 2 sc at the corners</Code>{' '}
                walks all 4 edges of a flat panel!
              </li>
            </ul>
          </section>

          <section className="guide-section guide-section--violet">
            <div className="guide-section-header">
              <span className="guide-step-badge" aria-hidden="true">
                3
              </span>
              <h3>Comments &amp; Non-Instruction Notes</h3>
            </div>
            <ul className="guide-list">
              <li>
                <strong>Freeform Prose Notes:</strong> Any line that doesn&rsquo;t start with a
                row/round number, piece header (<Code kind="piece">Name:</Code>), or color/assembly
                command is automatically parsed as a comment/craft note—so you can type freeform
                notes and reminders anywhere!
              </li>
              <li>
                <strong>Explicit &amp; Inline Comments:</strong> Start any line with{' '}
                <Code kind="comment">#</Code> or <Code kind="comment">//</Code> (e.g.{' '}
                <Code kind="comment"># Hook: 4.0mm, worsted yarn</Code>), add an inline comment at
                the end of a row (<Code kind="line">7. 10 sc (10) // straight sides</Code>), or keep
                inline parenthetical remarks like <Code kind="comment">(photo 3)</Code> or{' '}
                <Code kind="comment">(doesn&rsquo;t count as st)</Code>—they are stripped
                automatically without breaking stitch counts.
              </li>
              <li>
                <strong>Timeline Craft Milestones:</strong> Lines starting with{' '}
                <Code kind="comment">Note: ...</Code>, <Code kind="comment">Tip: ...</Code>,{' '}
                <Code kind="comment">Embroider...</Code>,{' '}
                <Code kind="comment">Attach the eyes...</Code> (safety eyes),{' '}
                <Code kind="comment">Stuff...</Code>, <Code kind="comment">Fasten off</Code>, or
                freeform notes appear as helpful callout cards in the 3D scrubber when you reach
                that step.
              </li>
            </ul>
          </section>

          <section className="guide-section guide-section--emerald">
            <div className="guide-section-header">
              <span className="guide-step-badge" aria-hidden="true">
                4
              </span>
              <h3>Colorwork, Assembly &amp; &ldquo;Glue&rdquo; Instructions</h3>
            </div>
            <ul className="guide-list">
              <li>
                <strong>Color Changes:</strong> Whole-row <Code kind="line">CC: to gold</Code>,{' '}
                <Code kind="line">Colour: Golden Brown</Code>, natural yarn lines like{' '}
                <Code kind="line">Use dark pink yarn</Code>,{' '}
                <Code kind="line">Start with green yarn and crochet a chain</Code>,{' '}
                <Code kind="line">Change to blue yarn (photo 3-4)</Code>, or{' '}
                <Code kind="line">Switch to brown yarn</Code>, and mid-round tapestry tags like{' '}
                <Code>8 sc, [brown] 6 sc, [tan] 10 sc</Code>.
              </li>
              <li>
                <strong>Plain-English Assembly &amp; 3D Click-to-Pin:</strong>
                <ul className="guide-sublist">
                  <li>
                    <Code kind="line">Attach Left Ear to left of Head at Rnd 4</Code> (supports{' '}
                    <Code kind="directive">left</Code>, <Code kind="directive">right</Code>,{' '}
                    <Code kind="directive">front</Code>, <Code kind="directive">back</Code>,{' '}
                    <Code kind="directive">top-left</Code>, <Code kind="directive">top-right</Code>,
                    or an exact <Code kind="directive">Stitch 6</Code>)
                  </li>
                  <li>
                    <Code>Join the edges: 17 slst ... to crochet the first and last rows together</Code>{' '}
                    wraps a flat ribbed panel into a 3D cylindrical tube or gathered beanie when
                    followed by crown-closing instructions
                  </li>
                  <li>
                    <strong>Interactive 3D Pinning:</strong> In any multi-piece pattern, use{' '}
                    <strong>Pin in 3D</strong> in the viewport bar and click directly on any stitch
                    in the 3D model to snap a piece there and auto-write the{' '}
                    <Code kind="directive">Attach ...</Code> line!
                  </li>
                  <li>
                    <Code kind="line">Roll Rose Strip into a flower on Stem</Code> (rolls flat
                    flower strips into 3D buds on a floral wire stem)
                  </li>
                  <li>
                    <Code kind="line">Glue Calyx under flower on Stem</Code> /{' '}
                    <Code kind="line">Glue Leaf to middle of Stem</Code>
                  </li>
                </ul>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </dialog>
  );
}
