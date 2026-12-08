import { createAztecNodeClient } from '@aztec-labs/aztec.js/node';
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
