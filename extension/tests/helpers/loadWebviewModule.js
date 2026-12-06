'use strict';

const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const webviewRoot = path.join(repoRoot, 'extension', 'webview');
const webviewSrcRoot = path.join(webviewRoot, 'src');
const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
const { build, buildSync } = webviewRequire('esbuild');
const typescript = webviewRequire('typescript');
const React = webviewRequire('react');
const { renderToStaticMarkup } = webviewRequire('react-dom/server');

const bundleCache = new Map();

function resolveEntryPath(targetPath) {
  if (path.isAbsolute(targetPath)) {
    return targetPath;
  }
  for (const base of [repoRoot, webviewRoot, webviewSrcRoot]) {
    const candidate = path.resolve(base, targetPath);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.resolve(webviewSrcRoot, targetPath);
}

function compileBundleExports(filename, code, vscodeMock = {}) {
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const requireModule = mod.require.bind(mod);
  mod.require = (id) => {
    if (id === 'vscode') {
      return vscodeMock;
    }
    if (id.endsWith('?worker&inline')) {
      return class BrowserWorkerOnly {
        constructor() {
          throw new Error('Image staging requires its real browser worker');
        }
      };
    }
    if (id.endsWith('?url') || id.endsWith('?raw')) {
      return id;
    }
    return requireModule(id);
  };
  mod._compile(code, filename);
  return mod.exports;
}

function buildOptionsFor(filename, extraExternals = []) {
  const inWebview = filename.startsWith(webviewRoot + path.sep);
  return {
    entryPoints: [filename],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    ...(inWebview ? { tsconfig: path.join(webviewRoot, 'tsconfig.json') } : {}),
    external: ['vscode', 'react', 'react-dom', 'react/jsx-runtime', '*?worker&inline', ...extraExternals],
    loader: { '.svg': 'text', '.png': 'text', '.json': 'json' },
  };
}

function loadWebviewModule(targetPath, options = {}) {
  const filename = resolveEntryPath(targetPath);
  const {
    vscodeMock = {},
    extraExternals = [],
    cache = options.vscodeMock === undefined && extraExternals.length === 0,
  } = options;

  if (cache && bundleCache.has(filename)) {
    return bundleCache.get(filename);
  }

  const { outputFiles } = buildSync(buildOptionsFor(filename, extraExternals));
  const exportsObj = compileBundleExports(filename, outputFiles[0].text, vscodeMock);
  if (cache) {
    bundleCache.set(filename, exportsObj);
  }
  return exportsObj;
}

/**
 * Several webview modules bundled together, so they share one copy of every
 * module they both import.
 *
 * `loadWebviewModule` gives each entry its own bundle, which means each one
 * gets its own copy of a store. A component that reads a zustand store cannot
 * then be seeded from a second entry: the two would be talking to different
 * stores. This builds one virtual entry that re-exports them all, so the store
 * the component reads is the store the test writes to.
 *
 * Returns `{ modules: [exports, ...] }`, in the order the targets were given.
 */
function loadWebviewModules(targets, options = {}) {
  const { vscodeMock = {}, extraExternals = [] } = options;
  const contents = targets
    .map((target, index) => {
      const relative = path
        .relative(webviewSrcRoot, resolveEntryPath(target))
        .split(path.sep)
        .join('/');
      return `export * as module${index} from "./${relative}";`;
    })
    .join('\n');
  const filename = path.join(webviewSrcRoot, '__webview-test-entry__.ts');
  const { entryPoints: _entryPoints, ...shared } = buildOptionsFor(filename, extraExternals);
  const { outputFiles } = buildSync({
    ...shared,
    stdin: { contents, resolveDir: webviewSrcRoot, sourcefile: filename, loader: 'ts' },
  });
  const exportsObj = compileBundleExports(filename, outputFiles[0].text, vscodeMock);
  return { modules: targets.map((_, index) => exportsObj[`module${index}`]) };
}

async function loadWebviewModuleAsync(targetPath, options = {}) {
  const filename = resolveEntryPath(targetPath);
  const {
    vscodeMock = {},
    extraExternals = [],
    cache = options.vscodeMock === undefined && extraExternals.length === 0,
  } = options;

  const cacheKey = `async:${filename}`;
  if (cache && bundleCache.has(cacheKey)) {
    return bundleCache.get(cacheKey);
  }

  const { outputFiles } = await build({
    ...buildOptionsFor(filename, extraExternals),
    plugins: [
      {
        name: 'stub-vite-assets',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /(\.(svg|png))?\?(url|raw)$/ }, (args) => ({
            path: args.path,
            namespace: 'vite-asset-stub',
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: 'vite-asset-stub' }, (args) => ({
            contents: `export default ${JSON.stringify(args.path)};`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  const exportsObj = compileBundleExports(filename, outputFiles[0].text, vscodeMock);
  if (cache) {
    bundleCache.set(cacheKey, exportsObj);
  }
  return exportsObj;
}

function renderWebviewComponent(targetPath, symbol, props) {
  const mod = loadWebviewModule(targetPath);
  return renderToStaticMarkup(React.createElement(mod[symbol], props));
}

function transpileTsModule(targetPath, options = {}) {
  const filename = resolveEntryPath(targetPath);
  const {
    target = typescript.ScriptTarget.ES2022,
    jsx = typescript.JsxEmit.ReactJSX,
    fresh = false,
  } = options;
  const previousLoader = Module._extensions['.ts'];
  if (fresh) {
    delete require.cache[filename];
  }
  Module._extensions['.ts'] = (loadedModule, file) => {
    const { outputText } = typescript.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: {
        module: typescript.ModuleKind.CommonJS,
        target,
        jsx,
        esModuleInterop: true,
      },
      fileName: file,
    });
    loadedModule._compile(outputText, file);
  };
  try {
    return require(filename);
  } finally {
    if (previousLoader === undefined) {
      delete Module._extensions['.ts'];
    } else {
      Module._extensions['.ts'] = previousLoader;
    }
    if (fresh) {
      delete require.cache[filename];
    }
  }
}

function createMockWindow(postedMessages = [], extraWindow = {}) {
  const storage = new Map();
  return {
    location: { search: '', hash: '', href: 'vscode-webview://test', origin: 'http://localhost' },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    // A component that hands focus back after a render does it on the next
    // frame; a stub without this throws the moment such a path is exercised.
    requestAnimationFrame: (callback) => {
      queueMicrotask(() => callback(Date.now()));
      return 1;
    },
    cancelAnimationFrame: () => {},
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    acquireVsCodeApi: () => ({
      postMessage: (msg) => postedMessages.push(msg),
      getState: () => undefined,
      setState: () => undefined,
    }),
    ...extraWindow,
  };
}

function withFakeWindow(fn, options = {}) {
  const previousWindow = globalThis.window;
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  globalThis.window = createMockWindow(options.postedMessages, options.extraWindow);
  const restore = () => {
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = previousWindow;
    }
  };
  let returnedAsync = false;
  try {
    const result = fn(globalThis.window);
    if (result && typeof result.then === 'function') {
      returnedAsync = true;
      return Promise.resolve(result).finally(restore);
    }
    return result;
  } finally {
    if (!returnedAsync) {
      restore();
    }
  }
}

module.exports = {
  React,
  renderToStaticMarkup,
  loadWebviewModule,
  loadWebviewModules,
  loadWebviewModuleAsync,
  renderWebviewComponent,
  transpileTsModule,
  createMockWindow,
  withFakeWindow,
};
