/**
 * Compile-time OpenAPI 3.1 `/v1/` contract helper for Webview & Browser Preview.
 *
 * Binds direct sidecar fetch URLs to `packages/contract/src/schema.d.ts` with
 * zero extra bundle weight so path or method drift fails `npm run check`.
 */

import type { paths } from '../../../../packages/contract/src/schema';
import type { V1HttpMethod, V1JsonResponse, V1PathFor } from '../../../../packages/contract/src/types';

export type V1WebviewPath<M extends V1HttpMethod> = V1PathFor<M>;

export function buildV1Url<P extends keyof paths & string>(
  baseUrl: string,
  path: P,
  query?: Record<string, string | undefined>,
): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  if (!query) {
    return `${normalizedBase}${path}`;
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') {
      params.set(key, value);
    }
  }
  const qs = params.toString();
  return qs ? `${normalizedBase}${path}?${qs}` : `${normalizedBase}${path}`;
}

export function v1Route<M extends V1HttpMethod, P extends V1WebviewPath<M>>(
  _method: M,
  path: P,
): P {
  return path;
}

export async function v1FetchJson<M extends V1HttpMethod, P extends V1WebviewPath<M>>(
  baseUrl: string,
  method: M,
  path: P,
  opts?: {
    query?: Record<string, string | undefined>;
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<V1JsonResponse<P, M>> {
  const fetcher = opts?.fetchImpl ?? fetch;
  const response = await fetcher(buildV1Url(baseUrl, path, opts?.query), {
    method: method.toUpperCase(),
    headers: {
      ...(opts?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...opts?.headers,
    },
    ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${method.toUpperCase()} ${path}`);
  }
  return (await response.json()) as V1JsonResponse<P, M>;
}
