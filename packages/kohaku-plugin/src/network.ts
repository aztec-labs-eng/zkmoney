/**
 * The plugin's transports, each over what the host hands it: the Aztec node's JSON-RPC and every
 * other HTTP request through `host.network.fetch`, L1 reads through `host.provider`.
 */
import { createAztecNodeClient, type AztecNode } from "@aztec-labs/aztec.js/node"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import type { JsonRpcFetch } from "@aztec-labs/foundation/json-rpc/client"
import type { Network } from "@kohaku-eth/plugins"
import type { EthereumProvider } from "@kohaku-eth/provider"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"
import {
  HttpRequestError,
  createPublicClient,
  custom,
  type Chain,
  type CcipRequestParameters,
  type Hex,
  type PublicClient,
} from "viem"

/**
 * The node client's `JsonRpcFetch` over the host's fetch. foundation's `defaultFetch` calls the global
 * fetch with no way to swap it (upstream hook: a `fetch` in `JsonRpcFetchConfig`).
 */
export function hostJsonRpcFetch(network: Network, apiKey?: string): JsonRpcFetch {
  return async (host, body, extraHeaders = {}) => {
    const response = await network.fetch(host, {
      method: "POST",
      body: jsonStringify(body),
      headers: {
        "content-type": "application/json",
        ...extraHeaders,
        ...(apiKey ? { [AZTEC_API_KEY_HEADER]: apiKey } : {}),
      },
    })
    const text = await response.text()
    let json: { error?: { message?: string } } | undefined
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error(`node at ${host} answered ${response.status} with no JSON`)
    }
    if (!response.ok) {
      throw new Error(
        `node at ${host} answered ${response.status}: ${json?.error?.message ?? text}`,
      )
    }
    return { response: json, headers: response.headers }
  }
}

export function hostNodeClient(network: Network, url: string, apiKey?: string): AztecNode {
  return createAztecNodeClient(url, { fetch: hostJsonRpcFetch(network, apiKey) })
}

/**
 * An EIP-3668 gateway request over the host's fetch, for viem's `ccipRead.request`. A refusal throws
 * viem's `HttpRequestError` with its status, as viem's own request does, so the SIPA resolver's
 * `409` still reads as an undepositable name.
 */
export function hostCcipRequest(network: Network) {
  return async ({ data, sender, urls }: CcipRequestParameters): Promise<Hex> => {
    let lastError: unknown
    for (const template of urls) {
      const url = template.replace("{sender}", sender.toLowerCase()).replace("{data}", data)
      const post = !template.includes("{data}")
      try {
        const response = await network.fetch(
          url,
          post
            ? {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ data, sender }),
              }
            : undefined,
        )
        if (!response.ok) {
          lastError = new HttpRequestError({ url, status: response.status, body: { data, sender } })
          continue
        }
        const type = response.headers.get("content-type") ?? ""
        return (type.includes("json") ? (await response.json()).data : await response.text()) as Hex
      } catch (e) {
        lastError = e
      }
    }
    throw lastError ?? new Error("no CCIP gateway answered")
  }
}

/**
 * A viem client whose JSON-RPC goes to the host's read-only provider and whose CCIP reads go
 * through the host's fetch.
 */
export function hostL1Client(
  provider: EthereumProvider,
  network: Network,
  chain: Chain,
): PublicClient {
  return createPublicClient({
    chain,
    transport: custom({
      request: ({ method, params }) => provider.request({ method, params } as never),
    }),
    ccipRead: { request: hostCcipRequest(network) },
  }) as PublicClient
}
