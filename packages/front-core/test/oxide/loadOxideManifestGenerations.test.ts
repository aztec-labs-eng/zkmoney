/**
 * loadOxideManifestGenerations — every generation on the pinned rollup, pinned first.
 *
 * A generation roll keeps the rollup version and deploys a new pool, and a SIPA address commits to
 * its generation's pool. Anything that must reproduce an address (recovery reconstructing an
 * undeployed deposit) therefore needs the retired generations too: reconstructing from the pinned
 * tuple alone strands every deposit taken before the roll.
 */
import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { loadOxideManifestGenerations } from "../../src/oxide/loadOxideManifestTuple"

const ROLLUP = "1821665230"
const V3_PORTAL = "0xD10a5E631Acd5284D2370a474b03FeD5024D6776"
const V6_PORTAL = "0x01666fB705b5e01B2321A9449E2E30EC41c58Cec"
const V3_POOL = "0x2c5a54e7FFF0593778371eE02A8b31e39c0CF8Fc"
const V6_POOL = "0x5C079aCDAE1c890f92A09fC009B99328cfE99CAD"
const FACTORY = "0x7d0f21b3d5d124a16687f0ad654f8c950d33cf1d"

function entry(patch: Record<string, unknown>) {
  return {
    schemaVersion: "1",
    label: "v",
    gitSha: "46fe7b82076bc151bffa2aba76f1d6a577e25142",
    deployedAt: "2026-09-07T14:43:18.799Z",
    updatedAt: "2026-09-07T14:43:18.799Z",
    token: "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334",
    l2Token: "0x289a041020122d8ddfa32dca4300bc6597494dd77bb5f94261e9c0493331d031",
    enclaveUrl: "https://v.staging.oxide.zk.money/rpc",
    rollupVersion: ROLLUP,
    chainId: "11155111",
    sipaFactory: FACTORY,
    depositFeeStore: "0x4ea68b03d17faec5bbf8edd93a68710c271ff375",
    ...patch,
  }
}

const manifest = (deployments: unknown[]) => ({ schemaVersion: "4", deployments })

const fetchOf = (body: unknown) =>
  (async () => ({ ok: true, json: async () => body })) as unknown as typeof fetch

const load = (body: unknown, portal: string) =>
  loadOxideManifestGenerations({
    manifestUrl: "https://env-registry.example/staging.v4.json",
    portal,
    network: Network.TESTNET,
    fetchImpl: fetchOf(body),
  })

describe("loadOxideManifestGenerations", () => {
  it("returns the pinned generation first, then the others on that rollup", async () => {
    const generations = await load(
      manifest([
        entry({ label: "v3", portal: V3_PORTAL, pool: V3_POOL }),
        entry({ label: "v6", portal: V6_PORTAL, pool: V6_POOL }),
      ]),
      V6_PORTAL,
    )

    expect(generations.map((t) => t.portal)).toEqual([V6_PORTAL, V3_PORTAL])
    // The pools differ, which is the whole point: the address commits to one of them.
    expect(generations.map((t) => t.pool)).toEqual([V6_POOL, V3_POOL])
  })

  it("still yields the retired generation when the newest one is pinned", async () => {
    const generations = await load(
      manifest([
        entry({ label: "v3", portal: V3_PORTAL, pool: V3_POOL }),
        entry({ label: "v6", portal: V6_PORTAL, pool: V6_POOL }),
      ]),
      V6_PORTAL,
    )
    expect(generations).toHaveLength(2)
    expect(generations.some((t) => t.pool === V3_POOL)).toBe(true)
  })

  it("leaves out a deployment on a different rollup", async () => {
    const generations = await load(
      manifest([
        entry({ label: "v6", portal: V6_PORTAL, pool: V6_POOL }),
        entry({
          label: "other",
          portal: "0x00000000000000000000000000000000000000ff",
          pool: "0x00000000000000000000000000000000000000ee",
          rollupVersion: "999",
        }),
      ]),
      V6_PORTAL,
    )
    expect(generations.map((t) => t.portal)).toEqual([V6_PORTAL])
  })

  it("is a single generation when nothing has rolled yet", async () => {
    const generations = await load(
      manifest([entry({ label: "v6", portal: V6_PORTAL, pool: V6_POOL })]),
      V6_PORTAL,
    )
    expect(generations.map((t) => t.pool)).toEqual([V6_POOL])
  })
})
