// @vitest-environment node
/** The page's manifest reads: one fetch serves the tuple and the table, each kept as long as it holds. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { readyValue, type Resource } from "@obsidion/front-core"
import {
  createPageChain,
  DEPLOYMENT_TABLE_TTL_MS,
  depositTokenReads,
  RESOLVER_OPERATOR_REUSE_MS,
  slotGrid,
} from "../../src/app/pageChain"
import { ASSET_TUPLE_TIMEOUT_MS } from "../../src/config/oxideTuple"
import { DEMO_OXIDE_DEPLOYMENT, DEMO_OXIDE_TUPLE } from "../../src/dev/demoFixtures"
import { createPageWallet } from "../../src/platform/wallet"
import type { WebWalletConfig } from "../../src/config/env"
import type { PageChain } from "../../src/session/pageChain"

const address = (byte: string) => `0x${byte.repeat(20)}` as const
const PORTAL = address("a1")
const FEE_TOKEN = address("da")
const FLEET = "https://fleet.example/rpc"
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
const fetchMock = vi.fn<(...args: unknown[]) => Promise<Response>>(async () => served())
vi.stubGlobal("fetch", fetchMock)
afterEach(() => {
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
    if (!String(url).startsWith(config.l1RpcUrl)) return served()
    node.requests++
    await held
    const body = JSON.parse((init as RequestInit).body as string)
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  })
  return node
}

const outcome = (settled: PromiseSettledResult<unknown>) =>
  settled.status === "fulfilled" ? settled.value : settled.reason

describe("createPageChain", () => {
  it("reads the tuple, the deployment and the fee bridge off one manifest fetch", async () => {
    const reads = createPageChain(config)
    const [tuple, { pinned }, fee] = await Promise.all([
      readyValue(reads.oxideTuple),
      readyValue(reads.oxideDeployment),
      readyValue(reads.feeTokenBridgeTuple),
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
    expect(await readyValue(reads.oxideTuple)).toBe(DEMO_OXIDE_TUPLE)
    const table = await readyValue(reads.deploymentTable)
    expect(await readyValue(reads.deploymentTable)).toBe(table)
    expect(table.deployment).toBe(deployment)
    reads.deploymentTable.refresh()
    const fresh = await readyValue(reads.deploymentTable)
    expect(fresh).not.toBe(table)
    vi.setSystemTime(Date.now() + DEPLOYMENT_TABLE_TTL_MS + 1)
    expect(await readyValue(reads.deploymentTable)).not.toBe(fresh)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each<[string, number, (reads: PageChain) => Resource<unknown>]>([
    ["deploymentTable", DEPLOYMENT_TABLE_TTL_MS, (reads) => reads.deploymentTable],
    ["oxideEnv", RESOLVER_OPERATOR_REUSE_MS, (reads) => reads.oxideEnv],
  ])("shares a %s read that outlasts its reuse window", async (_, keepMs, read) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const node = heldL1()
    const tuple = {
      ...DEMO_OXIDE_TUPLE,
      accountMetadataRegistry: address("ae"),
      deployedAtBlock: "1",
    }
    const reads = createPageChain(config, undefined, { tuple, deployment: DEMO_OXIDE_DEPLOYMENT })
    const first = readyValue(read(reads))
    await vi.waitFor(() => expect(node.requests).toBe(1))
    vi.setSystemTime(Date.now() + keepMs + 1)
    const second = readyValue(read(reads))
    // A second read would reach the node by now.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(node.requests).toBe(1)
    node.release()
    const [a, b] = await Promise.allSettled([first, second])
    expect(outcome(b)).toBe(outcome(a))
  })

  it("revalidates every manifest fetch after an invalidation, keeps no failed read, and keeps the tuple", async () => {
    const reads = createPageChain(config)
    const tuple = await readyValue(reads.oxideTuple)
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }))
    reads.invalidateDeployment()
    await expect(readyValue(reads.oxideDeployment)).rejects.toThrow("503")
    await readyValue(reads.oxideDeployment)
    expect(await readyValue(reads.oxideTuple)).toBe(tuple)
    expect(fetchMock.mock.calls.map((call) => call[1])).toEqual([
      undefined,
      { cache: "no-cache" },
      { cache: "no-cache" },
    ])
  })

  it("times out a stalled fetch, and reads it again once per portal", async () => {
    vi.useFakeTimers()
    const reads = createPageChain(config)
    fetchMock.mockReturnValueOnce(new Promise(() => {}))
    const stalled = expect(readyValue(reads.portalTuple(PORTAL))).rejects.toMatchObject({
      code: "timeout",
    })
    await vi.advanceTimersByTimeAsync(ASSET_TUPLE_TIMEOUT_MS)
    await stalled
    const tuple = await readyValue(reads.portalTuple(PORTAL.toUpperCase().replace("0X", "0x")))
    expect(await readyValue(reads.portalTuple(PORTAL))).toBe(tuple)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("keeps one fleet signer per fleet and portal, and connects a failed one again", async () => {
    vi.useFakeTimers()
    fetchMock.mockRejectedValue(new Error("fleet down"))
    const reads = createPageChain(config)
    const signer = reads.connectFleetSigner(FLEET, PORTAL)
    expect(reads.connectFleetSigner(FLEET, `0x${PORTAL.slice(2).toUpperCase()}`)).toBe(signer)
    expect(reads.connectFleetSigner(FLEET, FEE_TOKEN)).not.toBe(signer)
    const failed = expect(readyValue(signer)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10 * ASSET_TUPLE_TIMEOUT_MS)
    await failed
    const calls = fetchMock.mock.calls.length
    const again = expect(readyValue(signer)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10 * ASSET_TUPLE_TIMEOUT_MS)
    await again
    expect(fetchMock.mock.calls.length).toBeGreaterThan(calls)
  })

  it("demands no wallet, whatever read a page demands", async () => {
    vi.useFakeTimers()
    const { openWallet, wallet, walletDemanded } = createPageWallet({} as never)
    openWallet({} as never, {} as never, () => Promise.reject(new Error("booted")))
    const reads = createPageChain(config)
    const every = {
      oxideTuple: reads.oxideTuple,
      oxideDeployment: reads.oxideDeployment,
      feeTokenBridgeTuple: reads.feeTokenBridgeTuple,
      deploymentTable: reads.deploymentTable,
      sipaDeploymentTable: reads.sipaDeploymentTable(address("fc")),
      retiredRollupSources: reads.retiredRollupSources,
      otherManifestSources: reads.otherManifestSources,
      manifestBridges: reads.manifestBridges,
      manifestDeployments: reads.manifestDeployments,
      portalTuple: reads.portalTuple(PORTAL),
      oxideEnv: reads.oxideEnv,
      tokenImmutables: reads.tokenImmutables(PORTAL),
      tokenImmutablesOf: reads.tokenImmutablesOf(FEE_TOKEN),
      sipaPortalTerms: reads.sipaPortalTerms({ forwardingTable: PORTAL, intent: 0 }, undefined),
      tokenMetadata: reads.tokenMetadata(FEE_TOKEN),
      txAmountCap: reads.txAmountCap(PORTAL),
      rowTxAmountCap: reads.rowTxAmountCap(FEE_TOKEN),
      currentTxAmountCap: reads.currentTxAmountCap,
      portalDomain: reads.portalDomain(PORTAL),
      bridgeOfToken: reads.bridgeOfToken(FEE_TOKEN),
      withdrawalExecutorAt: reads.withdrawalExecutorAt(PORTAL),
      activeWithdrawalExecutor: reads.activeWithdrawalExecutor,
      paylinkExecutor: reads.paylinkExecutor(FEE_TOKEN),
      capacityKey: reads.capacityKey(),
      retiredRollupMajor: reads.retiredRollupMajor(PORTAL),
      executorSubsidyAt: reads.executorSubsidyAt(PORTAL),
      withdrawalRails: reads.withdrawalRails,
      swapSimulator: reads.swapSimulator(DEMO_OXIDE_TUPLE),
      skyFactoryPortalsAt: reads.skyFactoryPortalsAt(PORTAL),
      teeSignerOfToken: reads.teeSignerOfToken(FEE_TOKEN),
      connectFleetSigner: reads.connectFleetSigner("https://fleet.example/rpc", PORTAL),
      skySavings: reads.skySavings,
      savingsTuple: reads.savingsTuple,
      tagResolution: reads.tagResolution("alice"),
    } satisfies Record<
      Exclude<
        keyof PageChain,
        "invalidateDeployment" | "broadcasterArtifact" | "ensClient" | "ensName" | "scans"
      >,
      Resource<unknown>
    >
    // The page's reads beside its manifest reads; the slot grid waits for the wallet.
    slotGrid(wallet).demand()
    depositTokenReads({ config, chain: reads })("deposit").demand()
    const settled = Promise.allSettled(
      Object.values(every).map((read: Resource<unknown>) => readyValue(read)),
    )
    await vi.advanceTimersByTimeAsync(10 * ASSET_TUPLE_TIMEOUT_MS)
    await settled
    expect(walletDemanded.get()).toBe(false)
  })
})
