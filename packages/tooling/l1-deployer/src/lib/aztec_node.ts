import { createAztecNodeClient } from '@aztec-labs/aztec.js/node';
import { jsonStringify } from '@aztec-labs/foundation/json-rpc';
import { type JsonRpcFetch, makeFetch } from '@aztec-labs/foundation/json-rpc/client';
import { makeUndiciFetch } from '@aztec-labs/foundation/json-rpc/undici';

import { requireValue } from './commands.js';

export function deploymentAztecNode(url: string) {
  const apiKey = process.env.PERIPHERY_RESOLVED_TARGET === undefined && !process.env.TARGET_ENVIRONMENT?.startsWith('plyg-')
    ? process.env.AZTEC_NODE_API_KEY?.trim()
    : undefined;
  if (!apiKey) return createAztecNodeClient(url);
  const base = makeFetch([1, 2, 3], false);
  const authenticated: JsonRpcFetch = (host, body, headers, noRetry) =>
    base(host, body, { ...headers, 'x-api-key': apiKey }, noRetry);
  return createAztecNodeClient(url, { fetch: authenticated });
}

export function protectedDeploymentAztecNode(url: string, apiKey?: string) {
  const transport = makeUndiciFetch();
  return createAztecNodeClient(url, {
    fetch: (host, body, headers, noRetry) => {
      requireValue(host === url, 'Aztec request differs from the approved deploy endpoint');
      return transport(url, body, { ...headers, ...(apiKey ? { 'x-api-key': apiKey } : {}) }, noRetry);
    },
  });
}

export type PlaygroundNodeBinding = { url: string; apiKey?: string };

export function playgroundNodeTransport(
  node: PlaygroundNodeBinding,
  request = globalThis.fetch,
  caller: 'relayer' | 'funding' = 'relayer',
): JsonRpcFetch {
  const name = `protected ${caller} node`;
  return async (host, body, headers) => {
    requireValue(host === node.url, `request differs from the ${name} URL`);
    let response: Response;
    try {
      response = await request(node.url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        body: jsonStringify(body),
        headers: { ...headers, 'content-type': 'application/json', ...(node.apiKey ? { 'x-api-key': node.apiKey } : {}) },
      });
    } catch {
      throw new Error(`${name} request failed`);
    }
    requireValue(response.ok && !response.redirected, `${name} returned HTTP ${response.status}`);
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`${name} returned invalid JSON`);
    }
    const replies = Array.isArray(payload) ? payload : [payload];
    requireValue(
      replies.every(reply => reply && typeof reply === 'object' && !('error' in reply)),
      `${name} returned an RPC error`,
    );
    const requests = Array.isArray(body) ? body : [body];
    requireValue(
      Array.isArray(payload) === Array.isArray(body) &&
        replies.length === requests.length &&
        replies.every((reply, i) => reply.jsonrpc === '2.0' && reply.id === requests[i]?.id && 'result' in reply),
      `${name} returned an invalid RPC reply`,
    );
    return { response: payload, headers: response.headers };
  };
}
