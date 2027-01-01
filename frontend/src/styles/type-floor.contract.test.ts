// Text got too small one literal at a time, down to 8px. Below body size, a font size is a ramp
// token, so the ramp's smallest step is the smallest text in the app (design-language "Type ramp").
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');

/** An initial or a count inside a fixed circle: the circle sets its size. */
const IN_A_CIRCLE = [
  '.hdr-swap',
  '.hdr-sync-badge',
  '.hdr-people .av',
  '.hdr-minitrip .hdr-sync-badge',
  '.map-badge[data-order]::before',
  '.hero-task-hd .wp-av',
  '.file-preview-zoom',
  '.tsk-kid-who .wp-av',
  '.tsk-who-mini',
  '.wp-listrow-title .tsk-who-row, .note-item-b .tsk-who-row',
];

function smallLiterals(): string[] {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('.css'),
  );
  return files.flatMap((file) => {
    const css = readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => {
        const size = /font-size:\s*([\d.]+)(px|rem)/.exec(body);
        return size !== null && Number(size[1]) * (size[2] === 'rem' ? 16 : 1) < 15;
      })
      .map(([, selector]) => selector.trim().replace(/\s+/g, ' '));
  });
}

describe('small text', () => {
  it('comes from the type ramp, never from a literal size', () => {
    expect(smallLiterals().filter((selector) => !IN_A_CIRCLE.includes(selector))).toEqual([]);
  });

  it('keeps no exception that is no longer used', () => {
    const used = smallLiterals();
    expect(IN_A_CIRCLE.filter((selector) => !used.includes(selector))).toEqual([]);
  });
});
