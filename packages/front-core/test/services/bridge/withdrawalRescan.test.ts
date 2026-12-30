import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { openDatabase } from "../../../src/engine/store/database"
import { describe, expect, it, vi } from "vitest"
import { getAddress, type Hash, type Hex } from "viem"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import {
  acrossBridgeEscrowArgs,
  bridgeRefundEscrowAddress,
  predictAcrossBridgeEscrowAddressLocally,
  predictSwapEscrow,
  swapRouteForOutput,
  type ScannedWithdrawEvent,
} from "@obsidion/sdk"
import { createWithdrawals, type Withdrawals } from "../../../src/engine/withdrawals/withdrawals"
import { isMoveBurn, rebuildWithdrawals } from "../../../src/core/services/bridge/withdrawalRescan"
import { escrowLeg } from "../../../src/core/services/bridge/escrowLeg"
import {
  canBuildRelease,
  executorRecoveryNonce,
} from "../../../src/core/services/bridge/withdrawalPhases"
import { withdrawalRecipients } from "../../../src/core/services/bridge/withdrawalRecipients"
import { syncCatchUp } from "../../../src/engine/store/catchUp"

const RECIPIENT = getAddress(`0x${"b0".repeat(20)}`)
const ESCROW = getAddress(`0x${"e5".repeat(20)}`)
const TIP = 10n ** 17n
const DIRECT_TX = `0x${"11".repeat(32)}` as Hash
const ESCROW_TX = `0x${"22".repeat(32)}` as Hash
const KNOWN_TX = `0x${"33".repeat(32)}` as Hash
const FACTORY = getAddress(`0x${"fa".repeat(20)}`)
const NONCE = `0x${"77".repeat(32)}` as Hex
const DEPLOYMENT = {
  portal: `0x${"70".repeat(20)}` as Hex,
  l2Token: "0xl2",
}
const EXECUTOR = getAddress(`0x${"ec".repeat(20)}`)
const SWAPPED_EXECUTOR = getAddress(`0x${"ed".repeat(20)}`)

const EVENTS: ScannedWithdrawEvent[] = [
  {
    txHash: ESCROW_TX,
    blockNumber: 20,
    executor: EXECUTOR,
    withdrawalFee: 0n,
    l1Recipient: ESCROW,
    amount: 100n * 10n ** 18n,
    relayerTip: TIP,
  },
  {
    txHash: DIRECT_TX,
    blockNumber: 10,
    executor: EXECUTOR,
    withdrawalFee: 0n,
    l1Recipient: RECIPIENT,
    amount: 25n * 10n ** 17n,
    relayerTip: TIP,
  },
  {
    txHash: KNOWN_TX,
    blockNumber: 30,
    executor: EXECUTOR,
    withdrawalFee: 0n,
    l1Recipient: RECIPIENT,
    amount: 10n ** 18n,
    relayerTip: TIP,
  },
]

function makeSource(
  events = EVENTS,
  times: Record<number, number | undefined> = { 10: 1_000, 20: 2_000 },
) {
  return {
    headBlock: vi.fn(async () => 40),
    listWithdrawals: vi.fn(async () => events),
    blockTimestampMs: vi.fn(async (block: number) => times[block]),
  }
}

async function newStore(): Promise<Withdrawals> {
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  await store.ready
  return store
}

describe("rebuildWithdrawals", () => {
  it("joins an in-progress chain catch-up until its rows are written", async () => {
    const store = await newStore()
    let open!: () => void
    const gate = new Promise<number>((resolve) => (open = () => resolve(1_000)))
    const source = makeSource()
    source.blockTimestampMs.mockImplementation(() => gate)
    const endScan = syncCatchUp.begin()
    const rebuild = rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
    })
    await vi.waitFor(() => expect(source.blockTimestampMs).toHaveBeenCalled())
    endScan()
    expect(syncCatchUp.status.get()).toBe(true) // the rescan still holds it
    open()
    await rebuild
    expect(syncCatchUp.status.get()).toBe(false)

    // Without a catch-up in progress the rescan never starts one.
    await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source: makeSource(),
      store: await newStore(),
      tokenSymbol: "DAI",
      tokenDecimals: 18,
    })
    expect(syncCatchUp.status.get()).toBe(false)
  })

  it("creates a mined record per unknown burn, oldest first, and leaves stored ones alone", async () => {
    const store = await newStore()
    await store.create({
      networkId: "0xnet",
      localId: "known",
      l2TxHash: KNOWN_TX,
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      phase: "done",
      startTime: 5,
    })
    const source = makeSource()

    const rebuilt = await rebuildWithdrawals({
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      deployment: DEPLOYMENT,
      now: () => 9_999,
    })

    expect(source.listWithdrawals).toHaveBeenCalledWith(1, 41)
    expect(rebuilt.map((r) => r.l2TxHash)).toEqual([DIRECT_TX, ESCROW_TX])
    expect([...(await store.all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(3)
    expect((await store.get("known"))?.phase).toBe("done")

    const direct = (await store.byHash(DIRECT_TX))!
    expect(direct).toMatchObject({
      phase: "l2_mined",
      blockNumber: 10,
      recipient: RECIPIENT,
      amount: "2.5",
      rawAmount: "2500000000000000000",
      relayerTip: TIP.toString(),
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      startTime: 1_000,
      deployment: { ...DEPLOYMENT, executor: EXECUTOR },
      rebuilt: true,
      recipientProvenance: "saved-recipient",
    })
    expect(direct.swapOutput).toBeUndefined()
    // A burn through an executor that takes no fee records none.
    expect(direct.withdrawalFee).toBeUndefined()
    expect(withdrawalRecipients(direct).viaEscrow).toBe(false)
  })

  it("stamps each rebuilt record with its own burn's executor and fee, over two executors on one portal", async () => {
    const store = await newStore()
    const [escrow, direct] = EVENTS
    const source = makeSource([
      { ...direct!, executor: EXECUTOR, withdrawalFee: TIP },
      { ...escrow!, executor: SWAPPED_EXECUTOR, withdrawalFee: 3n * TIP },
    ])

    await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      deployment: DEPLOYMENT,
    })

    expect(await store.byHash(DIRECT_TX)).toMatchObject({
      deployment: { ...DEPLOYMENT, executor: EXECUTOR },
      withdrawalFee: TIP.toString(),
    })
    expect(await store.byHash(ESCROW_TX)).toMatchObject({
      deployment: { ...DEPLOYMENT, executor: SWAPPED_EXECUTOR },
      withdrawalFee: (3n * TIP).toString(),
    })
  })

  it("stamps a stored record from before executor stamps with the executor its burn paid", async () => {
    const store = await newStore()
    await store.create({
      networkId: "0xnet",
      localId: "known",
      version: 1,
      l2TxHash: KNOWN_TX,
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      phase: "awaiting_proven",
      startTime: 5,
      deployment: DEPLOYMENT,
    })
    const known = EVENTS.find((event) => event.txHash === KNOWN_TX)!
    const source = makeSource([{ ...known, executor: SWAPPED_EXECUTOR, withdrawalFee: TIP }])

    expect(
      await rebuildWithdrawals({
        now: () => Date.now(),
        networkId: "0xnet",
        source,
        store,
        tokenSymbol: "DAI",
        tokenDecimals: 18,
      }),
    ).toEqual([])

    expect(await store.get("known")).toMatchObject({
      version: 2,
      phase: "awaiting_proven",
      deployment: { ...DEPLOYMENT, executor: SWAPPED_EXECUTOR },
      withdrawalFee: TIP.toString(),
    })
  })

  it("rebuilds a swap record from the escrow args of the burn's memo", async () => {
    const store = await newStore()
    const SWAP_TX = `0x${"44".repeat(32)}` as Hash
    const committed = {
      recipient: RECIPIENT,
      recoveryCommitment: `0x${"5c".repeat(32)}` as Hex,
      relayerTip: 5n * TIP,
      nonce: NONCE,
      daiForGas: 0n,
      minEthForGas: 0n,
    }
    const args = { route: swapRouteForOutput("USDC"), ...committed }
    const escrow = predictSwapEscrow(FACTORY, { layout: "v2", args })
    const swap = { output: "USDC" as const, factory: FACTORY, ...committed }
    const source = makeSource([
      { ...EVENTS[0]!, txHash: SWAP_TX, l1Recipient: escrow, proverTip: 0n, swap },
    ])

    await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
    })

    const record = (await store.byHash(SWAP_TX))!
    expect(record).toMatchObject({
      phase: "l2_mined",
      recipient: RECIPIENT,
      swapOutput: "USDC",
      swapEscrow: escrow,
      swapEscrowFactory: FACTORY,
      swapEscrowLayout: "v2",
      swapNonce: NONCE,
      swapRecoveryCommitment: committed.recoveryCommitment,
      swapRelayerTip: (5n * TIP).toString(),
      rebuilt: true,
    })
    expect(withdrawalRecipients(record)).toEqual({
      release: escrow,
      final: RECIPIENT,
      viaEscrow: true,
    })
    expect(escrowLeg(record)).toMatchObject({
      kind: "swap",
      factory: FACTORY,
      escrow,
      args: { layout: "v2", args },
    })
  })

  it("rebuilds a bridge-out the send would have written, whose leg recovers", async () => {
    const store = await newStore()
    const BRIDGE_TX = `0x${"66".repeat(32)}` as Hash
    const bridge = {
      provider: "across" as const,
      chainId: 56,
      token: "USDT" as const,
      recipient: RECIPIENT,
      factory: FACTORY,
      fee: 300_000n,
      minReceived: 97n * 10n ** 18n,
      recoveryCommitment: `0x${"4d".repeat(32)}` as Hex,
      relayerTip: 2n * TIP,
      nonce: NONCE,
    }
    const escrow = predictAcrossBridgeEscrowAddressLocally(
      FACTORY,
      acrossBridgeEscrowArgs("USDT", 56, { ...bridge, acrossFee: bridge.fee })!,
    )
    const source = makeSource([
      { ...EVENTS[0]!, txHash: BRIDGE_TX, l1Recipient: escrow, proverTip: 0n, bridge },
    ])

    await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      chainName: (chainId) => (chainId === 56 ? "BNB Chain" : undefined),
    })

    const record = (await store.byHash(BRIDGE_TX))!
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      swapOutput: "USDT",
      swapOutputDecimals: 18,
      swapEscrow: escrow,
      swapEscrowFactory: FACTORY,
      bridgeOut: {
        provider: "across",
        chainId: 56,
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1984
        chainName: "BNB Chain",
        minReceived: bridge.minReceived.toString(),
        acrossFee: "300000",
        nonce: NONCE,
        recoveryCommitment: bridge.recoveryCommitment,
        relayerTip: (2n * TIP).toString(),
      },
    })
    expect(withdrawalRecipients(record)).toEqual({
      release: escrow,
      final: RECIPIENT,
      viaEscrow: true,
    })
    expect(escrowLeg(record)).toMatchObject({ kind: "bridge", escrow })
  })

  const WETH_ADAPTER = getAddress(`0x${"a5".repeat(20)}`)
  const REFUND_ESCROW = { factory: FACTORY, recoveryCommitment: `0x${"5a".repeat(32)}` } as const
  const executorRoutes: {
    route: string
    event: Partial<ScannedWithdrawEvent>
    expected: object
    recoveryNonce?: Hex
  }[] = [
    {
      route: "bridge-out",
      event: {
        l1Recipient: EXECUTOR,
        executorBridge: {
          token: "USDC",
          chainId: 8453,
          recipient: RECIPIENT,
          acrossFee: 300_000n,
          minReceived: 97_000_000n,
          refundTo: bridgeRefundEscrowAddress(REFUND_ESCROW),
          refundEscrow: REFUND_ESCROW,
          fee: 10n ** 17n,
          nonce: NONCE,
        },
      },
      expected: {
        swapOutput: "USDC",
        bridgeOut: {
          chainId: 8453,
          chainName: "8453",
          minReceived: "97000000",
          acrossFee: "300000",
          relayerTip: TIP.toString(),
          executor: EXECUTOR,
          refundTo: bridgeRefundEscrowAddress(REFUND_ESCROW),
          refundEscrow: REFUND_ESCROW,
        },
      },
    },
    {
      route: "swap to ETH",
      event: {
        l1Recipient: EXECUTOR,
        executorSwap: {
          recipient: RECIPIENT,
          minOut: 3n * 10n ** 16n,
          fee: 10n ** 17n,
          wethAdapter: WETH_ADAPTER,
          nonce: NONCE,
        },
      },
      expected: {
        swapOutput: "ETH",
        swapRelayerTip: TIP.toString(),
        executorSwap: {
          executor: EXECUTOR,
          nonce: NONCE,
          minOut: "30000000000000000",
          wethAdapter: WETH_ADAPTER,
        },
      },
    },
    {
      route: "swapped payout",
      event: {
        l1Recipient: RECIPIENT,
        executorSwappedPayout: {
          recipient: RECIPIENT,
          fee: 10n ** 17n,
          output: "USDT",
          minOut: 90_000_000n,
          gas: { dai: 5n * 10n ** 18n, minOut: 2n * 10n ** 15n, wethAdapter: WETH_ADAPTER },
          nonce: NONCE,
        },
      },
      expected: {
        swapRelayerTip: TIP.toString(),
        stablecoinPayout: {
          executor: EXECUTOR,
          output: "USDT",
          minOut: "90000000",
          daiForGas: "5000000000000000000",
          minGasOut: "2000000000000000",
          wethAdapter: WETH_ADAPTER,
          nonce: NONCE,
        },
      },
      recoveryNonce: NONCE,
    },
  ]
  it.each(executorRoutes)(
    "rebuilds an executor's $route released to the executor, with no escrow leg",
    async ({ event, expected, recoveryNonce }) => {
      const store = await newStore()
      const txHash = `0x${"67".repeat(32)}` as Hash
      await rebuildWithdrawals({
        now: () => Date.now(),
        networkId: "0xnet",
        source: makeSource([{ ...EVENTS[0]!, txHash, proverTip: 0n, ...event }]),
        store,
        tokenSymbol: "DAI",
        tokenDecimals: 18,
        deployment: DEPLOYMENT,
      })

      const record = (await store.byHash(txHash))!
      expect(record).toMatchObject({
        recipient: RECIPIENT,
        relayerTip: "0",
        deployment: { executor: EXECUTOR },
        ...expected,
      })
      expect(withdrawalRecipients(record)).toEqual({
        release: EXECUTOR,
        final: RECIPIENT,
        viaEscrow: false,
      })
      expect(escrowLeg(record)).toBeUndefined()
      if (recoveryNonce) expect(executorRecoveryNonce(record)).toBe(recoveryNonce)
    },
  )

  it("rebuilds a link escrow's burn as the link's cash-out, which builds its release from its request", async () => {
    const txHash = `0x${"68".repeat(32)}` as Hash
    const finalizationRequest = `0x${"f1".repeat(40)}` as Hex
    const burn = { ...EVENTS[0]!, txHash, finalizationRequest, ...executorRoutes[1]!.event }
    const rebuilt = async (paylink?: { id: string; noteAmount: bigint }) => {
      const store = await newStore()
      await rebuildWithdrawals({
        now: () => Date.now(),
        networkId: "0xnet",
        source: makeSource([burn]),
        store,
        tokenSymbol: "DAI",
        tokenDecimals: 18,
        deployment: DEPLOYMENT,
        paylink,
      })
      return store.byHash(txHash)
    }

    const link = (await rebuilt({ id: "link-1", noteAmount: burn.amount }))!
    expect(link).toMatchObject({ source: "paylink", paylinkId: "link-1", finalizationRequest })
    expect(canBuildRelease(link)).toBe(true)
    expect(executorRecoveryNonce(link)).toBe(NONCE)
    // A signup the link paid burns part of its note, and is no cash-out.
    expect(await rebuilt({ id: "link-1", noteAmount: burn.amount + 1n })).toBeUndefined()
    // An account's own burn names no link and keeps no request.
    const own = (await rebuilt())!
    expect(own.source).toBeUndefined()
    expect(own.finalizationRequest).toBeUndefined()
  })

  it("rebuilds a Sky move's args, and the move from them", async () => {
    const store = await newStore()
    const SKY_TX = `0x${"55".repeat(32)}` as Hash
    const sky = {
      route: SkyRoute.Unstake,
      factory: FACTORY,
      recipientCommitment: `0x${"2c".repeat(32)}` as Hex,
      recoveryCommitment: `0x${"4d".repeat(32)}` as Hex,
      relayerTip: TIP,
      nonce: NONCE,
    }
    const source = makeSource([
      { ...EVENTS[0]!, txHash: SKY_TX, amount: 6n * 10n ** 18n, proverTip: 0n, sky },
    ])
    const report = vi.fn()

    await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "sUSDS",
      tokenDecimals: 18,
      report,
    })

    const record = (await store.byHash(SKY_TX))!
    expect(record.skyMove).toEqual({
      direction: "out",
      factory: FACTORY,
      recipientCommitment: sky.recipientCommitment,
      recoveryCommitment: sky.recoveryCommitment,
      relayerTip: TIP.toString(),
      nonce: NONCE,
    })
    expect(record).toMatchObject({ recipient: ESCROW, rawAmount: (6n * 10n ** 18n).toString() })
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ savingsMoves: 1 }))
  })

  it("rebuilds an escrow burn without escrow args as a direct record naming the escrow", async () => {
    const store = await newStore()
    await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source: makeSource(),
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
    })

    const record = (await store.byHash(ESCROW_TX))!
    expect(record).toMatchObject({ phase: "l2_mined", recipient: ESCROW, startTime: 2_000 })
    expect(record.deployment).toBeUndefined()
    expect(record.swapOutput).toBeUndefined()
    expect(record.skyMove).toBeUndefined()
    expect(withdrawalRecipients(record)).toEqual({
      release: ESCROW,
      final: ESCROW,
      viaEscrow: false,
    })
  })

  it("rebuilds an unwrap as a withdrawal to the address its route pays, with its fee", async () => {
    const store = await newStore()
    const [unwrap] = EVENTS
    await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source: makeSource([
        {
          ...unwrap!,
          l1Recipient: EXECUTOR,
          withdrawalFee: 7n,
          executorUnwrap: { recipient: RECIPIENT, fee: 7n, nonce: NONCE },
        },
      ]),
      store,
      tokenSymbol: "WETH",
      tokenDecimals: 18,
    })

    const record = (await store.byHash(ESCROW_TX))!
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: TIP.toString(),
      withdrawalFee: "7",
      executorUnwrap: { executor: EXECUTOR, nonce: NONCE },
    })
    expect(withdrawalRecipients(record)).toEqual({
      release: EXECUTOR,
      final: RECIPIENT,
      viaEscrow: false,
    })
  })

  it("rebuilds only the burns it keeps", async () => {
    const store = await newStore()
    const created = await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source: makeSource(),
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      keep: (event) => event.txHash !== ESCROW_TX,
    })
    expect(created.map((r) => r.l2TxHash)).toEqual([DIRECT_TX, KNOWN_TX])
    expect(await store.byHash(ESCROW_TX)).toBeUndefined()
  })

  it("stamps the fallback time on a burn whose block cannot be read, and creates nothing twice", async () => {
    const store = await newStore()
    const source = makeSource(EVENTS, {})
    const report = vi.fn()
    const first = await rebuildWithdrawals({
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      now: () => 4_242,
      report,
    })
    expect(first.every((r) => r.startTime === 4_242 && r.startTimeEstimated)).toBe(true)
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ tokenSymbol: "DAI", unknown: first.length, created: first }),
    )

    const again = await rebuildWithdrawals({
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      now: () => 4_242,
    })
    expect(again).toEqual([])
    expect([...(await store.all())].sort((a, b) => b.startTime - a.startTime)).toHaveLength(3)
  })
})

describe("isMoveBurn", () => {
  it("names a Sky burn by its memo", () => {
    expect(isMoveBurn({})).toBe(false)
    expect(isMoveBurn({ sky: {} as never })).toBe(true)
  })
})
