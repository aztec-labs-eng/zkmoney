/**
 * The shared resolution entrypoint's manifest sourcing: a caller-supplied pre-loaded tuple
 * short-circuits the manifest fetch (web type-ahead reads its cached tuple), while omitting it
 * fetches the pinned manifest as always.
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { Network } from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { resolveTagViaRegistry } from "../../src/oxide/registryTagResolution"

const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const AMR = "0x1c903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const L2_ADDRESS = `0x${"11".repeat(32)}`
const MANIFEST_URL = "http://registry.local/oxide/dev.json"

function stubClient(seen: string[] = []): PublicClient {
  return {
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
      seen.push(address)
      if (functionName === "ownerOf") return ACCOUNT
      if (functionName === "hasUserRecord") return true
      if (functionName === "getUserRecord")
        return {
          l2Address: L2_ADDRESS,
          rollupVersion: 4n,
          publicKey: { x: 1n, y: 2n },
          resolverOperator: ACCOUNT,
        }
      if (functionName === "getData") return "0x"
      throw new Error(`unexpected read: ${functionName}`)
    },
  } as unknown as PublicClient
}

const TUPLE: OxideEnvTuple = {
  version: "v4",
  gitSha: "",
  timestamp: "2026-07-29T00:00:00Z",
  portal: REGISTRY,
  token: REGISTRY,
  l2Token: L2_ADDRESS,
  enclaveUrl: "http://enclave.local",
  pcr0: "",
  rollupVersion: "4",
  registry: REGISTRY,
  accountMetadataRegistry: AMR,
  ensDomain: "oxidestaging.eth",
}

function manifest(): unknown {
  return {
    schemaVersion: "2",
    versions: {
      v4: {
        current: {
          timestamp: TUPLE.timestamp,
          portal: TUPLE.portal,
          token: TUPLE.token,
          l2Token: TUPLE.l2Token,
          enclaveUrl: TUPLE.enclaveUrl,
          rollupVersion: TUPLE.rollupVersion,
          nameRegistry: TUPLE.registry,
          accountMetadataRegistry: TUPLE.accountMetadataRegistry,
          ensDomain: TUPLE.ensDomain,
        },
      },
    },
  }
}

function baseOpts() {
  return {
    publicClient: stubClient(),
    manifestUrl: MANIFEST_URL,
    version: "v4",
    network: Network.SANDBOX,
    chainId: 31337,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("resolveTagViaRegistry manifest sourcing", () => {
  it("a supplied tuple short-circuits the manifest fetch", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)

    const result = await resolveTagViaRegistry("alice", { ...baseOpts(), tuple: TUPLE })

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(result.status).toBe("resolved")
  })

  it("without a tuple the pinned manifest is fetched", async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => manifest() }))
    vi.stubGlobal("fetch", fetchSpy)

    const result = await resolveTagViaRegistry("alice", baseOpts())

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledWith(MANIFEST_URL)
    expect(result.status).toBe("resolved")
  })
})

describe("resolveTagViaRegistry with a portal pin", () => {
  it("selects the v4 entry by portal and reads its own registry", async () => {
    const V4_URL = "https://manifest.example/sandbox.v4.json"
    const OTHER_REGISTRY = "0x" + "77".repeat(20)
    const v4 = {
      schemaVersion: "4",
      deployments: [
        {
          schemaVersion: "1",
          label: "v4",
          portal: TUPLE.portal,
          deployedAt: TUPLE.timestamp,
          updatedAt: TUPLE.timestamp,
          rollupVersion: TUPLE.rollupVersion,
          chainId: "31337",
          token: TUPLE.token,
          l2Token: TUPLE.l2Token,
          enclaveUrl: TUPLE.enclaveUrl,
          nameRegistry: TUPLE.registry,
          ensDomain: TUPLE.ensDomain,
        },
        {
          schemaVersion: "1",
          label: "v5",
          portal: "0x" + "55".repeat(20),
          deployedAt: TUPLE.timestamp,
          updatedAt: TUPLE.timestamp,
          rollupVersion: TUPLE.rollupVersion,
          chainId: "31337",
          token: TUPLE.token,
          l2Token: "0x" + "05".repeat(32),
          enclaveUrl: TUPLE.enclaveUrl,
          nameRegistry: OTHER_REGISTRY,
          ensDomain: TUPLE.ensDomain,
        },
      ],
    }
    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => v4 }))
    vi.stubGlobal("fetch", fetchSpy)
    const seen: string[] = []

    const result = await resolveTagViaRegistry("alice", {
      ...baseOpts(),
      publicClient: stubClient(seen),
      manifestUrl: V4_URL,
      portal: TUPLE.portal,
    })

    expect(fetchSpy).toHaveBeenCalledWith(V4_URL)
    expect(result.status).toBe("resolved")
    expect(seen).toContain(TUPLE.registry)
    expect(seen).not.toContain(OTHER_REGISTRY)
  })
})
