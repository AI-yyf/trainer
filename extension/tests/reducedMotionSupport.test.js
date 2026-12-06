'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Reduced motion is a per-stylesheet contract.
 *
 * The motion tokens are not neutralised globally, so a sheet that animates
 * has to carry its own `prefers-reduced-motion` fallback — the same way the
 * forced-colors sheet restores what that mode drops. These two sheets animate
 * (rows enter with a real move, disclosure chevrons rotate, the search field
 * eases its ring) and had no fallback at all, so a learner who asks for
 * reduced motion still got the movement.
 */

const sectionsDir = path.resolve(__dirname, '..', 'webview', 'src', 'styles', 'sections');
const SHEETS = ['views-panes.css', 'code-block-with-copy-button.css'];

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** Every (selector, body) pair in a stylesheet, at any nesting depth. */
function rules(css) {
  const cleaned = stripComments(css);
  const found = [];
  const stack = [];
  let start = 0;
  for (let index = 0; index < cleaned.length; index += 1) {
    const character = cleaned[index];
    if (character === '{') {
      stack.push({ selector: cleaned.slice(start, index).trim(), bodyStart: index + 1 });
      start = index + 1;
    } else if (character === '}') {
      const frame = stack.pop();
      if (frame) {
        found.push({ selector: frame.selector, body: cleaned.slice(frame.bodyStart, index) });
      }
      start = index + 1;
    }
  }
  return found;
}

function selectorParts(selector) {
  return selector
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function blockBody(css, opening) {
  const cleaned = stripComments(css);
  const index = cleaned.indexOf(opening);
  if (index < 0) return null;
  const braceAt = cleaned.indexOf('{', index);
  if (braceAt < 0) return null;
  let depth = 0;
  for (let cursor = braceAt; cursor < cleaned.length; cursor += 1) {
    if (cleaned[cursor] === '{') depth += 1;
    else if (cleaned[cursor] === '}') {
      depth -= 1;
      if (depth === 0) return cleaned.slice(braceAt + 1, cursor);
    }
  }
  return null;
}

function declaredValue(body, property) {
  const match = body.match(new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;}]+)`));
  return match ? match[1].trim() : null;
}

/** `transition: none` / `animation: none` is the fallback, not motion. */
function moves(value) {
  return value !== null && !/^none\b/.test(value);
}

function animatedSelectors(css) {
  const found = new Set();
  for (const rule of rules(css)) {
    if (!moves(declaredValue(rule.body, 'transition')) && !moves(declaredValue(rule.body, 'animation'))) {
      continue;
    }
    for (const part of selectorParts(rule.selector)) {
      if (!part.startsWith('@')) found.add(part);
    }
  }
  return found;
}

for (const sheet of SHEETS) {
  test(`${sheet} neutralises everything it animates when motion is reduced`, () => {
    const css = fs.readFileSync(path.join(sectionsDir, sheet), 'utf8');
    const fallback = blockBody(css, '@media (prefers-reduced-motion: reduce)');
    assert.ok(fallback, `${sheet} has a prefers-reduced-motion block of its own`);

    const animated = animatedSelectors(css);
    assert.ok(animated.size > 0, `${sheet} animates something, so the block is not vacuous`);
    for (const selector of animated) {
      assert.ok(
        fallback.includes(selector),
        `${sheet}: "${selector}" moves and is not neutralised when the learner asks for reduced motion`,
      );
    }
  });
}
