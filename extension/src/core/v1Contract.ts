/**
 * Zero-dependency compile-time bridge from Extension Host HTTP calls to the
 * auto-generated OpenAPI 3.1 `/v1/` contract (`packages/contract/src/schema.d.ts`).
 *
 * Uses `import type` only so the VS Code Extension Host stays strictly
 * zero-`node_modules` while every converged `/v1/` route path, method, and
 * response shape is verified at TypeScript compile time.
 */

import type { paths } from '../../../packages/contract/src/schema';
import type { V1JsonResponse, V1PathFor } from '../../../packages/contract/src/types';
import type { SidecarHttpClient } from './httpClient';

export type V1GetPath = V1PathFor<'get'>;
export type V1PostPath = V1PathFor<'post'>;
export type V1PatchPath = V1PathFor<'patch'>;
export type V1DeletePath = V1PathFor<'delete'>;

type V1RequestOptions<Extra> = Extra & {
  pathParams?: Record<string, string | number>;
  query?: Record<string, string | undefined>;
};

function interpolatePath(template: string, params?: Record<string, string | number>): string {
  return template.replace(/\{([^}]+)\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    const value = params?.[key];
    if (value === undefined || value === null || String(value).length === 0) {
      throw new Error(`Missing required path parameter "${key}" for route "${template}".`);
    }
    return encodeURIComponent(String(value));
  });
}

function splitOptions<Extra extends object>(
  options?: V1RequestOptions<Extra>,
): { pathParams?: Record<string, string | number>; query?: Record<string, string | undefined>; clientOptions?: Extra } {
  if (!options) {
    return {};
  }
  const { pathParams, query, ...rest } = options;
  const hasRest = Object.keys(rest).length > 0;
  return {
    pathParams,
    query,
    ...(hasRest ? { clientOptions: rest as Extra } : {}),
  };
}

export function buildV1Path<P extends keyof paths & string>(
  path: P,
  query?: Record<string, string | undefined>,
  pathParams?: Record<string, string | number>,
): string {
  const resolved = pathParams ? interpolatePath(path, pathParams) : path;
  if (!query) {
    return resolved;
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') {
      params.set(key, value);
    }
  }
  const qs = params.toString();
  return qs ? `${resolved}?${qs}` : resolved;
}

export function v1Get<P extends V1GetPath>(
  client: SidecarHttpClient,
  port: number,
  path: P,
  query?: Record<string, string | undefined>,
  options?: V1RequestOptions<NonNullable<Parameters<SidecarHttpClient['getJson']>[2]>>,
): Promise<V1JsonResponse<P, 'get'>> {
  const { pathParams, query: optQuery, clientOptions } = splitOptions(options);
  return client.getJson<V1JsonResponse<P, 'get'>>(
    port,
    buildV1Path(path, query ?? optQuery, pathParams),
    clientOptions,
  );
}

export function v1Post<P extends V1PostPath>(
  client: SidecarHttpClient,
  port: number,
  path: P,
  body: unknown,
  options?: V1RequestOptions<NonNullable<Parameters<SidecarHttpClient['postJson']>[3]>>,
): Promise<V1JsonResponse<P, 'post'>> {
  const { pathParams, query, clientOptions } = splitOptions(options);
  return client.postJson<V1JsonResponse<P, 'post'>>(
    port,
    buildV1Path(path, query, pathParams),
    body,
    clientOptions,
  );
}

export function v1Patch<P extends V1PatchPath>(
  client: SidecarHttpClient,
  port: number,
  path: P,
  body: unknown,
  options?: V1RequestOptions<NonNullable<Parameters<SidecarHttpClient['patchJson']>[3]>>,
): Promise<V1JsonResponse<P, 'patch'>> {
  const { pathParams, query, clientOptions } = splitOptions(options);
  return client.patchJson<V1JsonResponse<P, 'patch'>>(
    port,
    buildV1Path(path, query, pathParams),
    body,
    clientOptions,
  );
}

export function v1Delete<P extends V1DeletePath>(
  client: SidecarHttpClient,
  port: number,
  path: P,
  body?: unknown,
  options?: V1RequestOptions<NonNullable<Parameters<SidecarHttpClient['deleteJson']>[3]>>,
): Promise<V1JsonResponse<P, 'delete'>> {
  const { pathParams, query, clientOptions } = splitOptions(options);
  return client.deleteJson<V1JsonResponse<P, 'delete'>>(
    port,
    buildV1Path(path, query, pathParams),
    body,
    clientOptions,
  );
}
