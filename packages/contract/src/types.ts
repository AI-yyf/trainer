import type { paths } from './schema';

export type V1HttpMethod = 'get' | 'post' | 'patch' | 'delete';

export type V1PathFor<M extends V1HttpMethod> = {
  [P in keyof paths]: paths[P] extends Record<M, Record<string, unknown>> ? P : never;
}[keyof paths] &
  string;

type OpAt<P extends keyof paths, M extends V1HttpMethod> = M extends keyof paths[P]
  ? paths[P][M]
  : never;

export type V1JsonResponse<P extends keyof paths, M extends V1HttpMethod> = OpAt<
  P,
  M
> extends {
  responses: {
    200: {
      content: {
        'application/json': infer Body;
      };
    };
  };
}
  ? Body
  : unknown;

export type V1JsonRequestBody<P extends keyof paths, M extends V1HttpMethod> = OpAt<
  P,
  M
> extends {
  requestBody: {
    content: {
      'application/json': infer Body;
    };
  };
}
  ? Body
  : OpAt<P, M> extends {
        requestBody?: {
          content: {
            'application/json': infer Body;
          };
        };
      }
    ? Body | undefined
    : never;

export type V1PathParams<P extends keyof paths, M extends V1HttpMethod> = OpAt<
  P,
  M
> extends {
  parameters: {
    path: infer Params extends Record<string, string | number>;
  };
}
  ? Params
  : never;

export function interpolateV1Path(
  template: string,
  params?: Record<string, string | number>,
): string {
  return template.replace(/\{([^}]+)\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    const value = params?.[key];
    if (value === undefined || value === null || String(value).length === 0) {
      throw new Error(`Missing required path parameter "${key}" for route "${template}".`);
    }
    return encodeURIComponent(String(value));
  });
}
