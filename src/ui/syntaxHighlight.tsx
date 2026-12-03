import { ReactNode } from 'react';
import { isYarnColorPhrase } from '../core/parser/colors';
import { extractUrlsInLine } from '../utils/editorLinks';

function renderTextWithUrls(text: string, keyPrefix: string): ReactNode {
  const spans = extractUrlsInLine(text);
  if (spans.length === 0) return text;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (s.start > cursor) {
      parts.push(text.slice(cursor, s.start));
    }
    parts.push(
      <span key={`${keyPrefix}-u-${i}`} className="syn-url">
        {text.slice(s.start, s.end)}
      </span>
    );
    cursor = s.end;
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

function renderHighlightedClause(text: string, keyPrefix: string): ReactNode[] {
  const tokenRegex =
    /(\[(?:RS|WS|[a-zA-Z0-9\s#_-]+)\]|\b(?:BLO|FLO|PHT|PHD|FP|BP|CC|MR|MC|RS|WS)\b:?|\brep(?:eat)?\.?\s+from\s+\*(?:\s+(?:around|across|\d+\s*times?|once|twice|thrice))?|\b(?:twice|thrice)\b|\b(?:ch|chain|chains|sl\s*st|slip\s+stitch(?:es)?|sc|single\s+crochet(?:s)?|hdc|half\s+double\s+crochet(?:s)?|dc|double\s+crochet(?:s)?|tr|trc|treble|dtr|htr|inc|increase(?:s)?|dec|decrease(?:s)?|invdec|sc2tog|sc3tog|dc2tog|dc3tog|hdc2tog|fpdc|bpdc|fphdc|bphdc|fpsc|bpsc|fptr|bptr|fptrc|bptrc|fphtr|bphtr|fpdtr|bpdtr|fppb|bppb|fppma|bppma|fppa|bppa|bobble|puff|popcorn|cluster|picot|v-st|pb|pa|pma|pad|pd|pe|cad|cadenas?|aum|dism|pht|phd|am|anillo\s+m[aá]gico|magic\s+ring|magic\s+circle|turn|girar|join|unir|sk|skip|saltar)\b|\b\d+\s*(?:sc|hdc|dc|tr|htr|dtr|ch|sl\s*st|inc|dec|pb|pa|pma|pad|pd|cad|aum|dism)\b|(?:x|×|\*)\s*\d+|\brep(?:eat)?(?:\s+(?:this|that|it))?\s*(?:[x×*]\s*)?\d+\s*times?\b|\b\d+\s*times?\b)/gi;

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const lower = token.toLowerCase();
    let cls = 'syn-stitch';
    if (
      lower.startsWith('[') ||
      /^(?:blo|flo|pht|phd|fp|bp|cc|rs|ws)/i.test(lower)
    ) {
      cls = 'syn-modifier';
    } else if (/^(?:x|×|\*)\s*\d+|\d+\s*times?$|^rep(?:eat)?\b|^(?:once|twice|thrice)$/i.test(lower)) {
      cls = 'syn-repeat';
    } else if (/^(?:turn|girar|join|unir|sk|skip|saltar)$/i.test(lower)) {
      cls = 'syn-keyword';
    }
    nodes.push(
      <span key={`${keyPrefix}-t-${tokIdx++}`} className={cls}>
        {token}
      </span>
    );
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function highlightClause(text: string): ReactNode {
  return <>{renderHighlightedClause(text, 'clause')}</>;
}

const HIGHLIGHT_CACHE_LIMIT = 2000;
const highlightLineCache = new Map<string, ReactNode>();

export function highlightPatternLine(
  rawLine: string,
  _lineIndex?: number,
  diagnosticSeverity?: 'error' | 'warning' | 'info'
): ReactNode {
  if (rawLine.length === 0) {
    return '\u00A0';
  }

  const cacheKey = diagnosticSeverity ? `${diagnosticSeverity}\0${rawLine}` : rawLine;
  const cached = highlightLineCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const rendered = computeHighlightedLine(rawLine, diagnosticSeverity);
  if (highlightLineCache.size >= HIGHLIGHT_CACHE_LIMIT) {
    highlightLineCache.clear();
  }
  highlightLineCache.set(cacheKey, rendered);
  return rendered;
}

function computeHighlightedLine(
  rawLine: string,
  diagnosticSeverity?: 'error' | 'warning' | 'info'
): ReactNode {

  // Separate trailing inline comment (" // ..." or " # ..." not hex)
  let mainPart = rawLine;
  let trailingComment = '';

  const slashMatch = rawLine.match(/(\s+\/\/.*)$/);
  const hashMatch = rawLine.match(/(\s+#(?![0-9a-f]{3,6}\b).*)$/i);
  if (slashMatch && slashMatch.index !== undefined) {
    mainPart = rawLine.slice(0, slashMatch.index);
    trailingComment = slashMatch[1];
  } else if (hashMatch && hashMatch.index !== undefined) {
    mainPart = rawLine.slice(0, hashMatch.index);
    trailingComment = hashMatch[1];
  }

  const trimmed = mainPart.trim();

  // 1. Explicit full-line comment (# or //)
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
    return <span className="syn-comment">{renderTextWithUrls(rawLine, 'cm')}</span>;
  }

  // 2. @directive or plain-English Assembly sentence
  if (
    trimmed.startsWith('@') ||
    /^(?:(?:attach|glue|sew|pin)\s+.+\s+(?:to|on|under)\s+|(?:roll|coil)\s+.+\s+into\s+)/i.test(
      trimmed
    )
  ) {
    return (
      <>
        <span className="syn-directive">{mainPart}</span>
        {trailingComment && (
          <span className="syn-comment">{renderTextWithUrls(trailingComment, 'tc')}</span>
        )}
      </>
    );
  }

  // 3. Piece Section Header ("=== Shield ===" or "Legs (make 2):" or "Head [tan]:" or "Ears (make 2)." or "Body")
  const bannerMatch = trimmed.match(/^={2,}\s*(?:piece\s*:\s*)?(.+?)\s*={2,}$/i);
  const colonHeaderMatch = trimmed.match(
    /^([A-Za-z][A-Za-z0-9\s()'_-]{1,40})(?:\[([^\]]+)\])?\s*:\s*$/
  );
  const barePieceHeaderMatch =
    trimmed.match(/^([A-Za-z][A-Za-z0-9\s()'_-]{1,36}\((?:make\s+\d+|\d+\s*x)\))\s*\.?$/i) ??
    trimmed.match(
      /^(Body|Head|Nose|Snout|Muzzle|Torso|Belly|Tail|Ears?|Legs?|Arms?|Wings?|Horns?|Feet|Paws?|Beak|Mane|Fins?|Flippers?|Shell)\.?$/
    );
  if (bannerMatch || colonHeaderMatch || barePieceHeaderMatch) {
    const rawTitle = (
      bannerMatch ? bannerMatch[1] : colonHeaderMatch ? colonHeaderMatch[1] : barePieceHeaderMatch![1]
    ).trim();
    if (!/^(?:row|rnd|round|r\d+|cc|colou?r|note|tip|border|edging)$/i.test(rawTitle)) {
      return (
        <>
          <span className="syn-piece-header">{mainPart}</span>
          {trailingComment && (
            <span className="syn-comment">{renderTextWithUrls(trailingComment, 'tc')}</span>
          )}
        </>
      );
    }
  }

  // 4. Standalone Colour / CC / Border / Natural Yarn Color line
  if (
    /^(?:colou?r\s*:|change\s+colou?r\s+to\b|cc\s*:|border\s*:|edging\s*:)/i.test(trimmed)
  ) {
    const prefixMatch = mainPart.match(
      /^(\s*(?:colou?r\s*:|change\s+colou?r\s+to\b|cc\s*:(?:\s*to\b)?|border\s*:|edging\s*:))/i
    );
    if (prefixMatch) {
      const prefix = prefixMatch[1];
      const rest = mainPart.slice(prefix.length);
      return (
        <>
          <span className="syn-modifier">{prefix}</span>
          {renderHighlightedClause(rest, 'c')}
          {trailingComment && (
            <span className="syn-comment">{renderTextWithUrls(trailingComment, 'tc')}</span>
          )}
        </>
      );
    }
  }

  const naturalColorMatch = mainPart.match(
    /^(\s*(?:(?:start\s+)?(?:use|using|with)|switch\s+to|change\s+to)\s+)([#a-z0-9\s_-]+?)(\s+yarn(?:\s+(?:and|to)\s+(?:crochet|make|chain|work)\b[^()]*)?|\s*)((?:\s*\([^)]*\))?\s*\.?\s*)$/i
  );
  if (naturalColorMatch && isYarnColorPhrase(naturalColorMatch[2])) {
    return (
      <>
        <span className="syn-modifier">{naturalColorMatch[1]}</span>
        <span className="syn-stitch">{naturalColorMatch[2]}</span>
        {naturalColorMatch[3]}
        {naturalColorMatch[4] && (
          <span className="syn-comment">{renderTextWithUrls(naturalColorMatch[4], 'nc')}</span>
        )}
        {trailingComment && (
          <span className="syn-comment">{renderTextWithUrls(trailingComment, 'tc')}</span>
        )}
      </>
    );
  }

  // 5. Row / Round / Numbered Instruction Line (standard + ordinal prefixes like "1 rnd:", "2nd rnd:", "3rd to 5th rnds:")
  const rowHeaderMatch =
    mainPart.match(
      /^(\s*(?:foundation\s*[:.-]|(?:rnds?|rounds?|rows?|r)\s*\d+(?:\s*(?:[-–—&]|\bto\b|\band\b)\s*(?:(?:rnds?|rounds?|rows?|r)\s*)?\d+)?(?:\s*\([^)]*\))?(?:\s*\[(?:RS|WS)\])?(?:\s*[:.-]|\s+)|\d+(?:\s*[-–—]\s*\d+)?\s*[.):-])\s*)(.+)$/i
    ) ??
    mainPart.match(
      /^(\s*\d+(?:st|nd|rd|th)?(?:\s*(?:[-–—&]|\bto\b|\band\b)\s*\d+(?:st|nd|rd|th)?)?\s+(?:rnds?|rounds?|rows?)(?:\s*\([^)]*\))?(?:\s*\[(?:RS|WS)\])?\s*[:.-]\s*)(.+)$/i
    );
  if (rowHeaderMatch) {
    const headerPart = rowHeaderMatch[1];
    let bodyPart = rowHeaderMatch[2];
    let countSuffix = '';

    const countMatch = bodyPart.match(
      /(\s*(?:\(\s*\d+\s*(?:sts?|stitches|pts?|puntos?)?\s*\)|\[\s*\d+\s*(?:sts?|stitches|pts?|puntos?)?\s*\]|—\s*\d+\s*(?:sts?|stitches)|(?:\.\s*|\b)\d+\s+(?:sts|stitches|sc|hdc|dc|tr))\s*\.?\s*)$/i
    );
    if (countMatch && countMatch.index !== undefined) {
      const candidateBody = bodyPart.slice(0, countMatch.index);
      const isShortLeadingChOnly =
        /^\s*(?:ch|chain)\s+\d+\.?\s*$/i.test(candidateBody) &&
        /\b(?:sc|hdc|dc|tr)\s*\.?\s*$/i.test(countMatch[1]);
      if (!isShortLeadingChOnly) {
        countSuffix = countMatch[1];
        bodyPart = candidateBody;
      }
    }

    return (
      <>
        <span className="syn-row-num">{headerPart}</span>
        {diagnosticSeverity && !countSuffix ? (
          <span className={`syn-squiggle syn-squiggle-${diagnosticSeverity}`}>
            {renderHighlightedClause(bodyPart, 'r')}
          </span>
        ) : (
          renderHighlightedClause(bodyPart, 'r')
        )}
        {countSuffix && (
          <span
            className={`syn-count ${
              diagnosticSeverity ? `syn-squiggle syn-squiggle-${diagnosticSeverity}` : ''
            }`}
          >
            {countSuffix}
          </span>
        )}
        {trailingComment && (
          <span className="syn-comment">{renderTextWithUrls(trailingComment, 'tc')}</span>
        )}
      </>
    );
  }

  // 5.5 Bare or yarn-prefixed unnumbered foundation chain or magic ring line ("chain 30", "With MC, ch 2.")
  const strippedFoundation = trimmed
    .replace(/^(?:leaving\s+(?:a\s+)?long\s+(?:end|tail)(?:\s+for\s+sewing)?\s*,\s*)+/i, '')
    .replace(/^(?:(?:start(?:ing)?\s+)?(?:with|using|in)\s+(?:colou?r\s+)?[#a-z0-9\s_-]+?(?:\s+yarn)?\s*,\s*)/i, '');
  if (
    /^(?:(?:ch|chain|chains|cad|cadenas)\s+\d+|\d+\s*(?:ch|chain|chains|cad|cadenas)|\d+\s*(?:sc|dc|pb)\s+in\s+(?:a\s+)?(?:magic\s+ring|mr|mc))\b/i.test(
      strippedFoundation
    )
  ) {
    return (
      <>
        {renderHighlightedClause(mainPart, 'f')}
        {trailingComment && (
          <span className="syn-comment">{renderTextWithUrls(trailingComment, 'tc')}</span>
        )}
      </>
    );
  }

  // 6. Any unrecognized line beginning is parsed as a freeform comment / craft note!
  return (
    <span
      className={`syn-comment ${
        diagnosticSeverity ? `syn-squiggle syn-squiggle-${diagnosticSeverity}` : ''
      }`}
    >
      {renderTextWithUrls(rawLine, 'nt')}
    </span>
  );
}
