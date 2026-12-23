import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { openDatabase } from "../../../src/engine/store/database"
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { getAddress, type Hash, type Hex } from "viem"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import {
  acrossBridgeEscrowArgs,
  predictAcrossBridgeEscrowAddressLocally,
  predictSwapEscrow,
  swapRouteForOutput,
  type ScannedWithdrawEvent,
} from "@obsidion/sdk"
import type { Holding } from "@obsidion/core/oxide"
import { createWithdrawals, type Withdrawals } from "../../../src/engine/withdrawals/withdrawals"
import { isMoveBurn, rebuildWithdrawals } from "../../../src/core/services/bridge/withdrawalRescan"
import { escrowLeg } from "../../../src/core/services/bridge/escrowLeg"
import { withdrawalRecipients } from "../../../src/core/services/bridge/withdrawalRecipients"
import {
  swapWithdrawalAmounts,
  withdrawalAmounts,
} from "../../../src/core/services/bridge/withdrawalAmounts"
import { syncCatchUp } from "../../../src/engine/store/catchUp"

const RECIPIENT = getAddress(`0x${"b0".repeat(20)}`)
const ESCROW = getAddress(`0x${"e5".repeat(20)}`)
const TIP = 10n ** 17n
const DIRECT_TX = `0x${"11".repeat(32)}` as Hash
const ESCROW_TX = `0x${"22".repeat(32)}` as Hash
const KNOWN_TX = `0x${"33".repeat(32)}` as Hash
const FACTORY = getAddress(`0x${"fa".repeat(20)}`)
const RECOVERY = { account: getAddress(`0x${"5a".repeat(20)}`), salt: new Fr(9n) }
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

  it("rebuilds an executor's bridge-out released to the executor, with no escrow leg", async () => {
    const store = await newStore()
    const BRIDGE_TX = `0x${"67".repeat(32)}` as Hash
    const refundTo = RECOVERY.account
    const executorBridge = {
      token: "USDC" as const,
      chainId: 8453,
      recipient: RECIPIENT,
      acrossFee: 300_000n,
      minReceived: 97_000_000n,
      refundTo,
      fee: 10n ** 17n,
      nonce: NONCE,
    }
    const source = makeSource([
      { ...EVENTS[0]!, txHash: BRIDGE_TX, l1Recipient: EXECUTOR, proverTip: 0n, executorBridge },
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

    const record = (await store.byHash(BRIDGE_TX))!
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: "0",
      swapOutput: "USDC",
      deployment: { executor: EXECUTOR },
      bridgeOut: {
        chainId: 8453,
        chainName: "8453",
        minReceived: "97000000",
        acrossFee: "300000",
        relayerTip: TIP.toString(),
        executor: EXECUTOR,
        refundTo,
      },
    })
    expect(withdrawalRecipients(record)).toEqual({
      release: EXECUTOR,
      final: RECIPIENT,
      viaEscrow: false,
    })
    expect(escrowLeg(record)).toBeUndefined()
  })

  it("rebuilds an executor's ether to another chain as an unwrap that bridges out, its tip and Across's cut in WETH", async () => {
    const store = await newStore()
    const ETH_TX = `0x${"69".repeat(32)}` as Hash
    const refundTo = getAddress(`0x${"5a".repeat(20)}`)
    const AMOUNT = 10n ** 18n
    const executorAcrossOut = {
      source: "WETH" as const,
      token: "ETH" as const,
      chainId: 8453,
      recipient: RECIPIENT,
      acrossFee: 520_000_000_000_000n,
      refundTo,
      fee: 7n * 10n ** 13n,
      nonce: NONCE,
    }
    const source = makeSource([
      {
        ...EVENTS[0]!,
        txHash: ETH_TX,
        l1Recipient: EXECUTOR,
        amount: AMOUNT,
        proverTip: 0n,
        withdrawalFee: executorAcrossOut.fee,
        executorAcrossOut,
      },
    ])

    await rebuildWithdrawals({
      now: () => Date.now(),
      networkId: "0xnet",
      source,
      store,
      tokenSymbol: "WETH",
      tokenDecimals: 18,
      deployment: DEPLOYMENT,
      chainName: (chainId) => (chainId === 8453 ? "Base" : undefined),
    })

    const record = (await store.byHash(ETH_TX))!
    const received = AMOUNT - TIP - executorAcrossOut.fee - executorAcrossOut.acrossFee
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: TIP.toString(),
      executorUnwrap: { executor: EXECUTOR, nonce: NONCE },
      bridgeOut: {
        chainId: 8453,
        chainName: "Base",
        minReceived: received.toString(),
        acrossFee: executorAcrossOut.acrossFee.toString(),
        executor: EXECUTOR,
        refundTo,
      },
    })
    expect(record.swapOutput).toBeUndefined()
    expect(withdrawalAmounts(record).netAtomic).toBe(received)
    expect(withdrawalRecipients(record).release).toBe(EXECUTOR)
  })

  it.each([
    {
      name: "WETH swapped to USDC",
      tokenSymbol: "WETH",
      route: { source: "WETH" as const, token: "USDC" as const, acrossFee: 300_000n },
      conversionMinOut: 1_900_000_000n,
      minReceived: 1_899_700_000n,
      outDecimals: 6,
    },
    {
      name: "DAI swapped to ETH",
      tokenSymbol: "DAI",
      route: { source: "DAI" as const, token: "ETH" as const, acrossFee: 10n ** 13n },
      conversionMinOut: 5n * 10n ** 17n,
      minReceived: 5n * 10n ** 17n - 10n ** 13n,
      outDecimals: 18,
    },
  ])(
    "rebuilds $name to another chain as a bridge-out of its output, Across's cut in the burned token",
    async ({ tokenSymbol, route, conversionMinOut, minReceived, outDecimals }) => {
      const store = await newStore()
      const TX = `0x${"6a".repeat(32)}` as Hash
      const refundTo = getAddress(`0x${"5b".repeat(20)}`)
      const AMOUNT = 10n ** 18n
      const FEE = 7n * 10n ** 13n
      const source = makeSource([
        {
          ...EVENTS[0]!,
          txHash: TX,
          l1Recipient: EXECUTOR,
          amount: AMOUNT,
          proverTip: 0n,
          withdrawalFee: FEE,
          executorAcrossOut: {
            ...route,
            chainId: 8453,
            recipient: RECIPIENT,
            conversionMinOut,
            minReceived,
            refundTo,
            fee: FEE,
            nonce: NONCE,
          },
        },
      ])

      await rebuildWithdrawals({
        now: () => Date.now(),
        networkId: "0xnet",
        source,
        store,
        tokenSymbol,
        tokenDecimals: 18,
        deployment: DEPLOYMENT,
      })

      const record = (await store.byHash(TX))!
      const acrossFeeSource = (route.acrossFee * (AMOUNT - TIP - FEE)) / conversionMinOut
      expect(record).toMatchObject({
        relayerTip: "0",
        swapOutput: route.token,
        swapOutputDecimals: outDecimals,
        bridgeOut: {
          minReceived: minReceived.toString(),
          acrossFee: route.acrossFee.toString(),
          acrossFeeSource: acrossFeeSource.toString(),
          relayerTip: TIP.toString(),
          refundTo,
        },
      })
      expect(record.executorUnwrap).toBeUndefined()
      expect(swapWithdrawalAmounts(record)?.swapInputAtomic).toBe(
        AMOUNT - FEE - TIP - acrossFeeSource,
      )
    },
  )

  it("rebuilds an executor's swap to ETH released to the executor, with no escrow leg", async () => {
    const store = await newStore()
    const SWAP_TX = `0x${"68".repeat(32)}` as Hash
    const wethAdapter = getAddress(`0x${"a5".repeat(20)}`)
    const executorSwap = {
      recipient: RECIPIENT,
      minOut: 3n * 10n ** 16n,
      fee: 10n ** 17n,
      wethAdapter,
      nonce: NONCE,
    }
    const source = makeSource([
      { ...EVENTS[0]!, txHash: SWAP_TX, l1Recipient: EXECUTOR, proverTip: 0n, executorSwap },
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

    const record = (await store.byHash(SWAP_TX))!
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      relayerTip: "0",
      swapOutput: "ETH",
      swapRelayerTip: TIP.toString(),
      deployment: { executor: EXECUTOR },
      executorSwap: { executor: EXECUTOR, nonce: NONCE, minOut: "30000000000000000", wethAdapter },
    })
    expect(withdrawalRecipients(record)).toEqual({
      release: EXECUTOR,
      final: RECIPIENT,
      viaEscrow: false,
    })
    expect(escrowLeg(record)).toBeUndefined()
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
  const EXECUTOR = getAddress(`0x${"e7".repeat(20)}`)
  const holdings = [
    { rail: "skyEscrow" },
    { rail: "executor", executor: { address: EXECUTOR } },
  ] as Holding[]

  it("names a Sky burn by its memo and a vault burn by the move executor it pays", () => {
    const plain = { executor: getAddress(`0x${"aa".repeat(20)}`) }
    expect(isMoveBurn(plain, holdings)).toBe(false)
    expect(isMoveBurn({ ...plain, sky: {} as never }, holdings)).toBe(true)
    expect(isMoveBurn({ executor: EXECUTOR.toLowerCase() as Hex }, holdings)).toBe(true)
    // A bridge-out or a swap on the move executor is no move.
    expect(isMoveBurn({ executor: EXECUTOR, executorBridge: {} as never }, holdings)).toBe(false)
    expect(isMoveBurn({ executor: EXECUTOR, executorSwap: {} as never }, holdings)).toBe(false)
    expect(isMoveBurn({ executor: EXECUTOR, executorAcrossOut: {} as never }, holdings)).toBe(false)
    // The executor of a deployment with no vault is no move's.
    expect(isMoveBurn({ executor: EXECUTOR }, holdings.slice(0, 1))).toBe(false)
    // A burn the scan read as an unwrap pays the same executor, and is a withdrawal.
    expect(isMoveBurn({ executor: EXECUTOR, executorUnwrap: {} as never }, holdings)).toBe(false)
  })
})
