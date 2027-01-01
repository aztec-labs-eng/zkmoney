// @vitest-environment node
/**
 * Selecting the signup's resolver operator scans the deployment's whole operator log history, so
 * `oxideEnv` reuses one selection for a few minutes: the tag step starts it and the claim after
 * the passkey finds it. A failed scan is never kept. On every network the env names the profile's
 * recipient of the name message, which each derived deposit address commits to. Every relay quote
 * shares one read of a day's fee history.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Chain, Hex, PublicClient } from "viem"
import { foundry, mainnet, sepolia } from "viem/chains"
import { createPace } from "@obsidion/core/cadence"
import { l1ChainIdForNetwork, Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { readRelayQuote } from "@obsidion/sdk"
import {
  CLAIM_BASE_FEE_REUSE_MS,
  memoryBackend,
  memoryStore,
  openDatabase,
  openPageChain,
  queries,
  relayQuoteReads,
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
  namePortalRecipient: `0x${"0f".repeat(32)}`,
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
      liveProfilePortal: async () => CONFIG.oxideProfile.portal,
    },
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

describe("a relay quote's reads", () => {
  /** An L1 of one block, whose fees and whose fee history the test sets. */
  const l1 = { baseFee: 20n, day: [7n], histories: 0, down: undefined as Error | undefined }
  const feeClient = {
    getBlock: async () => ({ baseFeePerGas: l1.baseFee }),
    estimateMaxPriorityFeePerGas: async () => l1.baseFee / 10n,
    readContract: async () => l1.baseFee * 100n,
    getBlockNumber: async () => BigInt(l1.day.length - 1),
    // The newest entry is the next block's, which a claim's base fee leaves out.
    getFeeHistory: async () => {
      l1.histories++
      if (l1.down) throw l1.down
      return { baseFeePerGas: [...l1.day, l1.baseFee] }
    },
  } as unknown as PublicClient
  const node = {
    getL1ContractAddresses: async () => ({ rollupAddress: EthAddress.fromString(OPERATOR) }),
    getBlockData: async () => ({ header: { globalVariables: { timestamp: 1n } } }),
  } as never

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    Object.assign(l1, { baseFee: 20n, day: [7n], histories: 0, down: undefined })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const quotes = () => {
    const chain = openPageChain(
      CONFIG,
      {
        query: queries({
          pace: createPace(),
          visible: memoryStore(true).readonly,
          now: () => Date.now(),
        }),
        database: openDatabase(memoryBackend()),
        client: () => feeClient,
        liveProfilePortal: async () => CONFIG.oxideProfile.portal,
      },
      { tuple: TUPLE },
    )
    return async () => (await readRelayQuote(node, relayQuoteReads(chain))).inputs
  }

  it("read a day's fee history once in five minutes, and L1's own fees for every quote", async () => {
    const quote = quotes()
    const [first] = await Promise.all([quote(), quote()])
    expect(first).toEqual({
      baseFee: 20n,
      priorityFee: 2n,
      claimBaseFee: 7n,
      ethPerFeeAsset: 2_000n,
    })

    Object.assign(l1, { baseFee: 50n, day: [9n] })
    vi.setSystemTime(Date.now() + CLAIM_BASE_FEE_REUSE_MS - 1)
    expect(await quote()).toEqual({
      baseFee: 50n,
      priorityFee: 5n,
      claimBaseFee: 7n,
      ethPerFeeAsset: 5_000n,
    })
    expect(l1.histories).toBe(1)

    vi.setSystemTime(Date.now() + 1)
    expect(await quote()).toMatchObject({ claimBaseFee: 9n })
  })

  it("keep no failed read of the fee history", async () => {
    const quote = quotes()
    const down = (l1.down = new Error("rpc down"))
    await expect(quote()).rejects.toBe(down)
    l1.down = undefined
    expect(await quote()).toMatchObject({ claimBaseFee: 7n })
  })
})

/** Each network's profile as a front's config carries it: its L1 chain and its name message recipient. */
const PROFILES: Record<Network, { l1Chain: Chain; l1ChainId: number; namePortalRecipient: Hex }> = {
  [Network.SANDBOX]: {
    l1Chain: foundry,
    l1ChainId: 31337,
    namePortalRecipient: `0x${"5a".repeat(32)}`,
  },
  [Network.TESTNET]: {
    l1Chain: sepolia,
    l1ChainId: 11155111,
    namePortalRecipient: `0x${"7e".repeat(32)}`,
  },
  [Network.MAINNET]: {
    l1Chain: mainnet,
    l1ChainId: 1,
    namePortalRecipient: `0x${"3a".repeat(32)}`,
  },
}

const profileConfig = (network: Network, namePortalRecipient?: string): PageChainConfig => ({
  network,
  oxideProfile: { manifestUrl: "https://oxide.example/manifest.json", portal: "0xabc" },
  nodeUrl: "http://node.test",
  l1ChainId: l1ChainIdForNetwork(network),
  l1Chain: PROFILES[network].l1Chain,
  l1RpcUrl: "http://l1.test",
  namePortalRecipient,
})

/** A fresh page's oxide env over `config`, the pinned tuple and the registry's L1. */
const oxideEnvOver = (config: PageChainConfig) =>
  openPageChain(
    config,
    {
      query: queries({
        pace: createPace(),
        visible: memoryStore(true).readonly,
        now: () => Date.now(),
      }),
      database: openDatabase(memoryBackend()),
      client: () => client,
      liveProfilePortal: async () => config.oxideProfile.portal,
    },
    { tuple: TUPLE },
  ).oxideEnv

describe.each(Object.values(Network))("the oxide env on %s", (network) => {
  beforeEach(() => {
    getBlockNumber.mockReset().mockResolvedValue(1_000n)
  })

  it("names the profile's recipient of the name message", async () => {
    const { namePortalRecipient, l1ChainId } = PROFILES[network]

    const read = await oxideEnvOver(profileConfig(network, namePortalRecipient)).read()

    expect(read.env).toEqual({
      registry: "0x0000000000000000000000000000000000000001",
      factory: "0x0000000000000000000000000000000000000002",
      entryPoint: undefined,
      ensDomain: "zk.money",
      resolverOperator: OPERATOR,
      rollupVersion: 3n,
      l1ChainId,
      feeToken: "0x0000000000000000000000000000000000000004",
      namePortalRecipient,
    })
    expect(read.publicClient).toBe(client)
    expect(read.resolver.owner).toBe(OPERATOR)
  })

  it("refuses a profile that names no recipient of the name message", async () => {
    await expect(oxideEnvOver(profileConfig(network)).read()).rejects.toThrow()
  })
})
