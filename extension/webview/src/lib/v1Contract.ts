/**
 * Compile-time OpenAPI 3.1 `/v1/` contract helper for Webview & Browser Preview.
 *
 * Binds direct sidecar fetch URLs to `packages/contract/src/schema.d.ts` with
 * zero extra bundle weight so path or method drift fails `npm run check`.
 */

import type { paths } from '../../../../packages/contract/src/schema';

type HttpMethodKey = 'get' | 'post' | 'patch' | 'delete';

export type V1WebviewPath<M extends HttpMethodKey> = {
  [P in keyof paths]: paths[P] extends Record<M, Record<string, unknown>> ? P : never;
}[keyof paths] & string;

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

export function v1Route<M extends HttpMethodKey, P extends V1WebviewPath<M>>(
  _method: M,
  path: P,
): P {
  return path;
}
