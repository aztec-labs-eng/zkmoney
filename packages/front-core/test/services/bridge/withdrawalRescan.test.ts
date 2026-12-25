import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { openDatabase } from "../../../src/engine/store/database"
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { getAddress, type Hash, type Hex } from "viem"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import {
  acrossBridgeEscrowArgs,
  planSwapOnWithdraw,
  predictAcrossBridgeEscrowAddressLocally,
  type ScannedWithdrawal,
} from "@obsidion/sdk"
import type { Holding } from "@obsidion/core/oxide"
import { createWithdrawals, type Withdrawals } from "../../../src/engine/withdrawals/withdrawals"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import {
  isMoveBurn,
  rebuildWithdrawals,
  type OwedBurn,
} from "../../../src/core/services/bridge/withdrawalRescan"
import { escrowLeg } from "../../../src/core/services/bridge/escrowLeg"
import { withdrawalRecipients } from "../../../src/core/services/bridge/withdrawalRecipients"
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

/** A burn of one withdrawal, which the burn's own hash stands in for the names of. */
const named = (txHash: Hash) => ({
  txHash,
  withdrawalId: txHash,
  messageHash: txHash,
  finalizationRequest: "0xfeed" as Hex,
  proverTip: 0n,
})

const EVENTS: ScannedWithdrawal[] = [
  {
    ...named(ESCROW_TX),
    blockNumber: 20,
    executor: EXECUTOR,
    withdrawalFee: 0n,
    l1Recipient: ESCROW,
    amount: 100n * 10n ** 18n,
    relayerTip: TIP,
  },
  {
    ...named(DIRECT_TX),
    blockNumber: 10,
    executor: EXECUTOR,
    withdrawalFee: 0n,
    l1Recipient: RECIPIENT,
    amount: 25n * 10n ** 17n,
    relayerTip: TIP,
  },
  {
    ...named(KNOWN_TX),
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
  const scanOf = (withdrawals: ScannedWithdrawal[]) => ({
    withdrawals,
    unread: [],
    unverified: [],
    unreadable: [],
    attested: new Map(withdrawals.map((event) => [event.txHash, [event.withdrawalId]])),
  })
  return {
    headBlock: vi.fn(async () => 40),
    scanWithdrawals: vi.fn(async () => scanOf(events)),
    scanBurns: async (txHashes: readonly string[]) =>
      scanOf(events.filter((event) => txHashes.includes(event.txHash))),
    blockTimestampMs: vi.fn(async (block: number) => times[block]),
  }
}

/** The rescan's own dependencies, beside the source and the store. */
const TOKEN = {
  networkId: "0xnet",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  attestedIds: async () => [],
  now: () => Date.now(),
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
      ...TOKEN,
      source,
      store,
    })
    await vi.waitFor(() => expect(source.blockTimestampMs).toHaveBeenCalled())
    endScan()
    expect(syncCatchUp.status.get()).toBe(true) // the rescan still holds it
    open()
    await rebuild
    expect(syncCatchUp.status.get()).toBe(false)

    // Without a catch-up in progress the rescan never starts one.
    await rebuildWithdrawals({
      ...TOKEN,
      source: makeSource(),
      store: await newStore(),
    })
    expect(syncCatchUp.status.get()).toBe(false)
  })

  it("reads a few of the burns it owes a pass, none twice before the rest, until it owes none", async () => {
    const store = await newStore()
    const burns = Array.from({ length: 20 }, (_, i) => `0x${`${i + 10}`.repeat(32)}` as Hash)
    for (const [i, l2TxHash] of burns.entries())
      await store.create(
        withdrawalRecord({
          networkId: "0xnet",
          localId: `w${i}`,
          l2TxHash,
          recipient: RECIPIENT,
          recipientProvenance: "saved-recipient",
          amount: "1",
          tokenSymbol: "DAI",
          tokenDecimals: 18,
          phase: "l2_mined",
          startTime: 5,
          deployment: { ...DEPLOYMENT, executor: EXECUTOR },
        }),
      )
    const passes: string[][] = []
    let owed: readonly OwedBurn[] | undefined
    do {
      const read: string[] = []
      const attestedIds = async (l2TxHash: string) => {
        read.push(l2TxHash)
        if (!passes.length) throw new Error("rpc down")
        return [named(l2TxHash as Hash).withdrawalId]
      }
      const deps = { ...TOKEN, attestedIds, source: makeSource([]), store, deployment: DEPLOYMENT }
      ;({ owed } = await rebuildWithdrawals({ ...deps, owed }))
      passes.push(read)
    } while (owed.length && passes.length < burns.length)

    expect(owed).toEqual([])
    const [first, ...later] = passes
    expect(first.length).toBeLessThan(burns.length)
    for (const pass of later) expect(pass.length).toBeLessThanOrEqual(first.length)
    const firstReads = passes.flat().slice(0, burns.length)
    expect(new Set(firstReads)).toEqual(new Set(burns))
  })

  it("creates a mined record per unknown burn, oldest first, and leaves stored ones alone", async () => {
    const store = await newStore()
    const seed = withdrawalRecord({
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
    await store.create(seed)
    const source = makeSource()

    const { created: rebuilt } = await rebuildWithdrawals({
      ...TOKEN,
      source,
      store,
      deployment: DEPLOYMENT,
      now: () => 9_999,
    })

    expect(source.scanWithdrawals).toHaveBeenCalledWith(1, 41)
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
    // The scan names its message, so neither the tracker nor a release has to look for it.
    const { withdrawalId, messageHash, finalizationRequest } = named(DIRECT_TX)
    expect(direct.messages).toEqual([
      {
        withdrawalId,
        messageHash,
        finalizationRequest,
        amount: direct.rawAmount,
        released: false,
      },
    ])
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
      ...TOKEN,
      source,
      store,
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
    const seed = withdrawalRecord({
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
    await store.create(seed)
    const known = EVENTS.find((event) => event.txHash === KNOWN_TX)!
    const source = makeSource([{ ...known, executor: SWAPPED_EXECUTOR, withdrawalFee: TIP }])

    expect(
      await rebuildWithdrawals({
        ...TOKEN,
        source,
        store,
      }),
    ).toMatchObject({ created: [] })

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
    const plan = planSwapOnWithdraw({
      swapEscrowFactoryV2: FACTORY,
      output: "USDC",
      l1Recipient: RECIPIENT,
      recovery: RECOVERY,
      amount: 100n * 10n ** 18n,
      withdrawalFee: 0n,
      withdrawalRelayerTip: 0n,
      proverTip: 0n,
      relayerTip: 5n * TIP,
      nonce: NONCE,
    })
    const swap = {
      output: "USDC" as const,
      recipient: RECIPIENT,
      factory: FACTORY,
      recoveryCommitment: plan.escrowArgs.recoveryCommitment,
      relayerTip: 5n * TIP,
      nonce: NONCE,
      daiForGas: 0n,
      minEthForGas: 0n,
    }
    const source = makeSource([
      { ...EVENTS[0]!, ...named(SWAP_TX), l1Recipient: plan.escrow, swap },
    ])

    await rebuildWithdrawals({
      ...TOKEN,
      source,
      store,
    })

    const record = (await store.byHash(SWAP_TX))!
    expect(record).toMatchObject({
      phase: "l2_mined",
      recipient: RECIPIENT,
      swapOutput: "USDC",
      swapEscrow: plan.escrow,
      swapEscrowFactory: FACTORY,
      swapEscrowLayout: "v2",
      swapNonce: NONCE,
      swapRecoveryCommitment: plan.escrowArgs.recoveryCommitment,
      swapRelayerTip: (5n * TIP).toString(),
      rebuilt: true,
    })
    expect(withdrawalRecipients(record)).toEqual({
      release: plan.escrow,
      final: RECIPIENT,
      viaEscrow: true,
    })
    expect(escrowLeg(record)).toMatchObject({
      kind: "swap",
      factory: FACTORY,
      escrow: plan.escrow,
      args: { layout: "v2", args: plan.escrowArgs },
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
    const source = makeSource([{ ...EVENTS[0]!, ...named(BRIDGE_TX), l1Recipient: escrow, bridge }])

    await rebuildWithdrawals({
      ...TOKEN,
      source,
      store,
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
    const source = makeSource([{ ...EVENTS[0]!, ...named(SKY_TX), amount: 6n * 10n ** 18n, sky }])
    const report = vi.fn()

    await rebuildWithdrawals({
      ...TOKEN,
      source,
      store,
      tokenSymbol: "sUSDS",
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
      ...TOKEN,
      source: makeSource(),
      store,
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

  it("rebuilds only the burns it keeps", async () => {
    const store = await newStore()
    const { created } = await rebuildWithdrawals({
      ...TOKEN,
      source: makeSource(),
      store,
      keep: (event) => event.txHash !== ESCROW_TX,
    })
    expect(created.map((r) => r.l2TxHash)).toEqual([DIRECT_TX, KNOWN_TX])
    expect(await store.byHash(ESCROW_TX)).toBeUndefined()
  })

  it("stamps the fallback time on a burn whose block cannot be read, and creates nothing twice", async () => {
    const store = await newStore()
    const source = makeSource(EVENTS, {})
    const report = vi.fn()
    const { created: first } = await rebuildWithdrawals({
      ...TOKEN,
      source,
      store,
      now: () => 4_242,
      report,
    })
    expect(first.every((r) => r.startTime === 4_242 && r.startTimeEstimated)).toBe(true)
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ tokenSymbol: "DAI", unknown: first.length, created: first }),
    )

    const { created: again } = await rebuildWithdrawals({
      ...TOKEN,
      source,
      store,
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
    // The executor of a deployment with no vault is no move's.
    expect(isMoveBurn({ executor: EXECUTOR }, holdings.slice(0, 1))).toBe(false)
  })
})
