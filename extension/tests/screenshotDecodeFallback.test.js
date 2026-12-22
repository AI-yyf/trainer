'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const { normalizeDirectScreenshotToFile } = loadWebviewModule('app/useScreenshotCapture.ts');

// Tiny 1x1 PNG data URL.
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('normalizeDirectScreenshotToFile falls back to onload when img.decode rejects', async () => {
  const prevImage = global.Image;
  const prevDocument = global.document;
  let canvasDrawn = false;

  global.Image = class FakeImage {
    constructor() {
      this.naturalWidth = 2000;
      this.naturalHeight = 1000;
      this.complete = false;
      this.onload = null;
      this.onerror = null;
    }
    set src(_v) {
      this._src = _v;
      setImmediate(() => {
        this.complete = true;
        if (this.onload) this.onload();
      });
    }
    get src() {
      return this._src || '';
    }
    decode() {
      return Promise.reject(new Error('decode failed'));
    }
  };
  global.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            fillStyle: '',
            fillRect() {},
            drawImage() {
              canvasDrawn = true;
            },
          };
        },
        toBlob(cb) {
          cb(new Blob(['jpeg-bytes'], { type: 'image/jpeg' }));
        },
      };
    },
  };

  try {
    const file = await normalizeDirectScreenshotToFile(TINY_PNG, 'Retina Page');
    assert.ok(file);
    assert.equal(canvasDrawn, true);
    assert.equal(file.type, 'image/jpeg');
    assert.equal(file.name, 'Retina-Page.jpg');
  } finally {
    global.Image = prevImage;
    global.document = prevDocument;
  }
});

test('normalizeDirectScreenshotToFile falls back to raw file on onerror', async () => {
  const prevImage = global.Image;
  const prevDocument = global.document;

  global.Image = class BrokenImage {
    set src(_v) {
      setImmediate(() => {
        if (this.onerror) this.onerror(new Error('broken'));
      });
    }
  };
  global.document = {
    createElement() {
      throw new Error('canvas must not be created when image fails to load');
    },
  };

  try {
    const file = await normalizeDirectScreenshotToFile(TINY_PNG, 'Broken Shot');
    assert.ok(file);
    assert.equal(file.type, 'image/png');
    assert.equal(file.name, 'Broken-Shot.png');
  } finally {
    global.Image = prevImage;
    global.document = prevDocument;
  }
});
