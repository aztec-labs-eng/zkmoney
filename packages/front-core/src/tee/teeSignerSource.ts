import { createPublicClient, fallback, http, type Chain, type Hex } from "viem"
import {
  ContractService,
  loadTeeSigner,
  loadSandboxTeeSigner,
  type TeeSigner,
} from "@obsidion/sdk"

/**
 * A resolvable source of a `TeeSigner`, injected into `useAsset` so the hook
 * stays environment-agnostic. The hook calls `load()`, fans the result into
 * `TokenService`/`PaylinkService`, and re-runs `load()` whenever `subscribe`
 * fires. Which concrete source is wired (attested oxide enclave vs. sandbox
 * dev relayer) is decided by the environment-aware app layer.
 */
export interface TeeSignerSource {
  /** Short non-secret label for connect logging. */
  readonly label: string
  /** Resolve a signer. Returns `undefined` for a benign skip (nothing to
   *  connect yet); throws for a real failure (which triggers `refresh`). */
  load(): Promise<TeeSigner | undefined>
  /** Subscribe to "reload now" signals (e.g. an oxide manifest roll).
   *  Returns an unsubscribe fn. Static sources may omit it. */
  subscribe?(onChange: () => void): () => void
  /** Asked once after a failed `load()`; a source backed by a refreshable
   *  manifest can re-fetch so the next `subscribe` tick reconnects. */
  refresh?(): void
}

export interface OxideTeeSignerSourceOptions {
  /** L1 JSON-RPC URL for the chain the TEE binding lives on. */
  l1RpcUrl: string
  /** Viem `Chain` for the L1 (must match `l1RpcUrl`). */
  l1Chain: Chain
}

/**
 * Attested signer source for testnet/mainnet. The enclave URL + portal flow
 * from the oxide env-registry tuple (`ContractService.getOxideClient()`); the
 * source reads the current tuple per `load()` so a fresh enclave URL is never
 * mixed with a stale portal. `subscribe` refires on manifest rolls.
 *
 * The client is resolved lazily inside each method — never at construction —
 * so the source can be built before `ContractService` has its singleton.
 */
export function createOxideTeeSignerSource(options: OxideTeeSignerSourceOptions): TeeSignerSource {
  const { l1RpcUrl, l1Chain } = options

  const getClient = () => {
    try {
      return ContractService.getInstance().getOxideClient()
    } catch {
      // getInstance throws before the provider constructs the singleton.
      return undefined
    }
  }

  return {
    label: `remote:${l1Chain.id}`,
    async load() {
      const tuple = getClient()?.getCurrentTuple()
      if (!tuple) return undefined // degraded boot — no manifest tuple yet
      const { portal, enclaveUrl } = tuple
      // Defend against a malformed portal. The client validates the manifest,
      // but an empty value would otherwise pass straight into
      // TEEPortalContract and fail far from here with an opaque viem message.
      if (!/^0x[0-9a-fA-F]{40}$/.test(portal)) {
        console.warn("[teeSignerSource] connect skipped: portal address missing or malformed", {
          portal,
        })
        return undefined
      }
      // `@aztec/ethereum`'s `ViemClient` requires
      // `FallbackTransport<HttpTransport[]>` — wrap the single http transport
      // in `fallback([...])` to match what `loadTeeSigner` (and
      // `TEEPortalContract` underneath) expects. The http `timeout` bounds the
      // L1 reads (`portal.getTeeBinding`, `portal.isPcr0Approved`) that
      // `RemoteTeeSigner.connect()` makes outside its own AbortController.
      //
      // `as unknown as ...` papers over a readonly-vs-mutable tuple mismatch
      // between the viem copy here and the aztec-vendored viem the SDK uses —
      // runtime types are compatible; this is purely a cross-node_modules TS
      // visibility issue. `unknown` over `any` keeps the param shape checkable.
      const viemClient = createPublicClient({
        chain: l1Chain,
        transport: fallback([http(l1RpcUrl, { timeout: 10_000 })]),
      }) as unknown as Parameters<typeof loadTeeSigner>[2]
      return await loadTeeSigner(enclaveUrl, portal as Hex, viemClient)
    },
    subscribe(onChange) {
      const client = getClient()
      if (!client) return () => {}
      return client.subscribe(() => onChange())
    },
    refresh() {
      try {
        void getClient()?.refresh()
      } catch {
        // getInstance can throw in teardown races; degraded state stands.
      }
    },
  }
}

export interface SandboxTeeSignerSourceOptions {
  /** Bridge-relayer base URL hosting the local dev `/tee-signer` endpoint. */
  relayerUrl: string
  /** Extra headers sent to the relayer (e.g. dev-tier edge shared secret). */
  headers?: Record<string, string>
}

/**
 * Sandbox signer source. The local network has no enclave/manifest, so the
 * signer is a static proxy to the bridge-relayer's dev `/tee-signer` endpoint.
 * Connected once; no `subscribe`/`refresh` (nothing rolls in sandbox).
 */
export function createSandboxTeeSignerSource(
  options: SandboxTeeSignerSourceOptions,
): TeeSignerSource {
  const { relayerUrl, headers } = options
  return {
    label: `sandbox-relayer:${relayerUrl}`,
    async load() {
      return await loadSandboxTeeSigner(relayerUrl, { headers })
    },
  }
}
