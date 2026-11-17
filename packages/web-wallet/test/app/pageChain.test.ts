// @vitest-environment node
/** The page's reads beside its chain facts: each kept as long as it holds, and none starts a wallet. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { ASSET_TUPLE_TIMEOUT_MS, type QueryEntry } from "@obsidion/front-core"
import {
  createPageChain,
  depositTokenReads,
  RESOLVER_OPERATOR_REUSE_MS,
  slotGrids,
} from "../../src/app/pageChain"
import { DEMO_OXIDE_DEPLOYMENT, DEMO_OXIDE_TUPLE } from "../../src/dev/demoFixtures"
import { createPageWallet } from "../../src/platform/wallet"
import type { WebWalletConfig } from "../../src/config/env"
import type { PageChain } from "../../src/session/pageChain"
import { testChain, testQuery } from "../support/query"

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
  it("shares an oxideEnv read that outlasts its reuse window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const node = heldL1()
    const tuple = {
      ...DEMO_OXIDE_TUPLE,
      accountMetadataRegistry: address("ae"),
      deployedAtBlock: "1",
    }
    const reads = createPageChain(config, testChain(), undefined, {
      tuple,
      deployment: DEMO_OXIDE_DEPLOYMENT,
    })
    const first = reads.oxideEnv.read()
    await vi.waitFor(() => expect(node.requests).toBe(1))
    vi.setSystemTime(Date.now() + RESOLVER_OPERATOR_REUSE_MS + 1)
    const second = reads.oxideEnv.read()
    // A second read would reach the node by now.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(node.requests).toBe(1)
    node.release()
    const [a, b] = await Promise.allSettled([first, second])
    expect(outcome(b)).toBe(outcome(a))
  })

  it("keeps one fleet signer per fleet and portal, and connects a failed one on its next call", async () => {
    vi.useFakeTimers()
    fetchMock.mockRejectedValue(new Error("fleet down"))
    const reads = createPageChain(config, testChain())
    const signer = reads.connectFleetSigner(FLEET, PORTAL)
    expect(reads.connectFleetSigner(FLEET, `0x${PORTAL.slice(2).toUpperCase()}`)).toBe(signer)
    expect(reads.connectFleetSigner(FLEET, FEE_TOKEN)).not.toBe(signer)
    const failed = expect(signer.ready()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10 * ASSET_TUPLE_TIMEOUT_MS)
    await failed
    const calls = fetchMock.mock.calls.length
    const again = expect(reads.connectFleetSigner(FLEET, PORTAL).ready()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10 * ASSET_TUPLE_TIMEOUT_MS)
    await again
    expect(fetchMock.mock.calls.length).toBeGreaterThan(calls)
  })

  /** When each failed load of `entry` lands, while the returned stop is not called. */
  const failures = (entry: QueryEntry<unknown>) => {
    const at: number[] = []
    const off = entry.subscribe(() => {
      const s = entry.get()
      if (s.status === "failed" && !s.refreshing) at.push(Date.now())
    })
    return { at, off }
  }

  it("reads a SIPA's failed terms again every 15 s while subscribed, and stops after", async () => {
    vi.useFakeTimers()
    const l1 = heldL1()
    l1.release()
    const reads = createPageChain(config, testChain())
    const terms = reads.sipaPortalTerms({ forwardingTable: address("fb"), intent: 1 }, undefined)
    const failed = failures(terms)
    await vi.waitFor(() => expect(failed.at).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(failed.at).toHaveLength(2))
    failed.off()
    const requests = l1.requests
    await vi.advanceTimersByTimeAsync(60_000)
    expect(terms.get()).toMatchObject({ status: "failed" })
    expect(l1.requests).toBe(requests)
  })

  it("reads a failed capacity key again from 15 s, doubling, only while subscribed", async () => {
    vi.useFakeTimers()
    const reads = createPageChain(config, testChain())
    // The pinned deployment has no bridge for this row.
    const key = reads.capacityKey(address("0b"))
    const failed = failures(key)
    await vi.waitFor(() => expect(failed.at).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(failed.at).toHaveLength(2))
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(failed.at).toHaveLength(3))
    const [first, second, third] = failed.at as [number, number, number]
    expect(second - first).toBeGreaterThanOrEqual(15_000)
    expect(second - first).toBeLessThan(29_000)
    expect(third - second).toBeGreaterThan(29_000)
    failed.off()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(failed.at).toHaveLength(3)
    expect(key.get()).toMatchObject({ status: "failed" })
  })

  it("reads the slot grid off the page's node, with no wallet up", async () => {
    const node = { getL1Constants: async () => ({ l1GenesisTime: 1_700n, slotDuration: 36 }) }
    await expect(slotGrids(testQuery(), () => node as never).read()).resolves.toEqual({
      l1GenesisTime: 1_700,
      slotDuration: 36,
    })
  })

  it("starts no wallet, whatever read a page starts", async () => {
    vi.useFakeTimers()
    const { openWallet, walletWanted } = createPageWallet({} as never)
    openWallet({} as never, {} as never, () => Promise.reject(new Error("booted")))
    const reads = createPageChain(config, testChain())
    const services = {
      withdrawalRails: reads.withdrawalRails(),
      swapSimulator: reads.swapSimulator(DEMO_OXIDE_TUPLE),
      connectFleetSigner: reads.connectFleetSigner("https://fleet.example/rpc", PORTAL),
    }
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
      currentTxAmountCap: reads.currentTxAmountCap,
      capacityKey: reads.capacityKey(FEE_TOKEN),
      portalDomain: reads.portalDomain(PORTAL),
      bridgeOfToken: reads.bridgeOfToken(FEE_TOKEN),
      withdrawalExecutorAt: reads.withdrawalExecutorAt(PORTAL),
      executorPortalAt: reads.executorPortalAt(PORTAL),
      executorSubsidyAt: reads.executorSubsidyAt(PORTAL),
      activeWithdrawalExecutor: reads.activeWithdrawalExecutor,
      paylinkExecutor: reads.paylinkExecutor(FEE_TOKEN),
      paylinkTuple: reads.paylinkTuple(FEE_TOKEN),
      holdings: reads.holdings,
      holdingPrice: reads.holdingPrice({ held: DEMO_OXIDE_DEPLOYMENT.pinned }),
      savingsPrice: reads.savingsPrice,
      savingsPrices: reads.savingsPrices,
      tagResolution: reads.tagResolution("alice"),
      retiredRollupMajor: reads.retiredRollupMajor(PORTAL),
    } satisfies Record<
      Exclude<
        keyof PageChain,
        | "invalidateDeployment"
        | "broadcasterArtifact"
        | "ensClient"
        | "ensName"
        | "scans"
        | "bridgeChainClient"
        | "bridgeOut"
        | "originChain"
        | keyof typeof services
        | "teeSignerOfToken"
      >,
      QueryEntry<unknown>
    >
    // The page's reads beside its chain's.
    const page = [
      slotGrids(testQuery(), () => ({ getL1Constants: () => Promise.reject(new Error("down")) })),
      depositTokenReads(testQuery(), { config, chain: reads })("deposit"),
    ]
    const settled = Promise.allSettled([
      ...[...Object.values(every), ...page].map((entry: QueryEntry<unknown>) => entry.read()),
      ...Object.values(services).map((built) => built.ready()),
      reads.teeSignerOfToken(FEE_TOKEN),
    ])
    await vi.advanceTimersByTimeAsync(10 * ASSET_TUPLE_TIMEOUT_MS)
    await settled
    expect(walletWanted.get()).toBe(false)
  })
})
