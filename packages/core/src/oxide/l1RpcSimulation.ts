import { diagnosticText } from "../errors/index.js"
import type { FetchFunction } from "../types/index.js"

export class L1RpcSimulationUnsupportedError extends Error {
  constructor(readonly host: string, readonly detail: string) {
    super(
      `L1 RPC ${host} does not serve eth_simulateV1 (${detail}); swap withdrawals cannot be priced without it`,
    )
    this.name = "L1RpcSimulationUnsupportedError"
  }
}

const PROBE_TIMEOUT_MS = 15_000
const JSON_RPC_METHOD_NOT_FOUND = -32601

export async function assertL1RpcSimulates(
  url: string,
  fetchImpl: FetchFunction = fetch,
): Promise<void> {
  const host = new URL(url).host
  let body: { result?: unknown; error?: { code?: number; message?: string } }
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_simulateV1",
        params: [
          {
            blockStateCalls: [
              {
                stateOverrides: {
                  "0x0000000000000000000000000000000000000001": { balance: "0x1" },
                },
                calls: [],
              },
            ],
          },
          "latest",
        ],
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (response.status === 429 || response.status >= 500)
      throw new Error(`HTTP ${response.status}`)
    body = (await response.json()) as typeof body
  } catch (e) {
    throw new Error(`L1 RPC ${host}: eth_simulateV1 probe failed: ${diagnosticText(e)}`)
  }
  if (Array.isArray(body.result)) return
  const detail = body.error ? diagnosticText(body.error) : "no result"
  if (body.error?.code === JSON_RPC_METHOD_NOT_FOUND) {
    throw new L1RpcSimulationUnsupportedError(host, detail)
  }
  throw new Error(`L1 RPC ${host}: eth_simulateV1 probe failed: ${detail}`)
}
