// @vitest-environment node
/** The page's manifest reads: one fetch serves the tuple and the table, each kept as long as it holds. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { OxideManifestValidationError, pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  createChainFacts,
  DEPLOYMENT_TABLE_TTL_MS,
  MANIFEST_REUSE_MS,
  OUT_OF_DATE_POLL_MS,
  type ChainFactsConfig,
  type PrimedReads,
} from "../../src/oxide/chainFacts"
import { chainDeps } from "./chainFactsDeps"

const address = (byte: string) => `0x${byte.repeat(20)}` as const
const PORTAL = address("a1")
const FEE_TOKEN = address("da")
const L1_RPC_URL = "http://l1.test"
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
      depositSIPAFactory: address("df"),
      registrationSIPAFactory: address("ef"),
      addPasskeySIPAFactory: address("af"),
      feeToken: FEE_TOKEN,
      bridges: [{ token: FEE_TOKEN, portal: PORTAL, l2Token: `0x${"a1".repeat(32)}` }],
    },
  ],
}
const DEPLOYMENT = pinnedOxideDeployment(manifest, { portal: PORTAL })

const config: ChainFactsConfig = {
  oxideProfile: { manifestUrl: "https://oxide.example/page-reads.json", portal: PORTAL },
  network: Network.TESTNET,
}

const facts = (primed?: PrimedReads) => createChainFacts(config, chainDeps(L1_RPC_URL), primed)

/** What the host serves now: a test republishes by replacing it. */
let hosted: typeof manifest = manifest
const served = () => new Response(JSON.stringify(hosted))
const fetchMock = vi.fn<(...args: unknown[]) => Promise<Response>>(async () => served())
vi.stubGlobal("fetch", fetchMock)
afterEach(() => {
  hosted = manifest
  fetchMock.mockReset().mockImplementation(async () => served())
  vi.useRealTimers()
})

/** The L1 node: it holds every request until `release`, then reverts calls and reports no logs. */
function heldL1() {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const node = { requests: 0, release }
  const answer = ({ id, method }: { id: number; method: string }) => ({
    jsonrpc: "2.0",
    id,
    ...(method === "eth_call"
      ? { error: { code: 3, message: "execution reverted", data: "0x" } }
      : { result: method === "eth_blockNumber" ? "0x10" : [] }),
  })
  fetchMock.mockImplementation(async (url, init) => {
    if (!String(url).startsWith(L1_RPC_URL)) return served()
    node.requests++
    await held
    const body = JSON.parse((init as RequestInit).body as string)
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  })
  return node
}

const outcome = (settled: PromiseSettledResult<unknown>) =>
  settled.status === "fulfilled" ? settled.value : settled.reason

describe("createChainFacts", () => {
  it("reads the tuple, the deployment and the fee bridge off one manifest fetch", async () => {
    const reads = facts()
    const [tuple, { pinned }, fee] = await Promise.all([
      reads.oxideTuple.read(),
      reads.oxideDeployment.read(),
      reads.feeTokenBridgeTuple.read(),
    ])
    expect(tuple).toBe(pinned.tuple)
    expect(fee).toBe(tuple)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("serves every manifest read off one fetch, and fetches again for a read after its reuse window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const reads = facts()
    const [{ pinned }, tuple, bridges, retired, deployments] = await Promise.all([
      reads.oxideDeployment.read(),
      reads.portalTuple(PORTAL).read(),
      reads.manifestBridges.read(),
      reads.retiredRollupSources.read(),
      reads.manifestDeployments.read(),
    ])
    expect(tuple).toEqual(pinned.tuple)
    expect(bridges.map(({ portal }) => portal)).toEqual([PORTAL])
    expect(retired).toEqual([])
    expect(deployments.map(({ label }) => label)).toEqual(["v6"])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + MANIFEST_REUSE_MS + 1)
    // A portal this manifest does not list, so its read is a new one.
    await expect(reads.portalTuple(address("b2")).read()).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("serves the primed reads with no fetch, and keeps the table for its TTL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const deployment = { ...DEPLOYMENT.deployment, bridges: [] }
    const reads = facts({
      tuple: DEPLOYMENT.pinned.tuple,
      deployment: { ...DEPLOYMENT, deployment },
    })
    expect(await reads.oxideTuple.read()).toBe(DEPLOYMENT.pinned.tuple)
    const table = await reads.deploymentTable.read()
    expect(await reads.deploymentTable.read()).toBe(table)
    expect(table.deployment).toBe(deployment)
    reads.deploymentTable.refresh()
    const fresh = await reads.deploymentTable.read()
    expect(fresh).not.toBe(table)
    vi.setSystemTime(Date.now() + DEPLOYMENT_TABLE_TTL_MS + 1)
    expect(await reads.deploymentTable.read()).not.toBe(fresh)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("shares a deploymentTable read that outlasts its reuse window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const node = heldL1()
    const reads = facts({ tuple: DEPLOYMENT.pinned.tuple, deployment: DEPLOYMENT })
    const first = reads.deploymentTable.read()
    await vi.waitFor(() => expect(node.requests).toBe(1))
    vi.setSystemTime(Date.now() + DEPLOYMENT_TABLE_TTL_MS + 1)
    const second = reads.deploymentTable.read()
    // A second read would reach the node by now.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(node.requests).toBe(1)
    node.release()
    const [a, b] = await Promise.allSettled([first, second])
    expect(outcome(b)).toBe(outcome(a))
  })

  it("revalidates every manifest fetch after an invalidation, keeps no failed read, and keeps the tuple", async () => {
    const reads = facts()
    const tuple = await reads.oxideTuple.read()
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }))
    reads.invalidateDeployment()
    await expect(reads.oxideDeployment.read()).rejects.toThrow("503")
    await reads.oxideDeployment.read()
    expect(await reads.oxideTuple.read()).toBe(tuple)
    expect(fetchMock.mock.calls.map((call) => call[1])).toEqual([
      undefined,
      { cache: "no-cache" },
      { cache: "no-cache" },
    ])
  })

  it("times out a stalled deployment fetch, so the tuple's next read fetches again", async () => {
    vi.useFakeTimers()
    const reads = facts()
    fetchMock.mockReturnValueOnce(new Promise(() => {}))
    const stalled = expect(reads.oxideTuple.read()).rejects.toMatchObject({ code: "timeout" })
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await stalled
    expect((await reads.oxideTuple.read()).portal).toBe(PORTAL)
  })

  it("times out a stalled fetch, and reads it again once per portal", async () => {
    vi.useFakeTimers()
    const reads = facts()
    fetchMock.mockReturnValueOnce(new Promise(() => {}))
    const stalled = expect(reads.portalTuple(PORTAL).read()).rejects.toMatchObject({
      code: "timeout",
    })
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await stalled
    const tuple = await reads.portalTuple(PORTAL.toUpperCase().replace("0X", "0x")).read()
    expect(await reads.portalTuple(PORTAL).read()).toBe(tuple)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe("on mainnet", () => {
  const EARLIER_MANIFEST = "https://oxide.example/earlier.json"
  const EARLIER_PORTAL = address("b5")
  const RELAY = {
    relayLedger: `0x${"a1".repeat(32)}`,
    relayExecutor: address("c1"),
    oxideWithdrawer: address("d1"),
  }
  /** A deployment on `rollupVersion` that the mainnet gate accepts, with `fields`. */
  const published = (label: string, rollupVersion: string, portal: string, fields = {}) => ({
    ...manifest.deployments[0]!,
    label,
    rollupVersion,
    nameRegistry: address("e1"),
    accountFactory: address("e2"),
    namePortal: address("e3"),
    resolverOperator: address("e4"),
    resolverGatewayUrl: "https://resolver.example/{sender}/{data}.json",
    bridges: [
      {
        token: FEE_TOKEN,
        portal,
        l2Token: `0x${"a1".repeat(32)}`,
        plainWithdrawalExecutor: address("e5"),
      },
    ],
    ...fields,
  })
  /** The facts of a page whose manifest lists `deployments`, with an earlier generation's beside it. */
  const mainnetFacts = (deployments: ReturnType<typeof published>[]) => {
    const earlier = [published("v5", "5", EARLIER_PORTAL)]
    fetchMock.mockImplementation(async (url) =>
      Response.json({
        schemaVersion: "5",
        deployments: url === EARLIER_MANIFEST ? earlier : deployments,
      }),
    )
    return createChainFacts(
      {
        ...config,
        network: Network.MAINNET,
        sourceRollups: [{ manifestUrl: EARLIER_MANIFEST, pins: [{ portal: EARLIER_PORTAL }] }],
      },
      chainDeps(L1_RPC_URL),
    )
  }

  it("reads the deployments from before the relay contracts", async () => {
    const reads = mainnetFacts([
      published("v6", "6", PORTAL, RELAY),
      published("v6-before", "6", address("b6")),
    ])
    expect((await reads.oxideTuple.read()).relayExecutor).toBe(RELAY.relayExecutor)
    const sources = await reads.retiredRollupSources.read()
    expect(sources.map(({ portal }) => portal)).toEqual([EARLIER_PORTAL])
    const deployments = await reads.manifestDeployments.read()
    expect(deployments.map(({ label }) => label)).toEqual(["v6", "v6-before"])
  })

  it("refuses its own deployment without the relay contracts", async () => {
    const reads = mainnetFacts([published("v6", "6", PORTAL)])
    await expect(reads.oxideDeployment.read()).rejects.toThrow(OxideManifestValidationError)
  })
})

describe("outOfDate", () => {
  /** The manifest republished with `changes` to its one deployment. */
  const republish = (changes: Record<string, unknown>) => {
    hosted = { ...manifest, deployments: [{ ...manifest.deployments[0]!, ...changes }] }
  }
  /** The page's facts, booted on the hosted manifest, with the live profile pinning `portal`. */
  const booted = async (portal: () => Promise<string> = async () => PORTAL) => {
    const reads = createChainFacts(config, { ...chainDeps(L1_RPC_URL), liveProfilePortal: portal })
    await reads.oxideTuple.read()
    return reads
  }
  const manifestFetches = () =>
    fetchMock.mock.calls.filter(([url]) => url === config.oxideProfile.manifestUrl).length

  it("answers true once the manifest moves the pinned portal to a new enclave", async () => {
    const reads = await booted()
    expect(await reads.outOfDate.read()).toBe(false)
    republish({ enclaveUrl: "https://fleet-2.example/rpc", updatedAt: "2026-11-01T00:00:00Z" })
    reads.outOfDate.refresh()
    expect(await reads.outOfDate.read()).toBe(true)
    expect((await reads.oxideTuple.read()).enclaveUrl).toBe("https://fleet.example/rpc")
  })

  it.each([
    ["only moves its time", {}],
    ["comes from another commit", { gitSha: "b".repeat(40) }],
    [
      "only adds a feature",
      { features: { migration: { project: "migration", bridges: {}, contracts: {} } } },
    ],
  ])("answers false to a republish that %s", async (_, changes) => {
    const reads = await booted()
    republish({ ...changes, updatedAt: "2026-11-01T00:00:00Z" })
    expect(await reads.outOfDate.read()).toBe(false)
  })

  it("answers false to an older copy of the manifest, whatever it holds", async () => {
    const reads = await booted()
    republish({ enclaveUrl: "https://fleet-0.example/rpc", updatedAt: "2026-10-01T00:00:00Z" })
    expect(await reads.outOfDate.read()).toBe(false)
  })

  it("answers true once the live profile pins another portal, with no manifest fetch", async () => {
    const reads = await booted(async () => address("b2"))
    fetchMock.mockClear()
    expect(await reads.outOfDate.read()).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("answers from the manifest while the live profile cannot be read", async () => {
    const reads = await booted(() => Promise.reject(new Error("the config service is down")))
    expect(await reads.outOfDate.read()).toBe(false)
    republish({ enclaveUrl: "https://fleet-2.example/rpc", updatedAt: "2026-11-01T00:00:00Z" })
    reads.outOfDate.refresh()
    expect(await reads.outOfDate.read()).toBe(true)
  })

  it("polls while subscribed, and fetches no more once it answers true", async () => {
    vi.useFakeTimers()
    const reads = await booted()
    const off = reads.outOfDate.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(reads.outOfDate.get()).toMatchObject({ status: "ready", value: false })
    republish({ enclaveUrl: "https://fleet-2.example/rpc", updatedAt: "2026-11-01T00:00:00Z" })
    await vi.advanceTimersByTimeAsync(OUT_OF_DATE_POLL_MS)
    expect(reads.outOfDate.get()).toMatchObject({ status: "ready", value: true })
    const fetches = manifestFetches()
    await vi.advanceTimersByTimeAsync(3 * OUT_OF_DATE_POLL_MS)
    expect(manifestFetches()).toBe(fetches)
    off()
  })

  it("answers false on a primed page, with no fetch", async () => {
    const reads = facts({ tuple: DEPLOYMENT.pinned.tuple, deployment: DEPLOYMENT })
    expect(await reads.outOfDate.read()).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
