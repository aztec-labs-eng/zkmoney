import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { openDatabase } from "../../../src/engine/store/database"
import { describe, expect, it, vi } from "vitest"
import { getAddress, type Hash, type Hex } from "viem"
import { bridgeRefundEscrowAddress, type ScannedWithdrawEvent } from "@obsidion/sdk"
import { createWithdrawals, type Withdrawals } from "../../../src/engine/withdrawals/withdrawals"
import { rebuildWithdrawals } from "../../../src/core/services/bridge/withdrawalRescan"
import { offersReleaseTip } from "../../../src/core/services/bridge/withdrawalAmounts"
import {
  canBuildRelease,
  executorRecoveryNonce,
} from "../../../src/core/services/bridge/withdrawalPhases"
import { releaseRecipient } from "../../../src/engine/withdrawals/releaseRecipient"
import { syncCatchUp } from "../../../src/engine/store/catchUp"

const RECIPIENT = getAddress(`0x${"b0".repeat(20)}`)
const OTHER_RECIPIENT = getAddress(`0x${"b5".repeat(20)}`)
const TIP = 10n ** 17n
const DIRECT_TX = `0x${"11".repeat(32)}` as Hash
const OTHER_TX = `0x${"22".repeat(32)}` as Hash
const KNOWN_TX = `0x${"33".repeat(32)}` as Hash
const REFUND_ESCROW = {
  factory: getAddress(`0x${"fa".repeat(20)}`),
  recoveryCommitment: `0x${"5a".repeat(32)}`,
} as const
const REFUND_TO = bridgeRefundEscrowAddress(REFUND_ESCROW)
const NONCE = `0x${"77".repeat(32)}` as Hex
const DEPLOYMENT = {
  portal: `0x${"70".repeat(20)}` as Hex,
  l2Token: "0xl2",
}
/** The account whose events the source reads. */
const OWNER = `0x${"0e".repeat(32)}`
const EXECUTOR = getAddress(`0x${"ec".repeat(20)}`)
const OTHER_EXECUTOR = getAddress(`0x${"ed".repeat(20)}`)

const EVENTS: ScannedWithdrawEvent[] = [
  {
    txHash: OTHER_TX,
    blockNumber: 20,
    executor: EXECUTOR,
    withdrawalFee: 0n,
    l1Recipient: OTHER_RECIPIENT,
    toEscrow: true,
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
      owner: OWNER,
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
      owner: OWNER,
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
      owner: OWNER,
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      deployment: DEPLOYMENT,
      now: () => 9_999,
    })

    expect(source.listWithdrawals).toHaveBeenCalledWith(1, 41)
    expect(rebuilt.map((r) => r.l2TxHash)).toEqual([DIRECT_TX, OTHER_TX])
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
      owner: OWNER,
      recipientProvenance: "saved-recipient",
    })
    expect(direct.swapOutput).toBeUndefined()
    // The payload names the fee, so a burn through an executor that takes none records zero.
    expect(direct.withdrawalFee).toBe("0")
    expect(releaseRecipient(direct)).toBe(RECIPIENT)
    const flags = await Promise.all([DIRECT_TX, OTHER_TX].map((tx) => store.byHash(tx)))
    expect(flags.map((record) => record!.toEscrow)).toEqual([undefined, true])
  })

  it("stamps each rebuilt record with its own burn's executor and fee, over two executors on one portal", async () => {
    const store = await newStore()
    const [other, direct] = EVENTS
    const source = makeSource([
      { ...direct!, executor: EXECUTOR, withdrawalFee: TIP },
      { ...other!, executor: OTHER_EXECUTOR, withdrawalFee: 3n * TIP },
    ])

    await rebuildWithdrawals({
      owner: OWNER,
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
    expect(await store.byHash(OTHER_TX)).toMatchObject({
      deployment: { ...DEPLOYMENT, executor: OTHER_EXECUTOR },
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
    const source = makeSource([{ ...known, executor: OTHER_EXECUTOR, withdrawalFee: TIP }])

    expect(
      await rebuildWithdrawals({
        owner: OWNER,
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
      deployment: { ...DEPLOYMENT, executor: OTHER_EXECUTOR },
      withdrawalFee: TIP.toString(),
    })
  })

  const WETH_ADAPTER = getAddress(`0x${"a5".repeat(20)}`)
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
          refundTo: REFUND_TO,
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
          refundTo: REFUND_TO,
          refundEscrow: REFUND_ESCROW,
        },
      },
    },
    {
      route: "bridge-out to a chain the profile names",
      event: {
        l1Recipient: EXECUTOR,
        executorBridge: {
          token: "USDT",
          chainId: 56,
          recipient: RECIPIENT,
          acrossFee: 300_000n,
          minReceived: 97n * 10n ** 18n,
          refundTo: REFUND_TO,
          fee: 10n ** 17n,
          nonce: NONCE,
        },
      },
      expected: {
        swapOutput: "USDT",
        // USDT has 18 decimals on BNB Chain.
        swapOutputDecimals: 18,
        bridgeOut: { chainId: 56, chainName: "Chain 56", minReceived: "97000000000000000000" },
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
    "rebuilds an executor's $route released to the executor",
    async ({ event, expected, recoveryNonce }) => {
      const store = await newStore()
      const txHash = `0x${"67".repeat(32)}` as Hash
      await rebuildWithdrawals({
        owner: OWNER,
        now: () => Date.now(),
        networkId: "0xnet",
        source: makeSource([{ ...EVENTS[0]!, txHash, proverTip: 0n, ...event }]),
        store,
        tokenSymbol: "DAI",
        tokenDecimals: 18,
        deployment: DEPLOYMENT,
        chainName: (chainId) => (chainId === 56 ? "Chain 56" : undefined),
      })

      const record = (await store.byHash(txHash))!
      expect(record).toMatchObject({
        recipient: RECIPIENT,
        deployment: { executor: EXECUTOR },
        ...expected,
      })
      // The route's release paid the tip, so the burn itself names none.
      expect(record.relayerTip).toBeUndefined()
      expect(releaseRecipient(record)).toBe(EXECUTOR)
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

  it("rebuilds a burn whose payload offers no tip with its fee and no tip, on any route", async () => {
    const store = await newStore()
    const swap = executorRoutes.find(({ route }) => route === "swap to ETH")!
    const fee = 2n * 10n ** 17n
    await rebuildWithdrawals({
      owner: OWNER,
      now: () => Date.now(),
      networkId: "0xnet",
      source: makeSource([
        { ...EVENTS[1]!, relayerTip: 0n, withdrawalFee: fee, proverTip: 0n },
        { ...EVENTS[0]!, relayerTip: 0n, withdrawalFee: fee, proverTip: 0n, ...swap.event },
      ]),
      store,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      deployment: DEPLOYMENT,
    })
    for (const txHash of [DIRECT_TX, OTHER_TX]) {
      const record = (await store.byHash(txHash))!
      expect(record.withdrawalFee).toBe(fee.toString())
      expect(record.relayerTip).toBeUndefined()
      expect(record.swapRelayerTip).toBeUndefined()
      expect(offersReleaseTip(record)).toBe(false)
    }
  })

  it.each([
    {
      name: "with a gas share",
      daiForGas: 5n,
      payout: { output: "USDC", minOut: "90", daiForGas: "5" },
    },
    { name: "with none", daiForGas: 0n, payout: { output: "USDC", minOut: "90" } },
  ])(
    "rebuilds a payout a retired executor swapped, $name, with no recovery",
    async ({ daiForGas, payout }) => {
      const store = await newStore()
      const retiredPayout = { output: "USDC" as const, minOut: 90n, daiForGas }
      await rebuildWithdrawals({
        owner: OWNER,
        now: () => Date.now(),
        networkId: "0xnet",
        source: makeSource([{ ...EVENTS[1]!, retiredPayout }]),
        store,
        tokenSymbol: "DAI",
        tokenDecimals: 18,
      })

      const record = (await store.byHash(DIRECT_TX))!
      expect(record.stablecoinPayout).toEqual(payout)
      expect(record).toMatchObject({ recipient: RECIPIENT, relayerTip: TIP.toString() })
      expect(executorRecoveryNonce(record)).toBeUndefined()
    },
  )

  it("rebuilds an unwrap as a withdrawal to the address its route pays, with its fee", async () => {
    const store = await newStore()
    const [unwrap] = EVENTS
    await rebuildWithdrawals({
      owner: OWNER,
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

    const record = (await store.byHash(OTHER_TX))!
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: TIP.toString(),
      withdrawalFee: "7",
      executorUnwrap: { executor: EXECUTOR, nonce: NONCE },
    })
    expect(releaseRecipient(record)).toBe(EXECUTOR)
  })

  it("stamps the fallback time on a burn whose block cannot be read, and creates nothing twice", async () => {
    const store = await newStore()
    const source = makeSource(EVENTS, {})
    const report = vi.fn()
    const first = await rebuildWithdrawals({
      owner: OWNER,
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
      owner: OWNER,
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
