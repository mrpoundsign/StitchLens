export interface EditorLinkSpan {
  url: string;
  start: number;
  end: number;
}

const RAW_URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;

function countChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === ch) count++;
  }
  return count;
}

function trimTrailingUrlPunctuation(raw: string): string {
  let candidate = raw;
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1];
    if ('.,;:!?'.includes(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === ')' && countChar(candidate, ')') > countChar(candidate, '(')) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === ']' && countChar(candidate, ']') > countChar(candidate, '[')) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === '}' && countChar(candidate, '}') > countChar(candidate, '{')) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    break;
  }
  return candidate;
}

/**
 * Extracts validated http(s) URL spans on a single pattern editor line.
 */
export function extractUrlsInLine(line: string): EditorLinkSpan[] {
  const spans: EditorLinkSpan[] = [];
  RAW_URL_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RAW_URL_REGEX.exec(line)) !== null) {
    const candidate = trimTrailingUrlPunctuation(match[0]);
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      spans.push({
        url: candidate,
        start: match.index,
        end: match.index + candidate.length,
      });
    } catch {
      // Ignore malformed URLs
    }
  }
  return spans;
}

/**
 * Maps 1-based editor line numbers to all validated http(s) links on that line.
 */
export function extractLineLinksMap(text: string): Map<number, EditorLinkSpan[]> {
  const map = new Map<number, EditorLinkSpan[]>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const spans = extractUrlsInLine(lines[i]);
    if (spans.length > 0) {
      map.set(i + 1, spans);
    }
  }
  return map;
}

/**
 * Returns the http(s) URL at the given 0-based text offset, or null if none.
 */
export function findUrlAtOffset(text: string, offset: number): string | null {
  if (offset < 0 || offset > text.length) return null;
  const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const nextNewline = text.indexOf('\n', offset);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  const line = text.slice(lineStart, lineEnd).replace(/\r$/, '');
  const col = offset - lineStart;
  for (const span of extractUrlsInLine(line)) {
    if (col >= span.start && col <= span.end) {
      return span.url;
    }
  }
  return null;
}

/**
 * Formats a concise readable label (host + trimmed path) for the link popover button.
 */
export function formatShortUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.host.replace(/^www\./i, '');
    const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
    const full = `${host}${path}${parsed.search}${parsed.hash}`;
    return full.length > 46 ? `${full.slice(0, 45)}…` : full;
  } catch {
    return url.length > 46 ? `${url.slice(0, 45)}…` : url;
  }
}
