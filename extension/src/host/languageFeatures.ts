import * as vscode from 'vscode';

export interface HostDiagnosticEntry {
  uri: string;
  severity: 'error' | 'warning' | 'information' | 'hint';
  message: string;
  source?: string;
  code?: string;
  line: number;
  character: number;
}

export interface HostSymbolEntry {
  name: string;
  kind: string;
  detail?: string;
  uri: string;
  line: number;
  endLine: number;
}

export interface HostLocationEntry {
  uri: string;
  line: number;
  character: number;
}

function diagnosticSeverityLabel(severity: number): HostDiagnosticEntry['severity'] {
  const ds = vscode.DiagnosticSeverity;
  if (severity === (ds?.Error ?? 0)) return 'error';
  if (severity === (ds?.Warning ?? 1)) return 'warning';
  if (severity === (ds?.Hint ?? 3)) return 'hint';
  return 'information';
}

function formatDiagnosticCode(code: vscode.Diagnostic['code']): string | undefined {
  if (typeof code === 'string' || typeof code === 'number') {
    return String(code);
  }
  if (code && typeof code === 'object' && 'value' in code) {
    return String(code.value);
  }
  return undefined;
}

function flattenDocumentSymbols(
  symbols: ReadonlyArray<vscode.DocumentSymbol | vscode.SymbolInformation>,
  fallbackUri: vscode.Uri,
  out: HostSymbolEntry[],
  limit: number,
): void {
  for (const sym of symbols) {
    if (out.length >= limit) {
      return;
    }
    if ('range' in sym) {
      out.push({
        name: sym.name,
        kind: vscode.SymbolKind?.[sym.kind] ?? String(sym.kind),
        ...(sym.detail ? { detail: sym.detail } : {}),
        uri: fallbackUri.toString(),
        line: sym.range.start.line + 1,
        endLine: sym.range.end.line + 1,
      });
      if (Array.isArray(sym.children) && sym.children.length > 0) {
        flattenDocumentSymbols(sym.children, fallbackUri, out, limit);
      }
    } else if ('location' in sym && sym.location) {
      out.push({
        name: sym.name,
        kind: vscode.SymbolKind?.[sym.kind] ?? String(sym.kind),
        uri: sym.location.uri.toString(),
        line: sym.location.range.start.line + 1,
        endLine: sym.location.range.end.line + 1,
      });
    }
  }
}

function normalizeLocations(
  raw: ReadonlyArray<vscode.Location | vscode.LocationLink> | undefined,
  limit: number,
): HostLocationEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const results: HostLocationEntry[] = [];
  for (const item of raw) {
    if (results.length >= limit) {
      break;
    }
    if ('targetUri' in item) {
      results.push({
        uri: item.targetUri.toString(),
        line: item.targetRange.start.line + 1,
        character: item.targetRange.start.character + 1,
      });
    } else if ('uri' in item && item.range) {
      results.push({
        uri: item.uri.toString(),
        line: item.range.start.line + 1,
        character: item.range.start.character + 1,
      });
    }
  }
  return results;
}

/**
 * Thin facade over VS Code's native Language Features API.
 * Replaces the legacy sidecar-side `analysis_adapter.py` / `python-lsp-server`
 * subprocess probing with zero-install IDE-native language intelligence.
 */
export class HostLanguageFeatures {
  getDiagnostics(uri?: vscode.Uri, maxEntries = 200): HostDiagnosticEntry[] {
    if (typeof vscode.languages?.getDiagnostics !== 'function') {
      return [];
    }
    const pairs: Array<[vscode.Uri, readonly vscode.Diagnostic[]]> = uri
      ? [[uri, vscode.languages.getDiagnostics(uri)]]
      : vscode.languages.getDiagnostics();
    const out: HostDiagnosticEntry[] = [];
    for (const [docUri, items] of pairs) {
      for (const item of items) {
        if (out.length >= maxEntries) {
          return out;
        }
        if (!item?.range?.start) {
          continue;
        }
        out.push({
          uri: docUri.toString(),
          severity: diagnosticSeverityLabel(item.severity),
          message: item.message,
          ...(item.source ? { source: item.source } : {}),
          ...(formatDiagnosticCode(item.code) ? { code: formatDiagnosticCode(item.code) } : {}),
          line: item.range.start.line + 1,
          character: item.range.start.character + 1,
        });
      }
    }
    return out;
  }

  async getDocumentSymbols(uri: vscode.Uri, maxEntries = 200): Promise<HostSymbolEntry[]> {
    try {
      const raw = await vscode.commands.executeCommand<
        Array<vscode.DocumentSymbol | vscode.SymbolInformation> | undefined
      >('vscode.executeDocumentSymbolProvider', uri);
      if (!Array.isArray(raw)) {
        return [];
      }
      const out: HostSymbolEntry[] = [];
      flattenDocumentSymbols(raw, uri, out, maxEntries);
      return out;
    } catch {
      return [];
    }
  }

  async getReferences(
    uri: vscode.Uri,
    position: vscode.Position,
    maxEntries = 100,
  ): Promise<HostLocationEntry[]> {
    try {
      const raw = await vscode.commands.executeCommand<vscode.Location[] | undefined>(
        'vscode.executeReferenceProvider',
        uri,
        position,
      );
      return normalizeLocations(raw, maxEntries);
    } catch {
      return [];
    }
  }

  async getDefinitions(
    uri: vscode.Uri,
    position: vscode.Position,
    maxEntries = 50,
  ): Promise<HostLocationEntry[]> {
    try {
      const raw = await vscode.commands.executeCommand<
        Array<vscode.Location | vscode.LocationLink> | undefined
      >('vscode.executeDefinitionProvider', uri, position);
      return normalizeLocations(raw, maxEntries);
    } catch {
      return [];
    }
  }

  /**
   * Bounded, fault-tolerant LSP outline + cursor-definition summary for
   * coaching turns. Never throws or blocks longer than `timeoutMs`.
   */
  async collectEditorLanguageContext(
    uri: vscode.Uri,
    selection?: vscode.Selection,
    timeoutMs = 500,
  ): Promise<{ document_symbols?: string[]; symbol_definitions?: string[] }> {
    if (typeof vscode.commands?.executeCommand !== 'function') {
      return {};
    }
    const scheme = typeof uri?.scheme === 'string' ? uri.scheme.trim().toLowerCase() : '';
    if (scheme && scheme !== 'file' && scheme !== 'vscode-remote' && scheme !== 'untitled' && scheme !== 'vscode-notebook-cell') {
      return {};
    }
    const bounded = <T>(promise: Promise<T>, fallback: T): Promise<T> =>
      new Promise<T>((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(fallback);
          }
        }, timeoutMs);
        timer.unref?.();
        Promise.resolve(promise).then(
          (val) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(val);
            }
          },
          () => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(fallback);
            }
          },
        );
      });

    const symbolsPromise = bounded(this.getDocumentSymbols(uri, 24), []);
    const definitionsPromise = selection?.active
      ? bounded(this.getDefinitions(uri, selection.active, 6), [])
      : Promise.resolve<HostLocationEntry[]>([]);
    const [symbols, definitions] = await Promise.all([symbolsPromise, definitionsPromise]);

    const formattedSymbols = symbols.slice(0, 20).map((s) =>
      `${s.kind} ${s.name}${s.detail ? ` (${s.detail})` : ''} [L${s.line}${s.endLine > s.line ? `-${s.endLine}` : ''}]`,
    );
    const formattedDefs = definitions.slice(0, 5).map((loc) => {
      let label = loc.uri;
      try {
        label = vscode.workspace?.asRelativePath?.(vscode.Uri.parse(loc.uri), false) || loc.uri;
      } catch {
        // Keep raw URI if parsing fails in unit-test shims.
      }
      return `${label.replace(/\\/g, '/')}:${loc.line}:${loc.character}`;
    });

    return {
      ...(formattedSymbols.length > 0 ? { document_symbols: formattedSymbols } : {}),
      ...(formattedDefs.length > 0 ? { symbol_definitions: formattedDefs } : {}),
    };
  }
}

export const hostLanguageFeatures = new HostLanguageFeatures();
