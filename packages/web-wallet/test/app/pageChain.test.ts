/** The page's manifest reads: one fetch serves the tuple and the table, each kept as long as it holds. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { createPageChain } from "../../src/app/pageChain"
import { DEPLOYMENT_TABLE_TTL_MS } from "../../src/config/oxideTuple"
import { DEMO_OXIDE_DEPLOYMENT, DEMO_OXIDE_TUPLE } from "../../src/dev/demoFixtures"
import type { WebWalletConfig } from "../../src/config/env"

const address = (byte: string) => `0x${byte.repeat(20)}`
const PORTAL = address("a1")
const FEE_TOKEN = address("da")
const manifest = {
  schemaVersion: "5",
  deployments: [
    {
      label: "v6",
      updatedAt: "2026-10-20T00:00:00Z",
      deployedAt: "2026-10-01T00:00:00Z",
      enclaveUrl: "https://fleet.example/rpc",
      rollupVersion: "1",
      chainId: "11155111",
      forwardingTable: address("fb"),
      feeToken: FEE_TOKEN,
      bridges: [{ token: FEE_TOKEN, portal: PORTAL, l2Token: `0x${"a1".repeat(32)}` }],
    },
  ],
}

const config = {
  oxideProfile: { manifestUrl: "https://oxide.example/page-reads.json", portal: PORTAL },
  network: Network.TESTNET,
  l1RpcUrl: "http://l1.test",
} as unknown as WebWalletConfig

const served = () => new Response(JSON.stringify(manifest))
const fetchMock = vi.fn(async (..._args: unknown[]) => served())
vi.stubGlobal("fetch", fetchMock)
afterEach(() => {
  fetchMock.mockReset().mockImplementation(async () => served())
  vi.useRealTimers()
})

describe("createPageChain", () => {
  it("reads the tuple, the deployment and the fee bridge off one manifest fetch", async () => {
    const reads = createPageChain(config)
    const [tuple, { pinned }, fee] = await Promise.all([
      reads.oxideTuple(),
      reads.oxideDeployment(),
      reads.feeTokenBridgeTuple(),
    ])
    expect(tuple).toBe(pinned.tuple)
    expect(fee).toBe(tuple)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("serves the primed reads with no fetch, and keeps the table for its TTL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const deployment = { ...DEMO_OXIDE_DEPLOYMENT.deployment, bridges: [] }
    const reads = createPageChain(config, undefined, {
      tuple: DEMO_OXIDE_TUPLE,
      deployment: { ...DEMO_OXIDE_DEPLOYMENT, deployment },
    })
    expect(await reads.oxideTuple()).toBe(DEMO_OXIDE_TUPLE)
    const table = reads.deploymentTable()
    expect(reads.deploymentTable()).toBe(table)
    expect((await table).deployment).toBe(deployment)
    const fresh = reads.deploymentTable({ fresh: true })
    expect(fresh).not.toBe(table)
    vi.setSystemTime(Date.now() + DEPLOYMENT_TABLE_TTL_MS + 1)
    expect(reads.deploymentTable()).not.toBe(fresh)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("revalidates every manifest fetch after an invalidation, and keeps the tuple", async () => {
    const reads = createPageChain(config)
    const tuple = await reads.oxideTuple()
    reads.invalidateDeployment()
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }))
    await expect(reads.oxideDeployment()).rejects.toThrow("503")
    await reads.oxideDeployment()
    expect(await reads.oxideTuple()).toBe(tuple)
    expect(fetchMock.mock.calls.map((call) => call[1])).toEqual([
      undefined,
      { cache: "no-cache" },
      { cache: "no-cache" },
    ])
  })
})
