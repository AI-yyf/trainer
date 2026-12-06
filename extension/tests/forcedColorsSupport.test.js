'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * High-contrast support is a stylesheet contract, not a component contract.
 *
 * Windows High Contrast replaces every colour, background, border and outline
 * with a system palette and drops shadows. Two kinds of rule in this
 * stylesheet stop working there and have no way to announce it: a focus
 * indicator that is not an outline (a shadow is dropped; a tint or a border
 * change becomes the same system colour as everything around it), and an icon
 * painted as a masked background (the background becomes the page colour, so
 * the glyph dissolves). Both are restored in styles/sections/forced-colors.css,
 * and this gate keeps that file honest when the rules it covers are added or
 * renamed.
 */

const webviewRoot = path.resolve(__dirname, '..', 'webview', 'src');
const sectionsDir = path.join(webviewRoot, 'styles', 'sections');
const FORCED_COLORS_FILE = 'forced-colors.css';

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
        found.push({
          selector: frame.selector,
          body: cleaned.slice(frame.bodyStart, index),
        });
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

/** The text inside the block that starts with `opening`, or null. */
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

/** The stylesheet order the bundle actually uses. */
function cascadeOrder() {
  const bootstrap = fs.readFileSync(path.join(webviewRoot, 'bootstrapWorkbench.tsx'), 'utf8');
  return [...bootstrap.matchAll(/^import "\.\/styles\/sections\/([^"]+)";$/gm)].map(
    (match) => match[1],
  );
}

/**
 * Every rule of every section stylesheet, in cascade order, with the
 * forced-colors file left out: it is the override, so counting its own
 * outlines here would make the gate vacuous.
 */
function cascadeRules() {
  const ordered = [];
  cascadeOrder()
    .filter((name) => name !== FORCED_COLORS_FILE)
    .forEach((name, fileIndex) => {
      const css = fs.readFileSync(path.join(sectionsDir, name), 'utf8');
      rules(css).forEach((rule, ruleIndex) => {
        ordered.push({ file: name, order: fileIndex * 1e6 + ruleIndex, ...rule });
      });
    });
  return ordered;
}

function outlineValue(body) {
  const match = body.match(/(?:^|[;{\s])outline\s*:\s*([^;}]+)/);
  return match ? match[1].trim() : null;
}

function isNoneOutline(value) {
  return value !== null && /^(none|0(px)?)$/.test(value);
}

/**
 * A `:focus-visible` selector whose last word on `outline` is "none": the
 * focus indicator is carried by something this mode discards.
 */
function focusRingsWithoutOutline() {
  const ordered = cascadeRules();
  const selectors = new Set();
  for (const rule of ordered) {
    if (!isNoneOutline(outlineValue(rule.body))) continue;
    for (const part of selectorParts(rule.selector)) {
      if (part.includes(':focus-visible')) selectors.add(part);
    }
  }
  const flagged = [];
  for (const selector of selectors) {
    let last = null;
    for (const rule of ordered) {
      if (!selectorParts(rule.selector).includes(selector)) continue;
      const value = outlineValue(rule.body);
      if (value !== null) last = { file: rule.file, value };
    }
    if (last && isNoneOutline(last.value)) flagged.push({ file: last.file, selector });
  }
  return flagged.sort((a, b) => a.selector.localeCompare(b.selector));
}

/** A glyph painted as a mask over a background colour loses its paint. */
function maskedGlyphs() {
  const found = [];
  for (const rule of cascadeRules()) {
    if (!/\bmask(-image)?\s*:/.test(rule.body)) continue;
    if (!/background-color\s*:/.test(rule.body)) continue;
    for (const part of selectorParts(rule.selector)) {
      if (!part.startsWith('@')) found.push({ file: rule.file, selector: part });
    }
  }
  return found.sort((a, b) => a.selector.localeCompare(b.selector));
}

function forcedColorsBlock() {
  const css = fs.readFileSync(path.join(sectionsDir, FORCED_COLORS_FILE), 'utf8');
  return blockBody(css, '@media (forced-colors: active)');
}

/**
 * The `forced-colors` media feature has exactly two values, `none` and
 * `active`. A query written with anything else is not "a stricter match": it
 * never matches at all, so the whole block silently stops existing and every
 * rule in it is lost without a single error anywhere.
 */
const FORCED_COLORS_VALUES = new Set(['none', 'active']);

function forcedColorsQueries() {
  const found = [];
  for (const name of cascadeOrder()) {
    const cleaned = stripComments(fs.readFileSync(path.join(sectionsDir, name), 'utf8'));
    for (const match of cleaned.matchAll(/forced-colors\s*:\s*([^)\s,]+)/g)) {
      found.push({ file: name, value: match[1] });
    }
  }
  return found;
}

test('every forced-colors query uses a value the feature actually has', () => {
  const queries = forcedColorsQueries();
  assert.ok(queries.length > 0, 'the stylesheets query forced-colors somewhere');
  for (const { file, value } of queries) {
    assert.ok(
      FORCED_COLORS_VALUES.has(value),
      `${file}: "forced-colors: ${value}" never matches, so the rules inside it are never applied`,
    );
  }
});

test('the scan finds the rules this gate exists for', () => {
  const rings = focusRingsWithoutOutline();
  const glyphs = maskedGlyphs();
  assert.ok(rings.length > 0, 'at least one focus ring is carried by something forced colours drop');
  assert.ok(glyphs.length > 0, 'at least one glyph is a mask over a background');
  for (const { selector } of [...rings, ...glyphs]) {
    assert.ok(!selector.startsWith('@'), `"${selector}" is a rule selector, not an at-rule`);
  }
});

test('every focus ring without an outline and every masked glyph is restored', () => {
  const body = forcedColorsBlock();
  assert.ok(body, 'forced-colors.css opens a forced-colors media block');

  for (const { file, selector } of [...focusRingsWithoutOutline(), ...maskedGlyphs()]) {
    assert.ok(body.includes(selector), `${file}: "${selector}" is covered by the forced-colors block`);
  }
  assert.match(body, /outline\s*:/, 'the block restores an outline for the focus rings');
  assert.match(
    body,
    /forced-color-adjust\s*:\s*none/,
    'and opts the masked glyphs out of the palette',
  );
});

test('the forced-colors stylesheet is imported last and listed in the manifest', () => {
  const order = cascadeOrder();
  assert.ok(order.length > 0, 'the bootstrap imports the section stylesheets');
  assert.equal(
    order[order.length - 1],
    FORCED_COLORS_FILE,
    'it loads after every ring and tint it overrides',
  );

  const manifest = JSON.parse(fs.readFileSync(path.join(sectionsDir, 'manifest.json'), 'utf8'));
  const files = manifest.map((entry) => path.basename(entry.file));
  assert.ok(files.includes(FORCED_COLORS_FILE), 'and the section manifest lists it');
});

test('a focus ring that is already an outline needs no override', () => {
  // The gate must stay narrow: a ring that is already an outline is recoloured
  // by the system and keeps working, so it must not be demanded here.
  const body = forcedColorsBlock();
  const ordered = cascadeRules();
  const covered = new Set(
    [...focusRingsWithoutOutline(), ...maskedGlyphs()].map((entry) => entry.selector),
  );
  const outlined = new Set();
  for (const rule of ordered) {
    const value = outlineValue(rule.body);
    if (value === null || isNoneOutline(value)) continue;
    for (const part of selectorParts(rule.selector)) {
      if (part.includes(':focus-visible')) outlined.add(part);
    }
  }
  const untouched = [...outlined].filter((selector) => !covered.has(selector));
  assert.ok(untouched.length > 0, 'the stylesheet has focus rings that are already outlines');
  for (const selector of untouched) {
    assert.ok(!body.includes(selector), `"${selector}" needs no override`);
  }
});

test('the resources search field shows a ring the system keeps', () => {
  // The field removes its own outline and carries focus with a tinted
  // box-shadow instead. Forced colours discards every shadow and repaints the
  // tint in a system colour, so without a restore the focused field is
  // indistinguishable from an unfocused one. The generic gate above cannot see
  // this one: it only looks at selectors that already say `:focus-visible`,
  // and this field says nothing on focus but the shadow.
  const base = '.resources-search input';
  const ring = '.resources-search input:focus-visible';

  let last = null;
  let focusCue = null;
  for (const rule of cascadeRules()) {
    const parts = selectorParts(rule.selector);
    if (parts.includes(base)) {
      const value = outlineValue(rule.body);
      if (value !== null) last = value;
    }
    if (parts.includes(`${base}:focus`)) focusCue = rule.body;
  }
  assert.ok(last, `"${base}" sets an outline`);
  assert.ok(isNoneOutline(last), `the field drops its own outline: ${last}`);
  assert.ok(focusCue, `"${base}:focus" is where the focus cue is painted`);
  assert.match(focusCue, /box-shadow\s*:/, 'and that cue is a shadow, which forced colours discards');

  const body = forcedColorsBlock();
  assert.ok(body.includes(ring), `"${ring}" is covered by the forced-colors block`);

  let restored = null;
  for (const rule of rules(fs.readFileSync(path.join(sectionsDir, FORCED_COLORS_FILE), 'utf8'))) {
    if (!selectorParts(rule.selector).includes(ring)) continue;
    const value = outlineValue(rule.body);
    if (value !== null) restored = value;
  }
  assert.ok(restored, `"${ring}" sets an outline inside the forced-colors block`);
  assert.ok(!isNoneOutline(restored), `and it is one the system keeps: ${restored}`);
});

test('the model search field carries a focus ring of its own', () => {
  // The wrapper's tinted edge is the only focus cue in a normal theme and
  // nothing at all once forced colours replace every tint, so the field has to
  // show a ring the system keeps.
  const selector = '.composer-model-menu__search input:focus-visible';
  let last = null;
  for (const rule of cascadeRules()) {
    if (!selectorParts(rule.selector).includes(selector)) continue;
    const value = outlineValue(rule.body);
    if (value !== null) last = value;
  }
  assert.ok(last, `"${selector}" sets an outline`);
  assert.ok(!isNoneOutline(last), `the ring is an outline the system keeps: ${last}`);
});

test('the daily activity grid keeps its two states apart in forced colours', () => {
  // The grid tells an active day from an idle one by fill *and* by edge. Forced
  // colours repaints the fill with the page colour, so the edge is the only cue
  // left — and the idle edge has to be named explicitly, because a palette that
  // turns "transparent" into its own border colour would otherwise draw the same
  // outline on both states and flatten them into one.
  const idle = '.settings-usage-activity__day';
  const active = '.settings-usage-activity__day[data-usage-activity="active"]';

  const edgeValue = (body) => {
    const match = body.match(/(?:^|[;{\s])border(?:-color)?\s*:\s*([^;}]+)/);
    return match ? match[1].trim() : null;
  };
  const lastEdgeFor = (source, selector) => {
    let found = null;
    for (const rule of source) {
      if (!selectorParts(rule.selector).includes(selector)) continue;
      const value = edgeValue(rule.body);
      if (value !== null) found = value;
    }
    return found;
  };

  const idleEdge = lastEdgeFor(cascadeRules(), idle);
  const activeEdge = lastEdgeFor(cascadeRules(), active);
  assert.ok(idleEdge, `"${idle}" paints an edge`);
  assert.ok(activeEdge, `"${active}" paints an edge too`);
  assert.notEqual(idleEdge, activeEdge, 'the two states do not share one edge');

  const forced = rules(fs.readFileSync(path.join(sectionsDir, FORCED_COLORS_FILE), 'utf8'));
  const forcedIdle = lastEdgeFor(forced, idle);
  const forcedActive = lastEdgeFor(forced, active);
  assert.ok(forcedIdle, `"${idle}" is named in the forced-colors block`);
  assert.ok(forcedActive, `"${active}" is named in the forced-colors block`);
  assert.notEqual(
    forcedIdle,
    forcedActive,
    'forced colours still tell an active day from an idle one',
  );
  assert.match(
    forcedActive,
    /CanvasText/,
    `and the restored edge is a system colour the palette keeps: ${forcedActive}`,
  );
});
