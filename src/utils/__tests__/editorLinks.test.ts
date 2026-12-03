import { describe, expect, it } from 'vitest';
import {
  extractLineLinksMap,
  extractUrlsInLine,
  findUrlAtOffset,
  formatShortUrlLabel,
} from '../editorLinks';

describe('editorLinks URL extraction & offset lookup', () => {
  it('extracts http(s) URLs from comments and strips trailing prose punctuation', () => {
    const spans1 = extractUrlsInLine(
      '# Source: Adapted from 1918 book — https://www.gutenberg.org/ebooks/52396'
    );
    expect(spans1).toEqual([
      {
        url: 'https://www.gutenberg.org/ebooks/52396',
        start: 35,
        end: 73,
      },
    ]);

    const spans2 = extractUrlsInLine(
      'See (https://example.com/pattern/bunny?v=2). Also http://localhost:5173/app/!'
    );
    expect(spans2.map((s) => s.url)).toEqual([
      'https://example.com/pattern/bunny?v=2',
      'http://localhost:5173/app/',
    ]);
  });

  it('preserves balanced parentheses inside Wikipedia-style URLs', () => {
    const line = '// Reference: https://en.wikipedia.org/wiki/Crochet_(craft), useful guide';
    const spans = extractUrlsInLine(line);
    expect(spans).toHaveLength(1);
    expect(spans[0].url).toBe('https://en.wikipedia.org/wiki/Crochet_(craft)');
  });

  it('ignores non-http(s) schemes', () => {
    const spans = extractUrlsInLine('javascript:alert(1) ftp://files.example.com/a.txt');
    expect(spans).toEqual([]);
  });

  it('builds a 1-based line-to-links map and resolves caret offsets accurately', () => {
    const text = [
      '# Source: https://crochetcoralreef.org/',
      'Rnd 1: 6 sc in a magic ring (6)',
      '// See https://www.gutenberg.org/ebooks/52396 for details',
    ].join('\n');

    const map = extractLineLinksMap(text);
    expect([...map.keys()]).toEqual([1, 3]);
    expect(map.get(1)![0].url).toBe('https://crochetcoralreef.org/');
    expect(map.get(3)![0].url).toBe('https://www.gutenberg.org/ebooks/52396');

    const url1Start = text.indexOf('https://crochetcoralreef.org/');
    expect(findUrlAtOffset(text, url1Start - 1)).toBeNull();
    expect(findUrlAtOffset(text, url1Start)).toBe('https://crochetcoralreef.org/');
    expect(findUrlAtOffset(text, url1Start + 10)).toBe('https://crochetcoralreef.org/');
    expect(findUrlAtOffset(text, url1Start + 'https://crochetcoralreef.org/'.length)).toBe(
      'https://crochetcoralreef.org/'
    );

    const url2Start = text.indexOf('https://www.gutenberg.org/ebooks/52396');
    expect(findUrlAtOffset(text, url2Start + 5)).toBe('https://www.gutenberg.org/ebooks/52396');
    expect(
      findUrlAtOffset(text, url2Start + 'https://www.gutenberg.org/ebooks/52396'.length + 1)
    ).toBeNull();
  });

  it('formats short readable URL labels with host and truncated path', () => {
    expect(formatShortUrlLabel('https://www.gutenberg.org/ebooks/52396')).toBe(
      'gutenberg.org/ebooks/52396'
    );
    expect(formatShortUrlLabel('https://crochetcoralreef.org/')).toBe('crochetcoralreef.org');
    expect(
      formatShortUrlLabel(
        'https://github.com/mrpoundsign/StitchLens/blob/main/src/examples/catalog.ts'
      )
    ).toBe('github.com/mrpoundsign/StitchLens/blob/main/s…');
  });
});
