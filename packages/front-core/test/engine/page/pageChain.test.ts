// @vitest-environment node
/**
 * Selecting the signup's resolver operator scans the deployment's whole operator log history, so
 * `oxideEnv` reuses one selection for a few minutes: the tag step starts it and the claim after
 * the passkey finds it. A failed scan is never kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, PublicClient } from "viem"
import { foundry } from "viem/chains"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  memoryBackend,
  memoryStore,
  openDatabase,
  openPageChain,
  queries,
  RESOLVER_OPERATOR_REUSE_MS,
  type PageChainConfig,
} from "../../../src/engine"

const FORWARDING_TABLE = `0x${"fb".repeat(20)}` as Address
const TUPLE = {
  registry: "0x0000000000000000000000000000000000000001",
  accountFactory: "0x0000000000000000000000000000000000000002",
  ensDomain: "zk.money",
  token: "0x0000000000000000000000000000000000000004",
  rollupVersion: "3",
  registrationController: "0x0000000000000000000000000000000000000005",
  accountMetadataRegistry: `0x${"1c".repeat(20)}`,
  forwardingTable: FORWARDING_TABLE,
  deployedAtBlock: "900",
} as unknown as OxideEnvTuple
const OPERATOR = "0x00000000000000000000000000000000000000e6"

const CONFIG = {
  oxideProfile: { manifestUrl: "https://oxide.example/manifest.json", portal: "0xabc" },
  network: Network.TESTNET,
  l1ChainId: 11155111,
  l1Chain: foundry,
  l1RpcUrl: "http://l1.test",
  claimFpcAddress: `0x${"0f".repeat(32)}`,
} as unknown as PageChainConfig

/** The registry's L1: one operator's record for the manifest's forwarding table. */
const getBlockNumber = vi.fn<() => Promise<bigint>>()
const client = {
  getBlockNumber,
  getContractEvents: async () => [
    {
      args: {
        resolverOperator: OPERATOR,
        entry: {
          publicKey: { x: 1n, y: 2n },
          l2Address: `0x${"22".repeat(32)}`,
          url: "https://gw.example",
          oxidePortal: FORWARDING_TABLE,
        },
      },
      blockNumber: 950n,
      logIndex: 0,
      removed: false,
    },
  ],
} as unknown as PublicClient

describe("oxideEnv's resolver operator", () => {
  const { oxideEnv } = openPageChain(
    CONFIG,
    {
      query: queries({
        pace: createPace(),
        visible: memoryStore(true).readonly,
        now: () => Date.now(),
      }),
      database: openDatabase(memoryBackend()),
      client: () => client,
    },
    undefined,
    { tuple: TUPLE },
  )
  // Each test starts past the previous one's reuse window, so none inherits a selection.
  let clock = Date.now()
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    clock += 10 * RESOLVER_OPERATOR_REUSE_MS
    vi.setSystemTime(clock)
    getBlockNumber.mockReset().mockResolvedValue(1_000n)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("scans once for a claim that follows the tag step's read", async () => {
    const early = await oxideEnv.read()
    const claim = await oxideEnv.read()
    expect(early.env.resolverOperator).toBe(OPERATOR)
    expect(claim.env.resolverOperator).toBe(OPERATOR)
    expect(getBlockNumber).toHaveBeenCalledTimes(1)
  })

  it("scans again once the selection is older than the reuse window", async () => {
    await oxideEnv.read()
    vi.setSystemTime(Date.now() + RESOLVER_OPERATOR_REUSE_MS + 1)
    await oxideEnv.read()
    expect(getBlockNumber).toHaveBeenCalledTimes(2)
  })

  it("keeps no failed scan", async () => {
    const down = new Error("rpc down")
    getBlockNumber.mockRejectedValueOnce(down)
    await expect(oxideEnv.read()).rejects.toBe(down)
    await expect(oxideEnv.read()).resolves.toMatchObject({
      env: { resolverOperator: OPERATOR },
    })
    expect(getBlockNumber).toHaveBeenCalledTimes(2)
  })
})
