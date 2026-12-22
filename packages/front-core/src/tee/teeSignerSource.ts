import { createPublicClient, fallback, http, type Chain, type Hex } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { loadTeeSigner, type RegisteredTeeSigner } from "@obsidion/sdk"
import type { QueryEntry } from "../engine/runtime/query"
import { within } from "../engine/runtime/runtime"

const TEE_CONNECT_MS = 60_000

export interface TeeSignerSource {
  readonly label: string
  load(signal: AbortSignal): Promise<RegisteredTeeSigner>
}

export type FleetSignerConnector = (fleetUrl: string, portal: Hex) => Promise<RegisteredTeeSigner>

export function fleetSignerConnector(l1RpcUrl: string, l1Chain: Chain): FleetSignerConnector {
  const client = () =>
    createPublicClient({
      chain: l1Chain,
      transport: fallback([http(l1RpcUrl, { timeout: 10_000 })]),
    }) as unknown as Parameters<typeof loadTeeSigner>[2]
  return (fleetUrl, portal) => loadTeeSigner(fleetUrl, portal, client())
}

export interface OxideTeeSignerSourceOptions {
  l1RpcUrl: string
  l1Chain: Chain
  transformEnclaveUrl?(url: string): string
  tuple: Pick<QueryEntry<Pick<OxideEnvTuple, "portal" | "enclaveUrl">>, "read">
  outOfDate: Pick<QueryEntry<boolean>, "get" | "refresh">
  connect?: FleetSignerConnector
}

export function createOxideTeeSignerSource(options: OxideTeeSignerSourceOptions): TeeSignerSource {
  const { l1Chain, transformEnclaveUrl, tuple, outOfDate } = options
  const connect = options.connect ?? fleetSignerConnector(options.l1RpcUrl, l1Chain)

  return {
    label: `remote:${l1Chain.id}`,
    async load(signal) {
      const { portal, enclaveUrl } = await tuple.read(signal)
      const url = transformEnclaveUrl ? transformEnclaveUrl(enclaveUrl) : enclaveUrl
      try {
        return await within(connect(url, portal as Hex), "TEE signer connect", {
          ms: TEE_CONNECT_MS,
          signal,
        })
      } catch (error) {
        const known = outOfDate.get()
        if (!signal.aborted && !(known.status === "ready" && known.value)) outOfDate.refresh()
        throw error
      }
    },
  }
}
