/**
 * SIPA resolver discovery — unit tests. Pure L1-read composition, so the
 * PublicClient is a stub dispatching on functionName; no network, no PXE.
 * The live acceptance (real Registry on Sepolia against live dev.json) is
 * env-gated behind LIVE_OXIDE=1 so default runs stay network-free.
 */

import { describe, expect, it } from "vitest"
import { createPublicClient, http, type PublicClient } from "viem"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import {
  fetchSipaResolverRecords,
  selectManifestSipaResolver,
  type SipaResolverRecord,
} from "../../src/services/sipaResolverDiscovery.js"

const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const OWNER_LIVE = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871"
const OWNER_STALE = "0x1111111111111111111111111111111111111111"
const L2_LIVE = "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456"
const L2_STALE = "0x1e3946ea94b923f81e234eae1f8428873771588422e4f1002e6cea39162a04db"
const POOL_LIVE = "0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF"
const POOL_STALE = "0xe49aBA0d10B72b11bd39a2E204f4d3aA9C466f78"
const FEE_STORE = "0x6f94c6c6014199ae899e086ec75b6a2245371ce3"

/** resolvers(owner) tuple as the Registry ABI returns it (positional). */
const RECORDS: Record<string, [unknown, string, string, string, string]> = {
  [OWNER_LIVE]: [
    { x: 1n, y: 2n },
    L2_LIVE,
    "https://gw.live/{sender}/{data}.json",
    POOL_LIVE,
    FEE_STORE,
  ],
  [OWNER_STALE]: [
    { x: 3n, y: 4n },
    L2_STALE,
    "https://gw.stale/{sender}/{data}.json",
    POOL_STALE,
    FEE_STORE,
  ],
}

function stubClient(owners: string[]): PublicClient {
  return {
    readContract: async (args: { functionName: string; args?: unknown[] }) => {
      if (args.functionName === "getResolvers") return owners
      if (args.functionName === "resolvers") {
        const [owner] = args.args as [string]
        const record = RECORDS[owner]
        if (!record) throw new Error(`no stub record for ${owner}`)
        return record
      }
      throw new Error(`unexpected read: ${args.functionName}`)
    },
  } as unknown as PublicClient
}

describe("fetchSipaResolverRecords", () => {
  it("maps every registered owner to its resolver record", async () => {
    const records = await fetchSipaResolverRecords(stubClient([OWNER_LIVE, OWNER_STALE]), REGISTRY)
    expect(records).toHaveLength(2)
    expect(records[0]).toEqual({
      owner: OWNER_LIVE,
      l2Address: L2_LIVE,
      url: "https://gw.live/{sender}/{data}.json",
      depositPool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
      // The self-resolve ECDH counterparty; the FPC pins these limbs in its config.
      resolverPublicKey: { x: 1n, y: 2n },
    })
    expect(records[1].owner).toBe(OWNER_STALE)
  })

  it("returns an empty array when no resolver is registered", async () => {
    expect(await fetchSipaResolverRecords(stubClient([]), REGISTRY)).toEqual([])
  })
})

describe("selectManifestSipaResolver", () => {
  const records: SipaResolverRecord[] = [
    {
      owner: OWNER_STALE,
      l2Address: L2_STALE,
      url: "https://gw.stale/{sender}/{data}.json",
      depositPool: POOL_STALE,
      depositFeeStore: FEE_STORE,
    },
    {
      owner: OWNER_LIVE,
      l2Address: L2_LIVE,
      url: "https://gw.live/{sender}/{data}.json",
      depositPool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
    },
  ] as SipaResolverRecord[]

  it("picks the record matching the manifest pool + fee store, skipping stale ones", () => {
    const chosen = selectManifestSipaResolver(records, {
      pool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
    })
    expect(chosen.owner).toBe(OWNER_LIVE)
    expect(chosen.l2Address).toBe(L2_LIVE)
  })

  it("matches case-insensitively (manifest vs checksummed record casing)", () => {
    const chosen = selectManifestSipaResolver(records, {
      pool: POOL_LIVE.toLowerCase(),
      depositFeeStore: FEE_STORE.toUpperCase().replace("0X", "0x"),
    })
    expect(chosen.owner).toBe(OWNER_LIVE)
  })

  it("throws when no record matches the live deployment", () => {
    expect(() =>
      selectManifestSipaResolver(records, {
        pool: "0x9999999999999999999999999999999999999999",
        depositFeeStore: FEE_STORE,
      }),
    ).toThrow(/no resolver record matches/)
  })

  it("also matches the gateway URL when the manifest carries one", () => {
    expect(() =>
      selectManifestSipaResolver(records, {
        pool: POOL_LIVE,
        depositFeeStore: FEE_STORE,
        resolverGatewayUrl: "https://gw.other/{sender}/{data}.json",
      }),
    ).toThrow(/no resolver record matches/)
    const chosen = selectManifestSipaResolver(records, {
      pool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
      resolverGatewayUrl: "https://gw.live/{sender}/{data}.json",
    })
    expect(chosen.owner).toBe(OWNER_LIVE)
  })

  it("prefers the known operator over an earlier squatter with identical record fields", () => {
    const squatter: SipaResolverRecord = {
      owner: "0xbadbadbadbadbadbadbadbadbadbadbadbadbad0",
      l2Address: L2_STALE,
      url: "https://gw.live/{sender}/{data}.json",
      depositPool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
    } as SipaResolverRecord
    const chosen = selectManifestSipaResolver([squatter, ...records], {
      pool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
      preferredOwner: OWNER_LIVE.toLowerCase(),
    })
    expect(chosen.owner).toBe(OWNER_LIVE)
    // without the preference, ordering would have picked the squatter
    const unpreferred = selectManifestSipaResolver([squatter, ...records], {
      pool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
    })
    expect(unpreferred.owner).toBe(squatter.owner)
  })
})

describe("selectManifestSipaResolver — failOnAmbiguousMatch (mainnet fail-closed)", () => {
  const twoMatching: SipaResolverRecord[] = [
    {
      owner: OWNER_LIVE,
      l2Address: L2_LIVE,
      url: "https://gw.live/{sender}/{data}.json",
      depositPool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
    },
    {
      owner: "0xbadbadbadbadbadbadbadbadbadbadbadbadbad0",
      l2Address: L2_STALE,
      url: "https://gw.live/{sender}/{data}.json",
      depositPool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
    },
  ] as SipaResolverRecord[]

  it("fails closed on multiple manifest-matching candidates with no preferred owner", () => {
    expect(() =>
      selectManifestSipaResolver(twoMatching, {
        pool: POOL_LIVE,
        depositFeeStore: FEE_STORE,
        failOnAmbiguousMatch: true,
      }),
    ).toThrow(/anti-squatter fail-closed/)
  })

  it("returns the sole candidate under failOnAmbiguousMatch when unambiguous", () => {
    const chosen = selectManifestSipaResolver([twoMatching[0]!], {
      pool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
      failOnAmbiguousMatch: true,
    })
    expect(chosen.owner).toBe(OWNER_LIVE)
  })

  it("still honors a matching preferred owner even with failOnAmbiguousMatch set", () => {
    const chosen = selectManifestSipaResolver(twoMatching, {
      pool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
      preferredOwner: OWNER_LIVE,
      failOnAmbiguousMatch: true,
    })
    expect(chosen.owner).toBe(OWNER_LIVE)
  })

  it("first-matches (no throw) when failOnAmbiguousMatch is off — testnet behavior", () => {
    const chosen = selectManifestSipaResolver(twoMatching, {
      pool: POOL_LIVE,
      depositFeeStore: FEE_STORE,
    })
    expect(chosen.owner).toBe(OWNER_LIVE)
  })
})

describe.runIf(process.env.LIVE_OXIDE === "1")("live dev.json resolver discovery", () => {
  it("selects the Labs resolver record consistent with the live manifest", async () => {
    const manifest = await (await fetch("https://d1162cdsa8f9md.cloudfront.net/dev.json")).json()
    const { tuple } = extractOxideEnvTuple(manifest, "v4")
    if (!tuple.registry || !tuple.pool || !tuple.depositFeeStore) {
      throw new Error("live dev.json lacks the SIPA surface")
    }

    const client = createPublicClient({
      transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"),
    }) as PublicClient

    const records = await fetchSipaResolverRecords(client, tuple.registry as never)
    const chosen = selectManifestSipaResolver(records, {
      pool: tuple.pool,
      depositFeeStore: tuple.depositFeeStore,
    })
    // The resolver's L2 broadcast account — the registerSender target.
    expect(chosen.l2Address).toBe(L2_LIVE)
    expect(chosen.url).toBe(tuple.resolverGatewayUrl)
  }, 60_000)
})
