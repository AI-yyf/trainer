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

const sectionsDir = path.resolve(__dirname, '..', 'webview', 'src', 'styles');
const TARGETS = ['features/library', 'primitives/code-block.css'];

function readTargetCss(target) {
  const full = path.join(sectionsDir, target);
  if (fs.statSync(full).isDirectory()) {
    return fs
      .readdirSync(full)
      .filter((name) => name.endsWith('.css'))
      .sort()
      .map((name) => fs.readFileSync(path.join(full, name), 'utf8'))
      .join('\n');
  }
  return fs.readFileSync(full, 'utf8');
}

function combinedReducedMotionBody(css) {
  const cleaned = stripComments(css);
  const bodies = [];
  const opening = '@media (prefers-reduced-motion: reduce)';
  let cursor = 0;
  while (cursor < cleaned.length) {
    const index = cleaned.indexOf(opening, cursor);
    if (index < 0) break;
    const braceAt = cleaned.indexOf('{', index);
    if (braceAt < 0) break;
    let depth = 0;
    let end = braceAt;
    for (; end < cleaned.length; end += 1) {
      if (cleaned[end] === '{') depth += 1;
      else if (cleaned[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    bodies.push(cleaned.slice(braceAt + 1, end));
    cursor = end + 1;
  }
  return bodies.length > 0 ? bodies.join('\n') : null;
}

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

for (const sheet of TARGETS) {
  test(`${sheet} neutralises everything it animates when motion is reduced`, () => {
    const css = readTargetCss(sheet);
    const fallback = combinedReducedMotionBody(css);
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
