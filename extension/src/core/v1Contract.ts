/**
 * Zero-dependency compile-time bridge from Extension Host HTTP calls to the
 * auto-generated OpenAPI 3.1 `/v1/` contract (`packages/contract/src/schema.d.ts`).
 *
 * Uses `import type` only so the VS Code Extension Host stays strictly
 * zero-`node_modules` while every converged `/v1/` route path, method, and
 * response shape is verified at TypeScript compile time.
 */

import type { paths } from '../../../packages/contract/src/schema';
import type { SidecarHttpClient } from './httpClient';

type HttpMethodKey = 'get' | 'post' | 'patch' | 'delete';

export type V1PathFor<M extends HttpMethodKey> = {
  [P in keyof paths]: paths[P] extends Record<M, Record<string, unknown>> ? P : never;
}[keyof paths] & string;

export type V1GetPath = V1PathFor<'get'>;
export type V1PostPath = V1PathFor<'post'>;
export type V1PatchPath = V1PathFor<'patch'>;
export type V1DeletePath = V1PathFor<'delete'>;

export function buildV1Path<P extends keyof paths & string>(
  path: P,
  query?: Record<string, string | undefined>,
): string {
  if (!query) {
    return path;
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') {
      params.set(key, value);
    }
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export function v1Get<T = unknown>(
  client: SidecarHttpClient,
  port: number,
  path: V1GetPath,
  query?: Record<string, string | undefined>,
  options?: Parameters<SidecarHttpClient['getJson']>[2],
): Promise<T> {
  return client.getJson<T>(port, buildV1Path(path, query), options);
}

export function v1Post<T = unknown>(
  client: SidecarHttpClient,
  port: number,
  path: V1PostPath,
  body: unknown,
  options?: Parameters<SidecarHttpClient['postJson']>[3],
): Promise<T> {
  return client.postJson<T>(port, path, body, options);
}

export function v1Patch<T = unknown>(
  client: SidecarHttpClient,
  port: number,
  path: V1PatchPath,
  body: unknown,
  options?: Parameters<SidecarHttpClient['patchJson']>[3],
): Promise<T> {
  return client.patchJson<T>(port, path, body, options);
}

export function v1Delete<T = unknown>(
  client: SidecarHttpClient,
  port: number,
  path: V1DeletePath,
  body?: unknown,
  options?: Parameters<SidecarHttpClient['deleteJson']>[3],
): Promise<T> {
  return client.deleteJson<T>(port, path, body, options);
}
