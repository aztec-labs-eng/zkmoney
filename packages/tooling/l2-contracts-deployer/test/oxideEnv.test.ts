import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { loadOxideTupleForDeploy } from "../src/oxideEnv.js"
import { manifestOxideProvenance } from "../src/manifestSlice.js"

const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"
const v4 = {
  schemaVersion: "4",
  deployments: [
    {
      schemaVersion: "1",
      label: "v1",
      portal: PORTAL,
      deployedAt: "2026-09-01T20:52:40.152Z",
      updatedAt: "2026-09-03T20:32:18.761Z",
      gitSha: "3ff4479405521b6f96369910fa3f3c526eddca96",
      rollupVersion: "1821665230",
      chainId: "11155111",
      token: "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334",
      l2Token: "0x0b7aaacded16373356f9b8dbcc95d6b002463b050af1d8f18aa3c80a6c820d95",
      enclaveUrl: "https://v1.staging.oxide.zk.money/rpc",
      accountFactory: "0x" + "4".repeat(40),
    },
  ],
}

const ENV_KEYS = ["OXIDE_MANIFEST_URL", "OXIDE_PORTAL"] as const
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  vi.unstubAllGlobals()
})

describe("loadOxideTupleForDeploy", () => {
  it("pins by OXIDE_PORTAL on a v4 document", async () => {
    process.env.OXIDE_MANIFEST_URL = "https://manifest.example/staging.v4.json"
    process.env.OXIDE_PORTAL = PORTAL.toLowerCase()
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(v4), { status: 200 })),
    )
    const read = await loadOxideTupleForDeploy(Network.TESTNET)
    expect(read.tuple.portal).toBe(PORTAL)
    expect(read.tuple.version).toBe("v1")
    expect(read.tuple.timestamp).toBe("2026-09-03T20:32:18.761Z")
  })

  it("refuses a pointer without OXIDE_PORTAL", async () => {
    process.env.OXIDE_MANIFEST_URL = "https://manifest.example/staging.v4.json"
    delete process.env.OXIDE_PORTAL
    await expect(loadOxideTupleForDeploy(Network.TESTNET)).rejects.toThrow(/OXIDE_PORTAL/)
  })
})

describe("loadOxideTupleForDeploy on a multi-bridge deployment", () => {
  const SKY_PORTAL = "0x" + "7".repeat(40)
  const { portal, token, l2Token, ...shared } = v4.deployments[0]!
  const v5 = {
    schemaVersion: "5",
    deployments: [
      {
        ...shared,
        feeToken: token,
        bridges: [
          { portal: SKY_PORTAL, token: "0x" + "8".repeat(40), l2Token: "0x" + "9".repeat(64) },
          { portal, token, l2Token },
        ],
      },
    ],
  }
  const load = (pin: string, manifest: unknown = v5) => {
    process.env.OXIDE_MANIFEST_URL = "https://manifest.example/sandbox.json"
    process.env.OXIDE_PORTAL = pin
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 })),
    )
    return loadOxideTupleForDeploy(Network.SANDBOX)
  }

  it("pins the fee-token bridge", async () => {
    expect((await load(PORTAL)).tuple.portal).toBe(PORTAL)
  })

  it("refuses another bridge of the deployment, naming the fee-token bridge", async () => {
    await expect(load(SKY_PORTAL)).rejects.toThrow(
      new RegExp(`not the fee-token bridge.*${PORTAL}`),
    )
  })

  it("tells a Sky bridge paid in the fee token by its underlying", async () => {
    const [deployment] = v5.deployments
    const [sky, dai] = deployment!.bridges
    const legacy = {
      ...v5,
      deployments: [{ ...deployment, bridges: [{ ...sky, underlying: sky!.token, token }, dai] }],
    }
    await expect(load(SKY_PORTAL, legacy)).rejects.toThrow(
      new RegExp(`not the fee-token bridge.*${PORTAL}`),
    )
  })

  it("returns the FeePool's FPC funder of the pinned deployment, not a bridge's own", async () => {
    const [deployment] = v5.deployments
    const [sky, dai] = deployment!.bridges
    const feePoolFunder = "0x" + "a".repeat(40)
    const bridgeFunder = "0x" + "c".repeat(40)
    const earlier = {
      ...deployment,
      label: "v0",
      fees: { fpcFunderFeePool: "0x" + "d".repeat(40) },
      bridges: [{ ...dai, portal: "0x" + "e".repeat(40) }],
    }
    const funded = {
      ...deployment,
      fees: { jar: "0x" + "b".repeat(40), fpcFunderFeePool: feePoolFunder },
      bridges: [sky, { ...dai, fpcFunder: bridgeFunder }],
    }
    const read = await load(PORTAL, { ...v5, deployments: [earlier, funded] })
    expect(read.fpcFunderFeePool).toBe(feePoolFunder)
    expect(read.tuple.fpcFunder).toBe(bridgeFunder)
  })

  it("returns no FeePool funder for a deployment whose fees name none", async () => {
    const [deployment] = v5.deployments
    const jarOnly = { ...deployment, fees: { jar: "0x" + "b".repeat(40) } }
    expect((await load(PORTAL)).fpcFunderFeePool).toBeUndefined()
    expect((await load(PORTAL, { ...v5, deployments: [jarOnly] })).fpcFunderFeePool).toBeUndefined()
  })
})

describe("manifestOxideProvenance", () => {
  it("carries the pinned portal beside the timestamp", () => {
    expect(
      manifestOxideProvenance({
        manifestUrl: "https://manifest.example/staging.v4.json",
        tuple: { timestamp: "2026-09-03T20:32:18.761Z", gitSha: "local", portal: PORTAL },
      }),
    ).toEqual({
      manifestUrl: "https://manifest.example/staging.v4.json",
      portal: PORTAL,
      timestamp: "2026-09-03T20:32:18.761Z",
    })
  })
})
