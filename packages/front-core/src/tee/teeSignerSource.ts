import { createPublicClient, fallback, http, type Chain, type Hex } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { loadTeeSigner, type RegisteredTeeSigner } from "@obsidion/sdk"
import type { QueryEntry } from "../engine/runtime/query"
import { within } from "../engine/runtime/runtime"

/** Bounds one connect: an enclave attestation fetch and the L1 binding reads, maybe through proxies. */
const TEE_CONNECT_MS = 60_000

/**
 * Where the `teeSigner` service connects its signer, so the service stays environment-agnostic.
 * Which concrete source is wired is decided by the app layer.
 */
export interface TeeSignerSource {
  /** Short non-secret label for connect logging. */
  readonly label: string
  /** Connects a signer to the enclave the page's tuple names. Throws when it cannot. */
  load(signal: AbortSignal): Promise<RegisteredTeeSigner>
}

/** Connects a signer for the domain of the L1 portal `portal` over the enclave fleet at `fleetUrl`. */
export type FleetSignerConnector = (fleetUrl: string, portal: Hex) => Promise<RegisteredTeeSigner>

/** Connects fresh `FleetSigner`s, reading each portal's `TeeRegistry` over `l1RpcUrl`. */
export function fleetSignerConnector(l1RpcUrl: string, l1Chain: Chain): FleetSignerConnector {
  // `ViemClient` requires `FallbackTransport<HttpTransport[]>`, and the `as unknown` bridges the readonly-vs-mutable
  // tuple mismatch between this viem copy and the one the sdk uses. The http `timeout` bounds the L1 reads (the portal
  // domain and the `TeeRegistry` registration) that `FleetSigner.connect()` makes outside its own AbortController.
  const client = () =>
    createPublicClient({
      chain: l1Chain,
      transport: fallback([http(l1RpcUrl, { timeout: 10_000 })]),
    }) as unknown as Parameters<typeof loadTeeSigner>[2]
  return (fleetUrl, portal) => loadTeeSigner(fleetUrl, portal, client())
}

export interface OxideTeeSignerSourceOptions {
  /** L1 JSON-RPC URL for the chain the TEE binding lives on. */
  l1RpcUrl: string
  /** Viem `Chain` for the L1 (must match `l1RpcUrl`). */
  l1Chain: Chain
  /**
   * Optional transform applied to the manifest's `enclaveUrl` before connecting — lets a caller
   * rewrite a sandbox-local host (e.g. `localhost` to a LAN IP for a physical device) without this
   * environment-agnostic module knowing about device-specific URL rewriting itself.
   */
  transformEnclaveUrl?(url: string): string
  /** The page's tuple Query: its enclave and its portal. */
  tuple: Pick<QueryEntry<Pick<OxideEnvTuple, "portal" | "enclaveUrl">>, "read">
  /** The page's Reload check, which a failed connect runs again at once until it answers true. */
  outOfDate: Pick<QueryEntry<boolean>, "get" | "refresh">
  /** How the source connects; a fresh signer per load when absent. */
  connect?: FleetSignerConnector
}

/**
 * Attested signer source for testnet/mainnet. It connects to the enclave and portal of the page's
 * tuple, which stays the same for the page. A failed connect may mean the enclave rolled, so it
 * checks for a new tuple at once, and the Reload prompt shows without waiting for its poll. Once
 * the check has answered true, a failed connect checks no more.
 *
 * An enclave that the portal's `TeeRegistry` does not register is refused at connect and never
 * reaches `TokenService`.
 */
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
