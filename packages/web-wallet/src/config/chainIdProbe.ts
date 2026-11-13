/** Asks a JSON-RPC endpoint which chain it serves, so a typed RPC URL is checked before a save. */
import { WalletError } from "@obsidion/core/errors"
import { createPublicClient, http } from "viem"

const PROBE_TIMEOUT_MS = 10_000

/** The chain id `url` answers with. Any failure, the timeout included, is `config.unreachable`. */
export async function readChainId(url: string): Promise<number> {
  const client = createPublicClient({
    transport: http(url, { timeout: PROBE_TIMEOUT_MS, retryCount: 0 }),
  })
  try {
    return await client.getChainId()
  } catch (e) {
    throw new WalletError("config.unreachable", e instanceof Error ? e.message : String(e), {
      cause: e,
    })
  }
}
