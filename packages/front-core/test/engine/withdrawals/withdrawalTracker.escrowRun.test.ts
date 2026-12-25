// @vitest-environment node
/**
 * Which escrow run is the withdrawal's. Anyone can fund and run a swap or bridge-out escrow, even
 * before the release pays it, so the record follows the first run logged after its release. DAI
 * that reaches the escrow after that run is someone else's and never reopens it.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { isAddressEqual, type Address, type Hex } from "viem"
import {
  acrossBridgeEscrowArgs,
  loggedBefore,
  predictAcrossBridgeEscrowAddressLocally,
  predictSwapEscrow,
  type EscrowLog,
  type L1LogPosition,
  type SwapEscrowReader,
  type SwapEscrowRecovery,
  type WithdrawalFinalizationReader,
} from "@obsidion/sdk"
import { escrowHeldToken, escrowLeg } from "../../../src/core/services/bridge/escrowLeg"
import {
  canRecoverSwap,
  canSelfExecuteSwap,
  SWAP_STUCK_THRESHOLD_MS,
} from "../../../src/core/services/bridge/withdrawalPhases"
import { withdrawalMessageFacts } from "../../../src/engine/withdrawals/withdrawalMessage"
import { burnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import type { BridgeInStatus } from "../../../src/core/services/crossChain/types"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  withdrawalStepper,
  type TrackerWiring,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

const L2TX = `0x${"11".repeat(32)}` as Hex
const WID = `0x${"ab".repeat(32)}` as Hex
const FACTORY = `0x${"fa".repeat(20)}` as Address
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f" as Address
const NONCE = `0x${"0a".repeat(32)}` as Hex
const COMMITMENT = `0x${"0c".repeat(32)}` as Hex

const SWAP: Partial<WithdrawalBurnFields> = {
  swapOutput: "USDC",
  swapEscrow: predictSwapEscrow(FACTORY, {
    layout: "legacy",
    args: {
      route: 0,
      recipient: RECIPIENT,
      recoveryCommitment: COMMITMENT,
      relayerTip: 5n,
      nonce: NONCE,
    },
  }),
  swapEscrowFactory: FACTORY,
  swapNonce: NONCE,
  swapRecoveryCommitment: COMMITMENT,
  swapRelayerTip: "5",
}

const ACROSS_ARGS = acrossBridgeEscrowArgs("USDC", 8453, {
  recipient: RECIPIENT,
  acrossFee: 500_000n,
  recoveryCommitment: COMMITMENT,
  relayerTip: 5n,
  nonce: NONCE,
})!
const BRIDGE: Partial<WithdrawalBurnFields> = {
  swapOutput: "USDC",
  swapEscrow: predictAcrossBridgeEscrowAddressLocally(FACTORY, ACROSS_ARGS),
  swapEscrowFactory: FACTORY,
  bridgeOut: {
    provider: "across",
    chainId: 8453,
    chainName: "Base",
    minReceived: "499000000",
    acrossFee: "500000",
    nonce: NONCE,
    recoveryCommitment: COMMITMENT,
    relayerTip: "5",
  },
}

const RELEASE_TX = `0x${"7e".repeat(32)}` as Hex
const RELEASE: L1LogPosition = { blockNumber: 200n, logIndex: 4 }
const RELEASED_IN = { blockNumber: "200", logIndex: 4 }
const logged = (byte: string, blockNumber: bigint, logIndex: number): EscrowLog => ({
  txHash: `0x${byte.repeat(32)}` as Hex,
  blockNumber,
  logIndex,
})
/** A stranger's runs on their own DAI ahead of the release: in an earlier block, or earlier in its. */
const EARLY_RUNS = [
  ["an earlier block", logged("e1", 199n, 0)],
  ["the release's block, earlier in its order", logged("e3", 200n, 1)],
] as const
/** The relayer's run of what the release paid. */
const RUN = logged("e2", 201n, 0)
/** The user's recovery of `amount` of `token` in a block after the run. */
const recovered = (token: Address, amount: bigint): SwapEscrowRecovery => ({
  ...logged("ec", 202n, 0),
  target: RECIPIENT,
  token,
  amount,
})
const REFUND_TOKEN = ACROSS_ARGS.acrossInputToken
const ON_BOTH_DEVICES = [
  ["the device that made it", false],
  ["a fresh device", true],
] as const

/** An escrow's L1 as `L1SwapEscrowReader` reads it: its balances, its code, and its logs in order. */
interface EscrowChain {
  dai: bigint
  /** What the bridge refunded, in its input token. */
  refund?: bigint
  deployed: boolean
  runs: EscrowLog[]
  recoveries: SwapEscrowRecovery[]
}

function escrowReader(chain: EscrowChain): SwapEscrowReader {
  const after = (from?: L1LogPosition) => (log: L1LogPosition) => !from || loggedBefore(from, log)
  return {
    daiBalance: async () => chain.dai,
    tokenBalance: async (token) => (isAddressEqual(token, DAI) ? chain.dai : chain.refund ?? 0n),
    isDeployed: async () => chain.deployed,
    deploySimulates: async () => true,
    executedLog: async (_factory, _escrow, from) => chain.runs.find(after(from)),
    recoveredLog: async (_escrow, { after: from, token } = {}) =>
      chain.recoveries.find(
        (log) => after(from)(log) && (!token || isAddressEqual(token, log.token)),
      ),
    logsIn: async (txHash) => ({
      executed: chain.runs.find((log) => log.txHash === txHash),
      recovered: chain.recoveries.find((log) => log.txHash === txHash),
    }),
  }
}

/** The release, in `RELEASE_TX` at `RELEASE`. */
const finalizationReader: WithdrawalFinalizationReader = {
  isSpent: async () => true,
  spentMany: async () => [],
  releasesOf: async () => [{ txHash: RELEASE_TX, ...RELEASE }],
  releaseIn: async (txHash, withdrawalId) =>
    txHash === RELEASE_TX && withdrawalId === WID ? RELEASE : undefined,
}

/** The release, while L1 shows no log of it. */
const unplaced: WithdrawalFinalizationReader = {
  ...finalizationReader,
  releasesOf: async () => [undefined],
}

/**
 * `fields`' withdrawal past its release, tracked over `chain` and a bridge that reports on each
 * deposit by its run's tx; `rebuilt` as a fresh device restores it.
 */
async function released(
  fields: Partial<WithdrawalBurnFields>,
  chain: EscrowChain,
  status: (runTx: Hex) => BridgeInStatus | undefined = () => ({ status: "pending" }),
  rebuilt = false,
  finalization = finalizationReader,
) {
  const db = openDatabase(memoryBackend())
  const store = createWithdrawals({ db, now: () => Date.now() })
  await store.ready
  const record = withdrawalRecord({
    localId: "w1",
    networkId: "0xnet",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "20",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "submitting",
    startTime: 1_700_000_000_000,
    ...(rebuilt ? { rebuilt: true } : {}),
    ...fields,
  })
  await store.create(record)
  await store.apply("w1", { type: "mined", l2TxHash: L2TX, blockNumber: 100 })
  const bridge = {
    id: "across" as const,
    status: async (runTx: Hex) => status(runTx),
    fill: async () => 1n,
  }
  const wiring = {
    db,
    node: {
      getTxReceipt: async () => ({ status: TxStatus.PROVEN }),
    } as unknown as WithdrawalTrackerNode,
    deployment: { portal: `0x${"aa".repeat(20)}` as Hex, l2Token: `0x${"0b".repeat(32)}` },
    finalizationReader: finalization,
    swapEscrowReader: escrowReader(chain),
    dai: DAI,
    bridgeOut: () => bridge,
    withdrawalIds: (async () => [
      { withdrawalId: { toString: () => WID }, messageHash: Fr.ONE },
    ]) as unknown as TrackerWiring["withdrawalIds"],
    live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
  } as TrackerWiring
  const pass = withdrawalStepper(store, wiring, () => Date.now())
  // Derive and see the burn proven, then see its release.
  await pass()
  await pass()
  return { pass, get: async () => (await store.get("w1"))!, store, wiring }
}

/**
 * A bridge-out as an earlier build left it: the release's tx kept but not its place in the tx, so
 * the run it follows is the first in the window.
 */
async function leftByAnEarlierBuild(
  chain: EscrowChain,
  status: (runTx: Hex) => BridgeInStatus | undefined,
) {
  const left = await released(BRIDGE, chain, status, false, unplaced)
  await left.store.apply("w1", {
    type: "messageOutcome",
    withdrawalId: WID,
    outcome: { kind: "unknown", l1TxHash: RELEASE_TX },
    ...burnSeen(await left.get()),
  })
  return left
}

describe("the escrow run a withdrawal follows", () => {
  const STRANGER_CASES = EARLY_RUNS.flatMap(([when, early]) =>
    ON_BOTH_DEVICES.map(([device, rebuilt]) => [when, device, early, rebuilt] as const),
  )

  it.each(STRANGER_CASES)(
    "a bridge-out follows the run after its release, not a stranger's filled run in %s, on %s",
    async (_, __, early, rebuilt) => {
      const reports = new Map<Hex, BridgeInStatus>([
        [early.txHash, { status: "filled", fillTxHash: `0x${"f1".repeat(32)}` as Hex }],
        [RUN.txHash, { status: "pending" }],
      ])
      const { pass, get } = await released(
        BRIDGE,
        { dai: 0n, deployed: true, runs: [early, RUN], recoveries: [] },
        (runTx) => reports.get(runTx),
        rebuilt,
      )
      expect(await get()).toMatchObject({
        phase: "bridging",
        swapExecuteTxHash: RUN.txHash,
      })
      expect(withdrawalMessageFacts(await get()).releasedIn).toEqual(RELEASED_IN)

      const fill = `0x${"f2".repeat(32)}` as Hex
      reports.set(RUN.txHash, { status: "filled", fillTxHash: fill })
      await pass()
      expect(await get()).toMatchObject({
        phase: "done",
        swapExecuteTxHash: RUN.txHash,
        bridgeOut: { fillTxHash: fill },
      })
    },
  )

  it.each(EARLY_RUNS)(
    "a bridge-out whose run after its release is refunded turns recoverable, past a stranger's filled run in %s",
    async (_, early) => {
      const reports = new Map<Hex, BridgeInStatus>([
        [early.txHash, { status: "filled", fillTxHash: `0x${"f1".repeat(32)}` as Hex }],
        [RUN.txHash, { status: "refunded" }],
      ])
      const { pass, get } = await released(
        BRIDGE,
        { dai: 0n, deployed: true, runs: [early, RUN], recoveries: [] },
        (runTx) => reports.get(runTx),
      )
      await pass()
      const refunded = await get()
      expect(refunded).toMatchObject({ phase: "recoverable", swapExecuteTxHash: RUN.txHash })
      expect(canRecoverSwap(refunded)).toBe(true)
    },
  )

  it("a bridge-out an earlier build left bridging on a stranger's run follows the run after its release", async () => {
    const [, early] = EARLY_RUNS[0]
    const reports = new Map<Hex, BridgeInStatus>([
      [early.txHash, { status: "pending" }],
      [RUN.txHash, { status: "refunded" }],
    ])
    const { store, wiring, get } = await leftByAnEarlierBuild(
      { dai: 0n, deployed: true, runs: [early, RUN], recoveries: [] },
      (runTx) => reports.get(runTx),
    )
    expect(await get()).toMatchObject({ phase: "bridging", swapExecuteTxHash: early.txHash })

    // The release's place stops the run from being checked again: the two show together.
    const seen: WithdrawalRecord[] = []
    store.list.subscribe(() => void seen.push(...store.list.get().records))
    await withdrawalStepper(store, { ...wiring, finalizationReader }, () => Date.now())()
    const corrected = seen.find((r) => r.swapExecuteTxHash === RUN.txHash)!
    expect(withdrawalMessageFacts(corrected).releasedIn).toEqual(RELEASED_IN)
    const upgraded = await get()
    expect(upgraded).toMatchObject({
      phase: "recoverable",
      swapExecuteTxHash: RUN.txHash,
    })
    expect(withdrawalMessageFacts(upgraded).releasedIn).toEqual(RELEASED_IN)
    expect(canRecoverSwap(upgraded)).toBe(true)
  })

  it("a bridge-out an earlier build left bridging on a stranger's run, with no run after its release, waits on its escrow again", async () => {
    const [, early] = EARLY_RUNS[0]
    const reports = new Map<Hex, BridgeInStatus>([[early.txHash, { status: "pending" }]])
    // The earlier build read an empty escrow and took the stranger's run, the only one in the window.
    const chain: EscrowChain = { dai: 0n, deployed: true, runs: [early], recoveries: [] }
    const { store, wiring, get } = await leftByAnEarlierBuild(chain, (runTx) => reports.get(runTx))
    expect(await get()).toMatchObject({ phase: "bridging", swapExecuteTxHash: early.txHash })

    // The release's DAI waits in the escrow, and the stranger's deposit fills.
    chain.dai = 20n * 10n ** 18n
    reports.set(early.txHash, { status: "filled", fillTxHash: `0x${"f1".repeat(32)}` as Hex })
    await withdrawalStepper(store, { ...wiring, finalizationReader }, () => Date.now())()
    const upgraded = await get()
    expect(upgraded.phase).toBe("swapping")
    expect(upgraded.swapExecuteTxHash).toBeUndefined()
    expect(withdrawalMessageFacts(upgraded).releasedIn).toEqual(RELEASED_IN)
    expect(canSelfExecuteSwap(upgraded, Date.now() + SWAP_STUCK_THRESHOLD_MS + 1)).toBe(true)
  })

  it("a bridge-out an earlier build left bridging on its own run, beyond the reader's windows, keeps that run", async () => {
    const reports = new Map<Hex, BridgeInStatus>([[RUN.txHash, { status: "pending" }]])
    const { store, wiring, get } = await leftByAnEarlierBuild(
      { dai: 0n, deployed: true, runs: [RUN], recoveries: [] },
      (runTx) => reports.get(runTx),
    )
    expect(await get()).toMatchObject({ phase: "bridging", swapExecuteTxHash: RUN.txHash })

    // Long after an old release, the run sits between the reader's two windows: only its tx shows it.
    const swapEscrowReader = { ...wiring.swapEscrowReader!, executedLog: async () => undefined }
    reports.set(RUN.txHash, { status: "filled", fillTxHash: `0x${"f2".repeat(32)}` as Hex })
    await withdrawalStepper(store, { ...wiring, finalizationReader, swapEscrowReader }, () =>
      Date.now(),
    )()
    expect(await get()).toMatchObject({
      phase: "done",
      swapExecuteTxHash: RUN.txHash,
    })
    expect(withdrawalMessageFacts(await get()).releasedIn).toEqual(RELEASED_IN)
  })

  it.each(ON_BOTH_DEVICES)(
    "a swap on %s settles on the run after its release",
    async (_, rebuilt) => {
      const [, early] = EARLY_RUNS[1]
      const { get } = await released(
        SWAP,
        { dai: 0n, deployed: true, runs: [early, RUN], recoveries: [] },
        undefined,
        rebuilt,
      )
      expect(await get()).toMatchObject({ phase: "done", swapExecuteTxHash: RUN.txHash })
    },
  )
})

describe("where the release that anchors a run logged", () => {
  it("is known from the search that found it, though no node has its receipt", async () => {
    const [, early] = EARLY_RUNS[0]
    const { get } = await released(
      SWAP,
      { dai: 0n, deployed: true, runs: [early, RUN], recoveries: [] },
      undefined,
      false,
      { ...finalizationReader, releaseIn: async () => undefined },
    )
    expect(await get()).toMatchObject({ phase: "done", swapExecuteTxHash: RUN.txHash })
  })
})

describe("DAI that reaches an escrow after its run", () => {
  it.each(ON_BOTH_DEVICES)(
    "a swap on %s settles done on the relayer's run and offers no exit",
    async (_, rebuilt) => {
      const { get } = await released(
        SWAP,
        { dai: 1n, deployed: true, runs: [RUN], recoveries: [] },
        undefined,
        rebuilt,
      )
      const record = await get()
      expect(record).toMatchObject({ phase: "done", swapExecuteTxHash: RUN.txHash })
      expect(canSelfExecuteSwap(record, Date.now() + 10 * SWAP_STUCK_THRESHOLD_MS)).toBe(false)
      expect(canRecoverSwap(record)).toBe(false)
    },
  )

  it.each(ON_BOTH_DEVICES)(
    "a recovery of that DAI on %s leaves the swap done on its run",
    async (_, rebuilt) => {
      const { get } = await released(
        SWAP,
        { dai: 0n, deployed: true, runs: [RUN], recoveries: [recovered(DAI, 1n)] },
        undefined,
        rebuilt,
      )
      expect(await get()).toMatchObject({ phase: "done", swapExecuteTxHash: RUN.txHash })
    },
  )

  it("a swap escrow nobody ran that holds no more than its tip settles done", async () => {
    const { get } = await released(SWAP, { dai: 5n, deployed: true, runs: [], recoveries: [] })
    expect((await get()).phase).toBe("done")
  })

  it("a recovery before any run still settles the withdrawal recovered", async () => {
    const recovery = { ...recovered(DAI, 20n * 10n ** 18n), blockNumber: 201n }
    const { get } = await released(SWAP, {
      dai: 1n,
      deployed: true,
      runs: [],
      recoveries: [recovery],
    })
    expect(await get()).toMatchObject({ phase: "recovered", recoveryTxHash: recovery.txHash })
  })

  it("a recovery of another token leaves the release's DAI waiting", async () => {
    // The recovery deployed the clone to take back USDC sent there by mistake.
    const usdc = { ...recovered(REFUND_TOKEN, 3_000_000n), blockNumber: 201n }
    const { get } = await released(SWAP, {
      dai: 20n * 10n ** 18n,
      deployed: true,
      runs: [],
      recoveries: [usdc],
    })
    const record = await get()
    expect(record.phase).toBe("swapping")
    expect(record.recoveryTxHash).toBeUndefined()
  })

  it("a bridge-out goes on bridging with its run", async () => {
    const { get } = await released(BRIDGE, {
      dai: 1n,
      deployed: true,
      runs: [RUN],
      recoveries: [recovered(DAI, 1n)],
    })
    expect(await get()).toMatchObject({ phase: "bridging", swapExecuteTxHash: RUN.txHash })
  })

  it("a stranger's run before a release whose place is unknown leaves the release's DAI waiting", async () => {
    const [, early] = EARLY_RUNS[0]
    const { get } = await released(
      SWAP,
      { dai: 20n * 10n ** 18n, deployed: true, runs: [early], recoveries: [] },
      undefined,
      false,
      unplaced,
    )
    const record = await get()
    expect(record.phase).toBe("swapping")
    expect(record.swapExecuteTxHash).toBeUndefined()
  })

  it("an Across refund stays recoverable in its token until the user recovers it", async () => {
    const chain: EscrowChain = {
      dai: 1n,
      refund: 19_000_000n,
      deployed: true,
      runs: [RUN],
      recoveries: [],
    }
    const { pass, get } = await released(BRIDGE, chain, () => ({ status: "refunded" }))
    await pass()
    await pass()
    const refunded = await get()
    expect(refunded).toMatchObject({ phase: "recoverable", swapExecuteTxHash: RUN.txHash })
    expect(canRecoverSwap(refunded)).toBe(true)
    expect(escrowHeldToken(escrowLeg(refunded)!, refunded, DAI)).toBe(REFUND_TOKEN)

    // DAI dust recovered is not the refund.
    chain.recoveries.push(recovered(DAI, 1n))
    await pass()
    expect((await get()).phase).toBe("recoverable")

    // Long after the run, which has left the reader's window.
    const refund = { ...recovered(REFUND_TOKEN, 19_000_000n), ...logged("ed", 203n, 0) }
    chain.runs = []
    chain.recoveries.push(refund)
    chain.refund = 1n
    await pass()
    expect(await get()).toMatchObject({ phase: "recovered", recoveryTxHash: refund.txHash })
  })

  it("a refunded bridge-out the wallet cannot rebuild settles recovered on its recovery", async () => {
    const unbuildable = {
      ...BRIDGE,
      bridgeOut: { ...BRIDGE.bridgeOut!, recoveryCommitment: NONCE },
    }
    const chain: EscrowChain = { dai: 0n, deployed: true, runs: [RUN], recoveries: [] }
    const { pass, get } = await released(unbuildable, chain, () => ({ status: "refunded" }))
    await pass()
    expect(await get()).toMatchObject({ phase: "recoverable", swapExecuteTxHash: RUN.txHash })
    expect(escrowLeg(await get())).toBeUndefined()

    chain.recoveries.push(recovered(REFUND_TOKEN, 19_000_000n))
    await pass()
    expect((await get()).phase).toBe("recovered")
  })

  it("a fresh device rebuilds a recovered Across refund as recovered", async () => {
    const { pass, get } = await released(
      BRIDGE,
      { dai: 0n, deployed: true, runs: [RUN], recoveries: [recovered(REFUND_TOKEN, 19_000_000n)] },
      () => ({ status: "refunded" }),
      true,
    )
    await pass()
    expect(await get()).toMatchObject({ phase: "recovered", swapExecuteTxHash: RUN.txHash })
  })
})
