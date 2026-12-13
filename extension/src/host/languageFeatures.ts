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

const SEVERITY_MAP: Record<number, HostDiagnosticEntry['severity']> = {
  [vscode.DiagnosticSeverity.Error]: 'error',
  [vscode.DiagnosticSeverity.Warning]: 'warning',
  [vscode.DiagnosticSeverity.Information]: 'information',
  [vscode.DiagnosticSeverity.Hint]: 'hint',
};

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
        kind: vscode.SymbolKind[sym.kind] ?? String(sym.kind),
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
        kind: vscode.SymbolKind[sym.kind] ?? String(sym.kind),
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
    const pairs: Array<[vscode.Uri, readonly vscode.Diagnostic[]]> = uri
      ? [[uri, vscode.languages.getDiagnostics(uri)]]
      : vscode.languages.getDiagnostics();
    const out: HostDiagnosticEntry[] = [];
    for (const [docUri, items] of pairs) {
      for (const item of items) {
        if (out.length >= maxEntries) {
          return out;
        }
        out.push({
          uri: docUri.toString(),
          severity: SEVERITY_MAP[item.severity] ?? 'information',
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
    const raw = await vscode.commands.executeCommand<
      Array<vscode.DocumentSymbol | vscode.SymbolInformation> | undefined
    >('vscode.executeDocumentSymbolProvider', uri);
    if (!Array.isArray(raw)) {
      return [];
    }
    const out: HostSymbolEntry[] = [];
    flattenDocumentSymbols(raw, uri, out, maxEntries);
    return out;
  }

  async getReferences(
    uri: vscode.Uri,
    position: vscode.Position,
    maxEntries = 100,
  ): Promise<HostLocationEntry[]> {
    const raw = await vscode.commands.executeCommand<vscode.Location[] | undefined>(
      'vscode.executeReferenceProvider',
      uri,
      position,
    );
    return normalizeLocations(raw, maxEntries);
  }

  async getDefinitions(
    uri: vscode.Uri,
    position: vscode.Position,
    maxEntries = 50,
  ): Promise<HostLocationEntry[]> {
    const raw = await vscode.commands.executeCommand<
      Array<vscode.Location | vscode.LocationLink> | undefined
    >('vscode.executeDefinitionProvider', uri, position);
    return normalizeLocations(raw, maxEntries);
  }
}

export const hostLanguageFeatures = new HostLanguageFeatures();
