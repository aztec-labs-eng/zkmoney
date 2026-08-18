import { createAztecNodeClient, type AztecNode } from "@aztec/aztec.js/node"
import { defaultFetch } from "@aztec/foundation/json-rpc/client"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"

/**
 * The single node-client factory for the monorepo, so API-key threading lives in one place.
 *
 * A node behind an API gateway rejects unauthenticated JSON-RPC with 403; the key rides every
 * request as {@link AZTEC_API_KEY_HEADER}, injected by wrapping the client's fetch. Passing no
 * key produces a plain unauthenticated client, which is what an open node (sandbox) wants.
 */
export function createNode(url: string, apiKey?: string, batchWindowMS?: number): AztecNode {
  const fetch: typeof defaultFetch | undefined = apiKey
    ? (host, body, extraHeaders = {}, noRetry = false) =>
        defaultFetch(host, body, { ...extraHeaders, [AZTEC_API_KEY_HEADER]: apiKey }, noRetry)
    : undefined

  return createAztecNodeClient(url, undefined, fetch, batchWindowMS)
}
