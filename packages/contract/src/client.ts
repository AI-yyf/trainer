import createClient, { type Client } from 'openapi-fetch';
import type { paths } from './schema';

export type { components, operations, paths } from './schema';
export {
  interpolateV1Path,
  type V1HttpMethod,
  type V1JsonRequestBody,
  type V1JsonResponse,
  type V1PathFor,
  type V1PathParams,
} from './types';

export interface TrainerApiClientOptions {
  baseUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

export type TrainerApiClient = Client<paths>;

/**
 * Creates a strongly typed `openapi-fetch` client bound to the Sidecar's
 * converged `/v1/` OpenAPI 3.1 contract.
 */
export function createTrainerApiClient(options: TrainerApiClientOptions): TrainerApiClient {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers['X-Trainer-Token'] = options.token;
  }
  return createClient<paths>({
    baseUrl: options.baseUrl.replace(/\/+$/, ''),
    headers,
    ...(options.fetchImpl ? { fetch: options.fetchImpl } : {}),
  });
}
