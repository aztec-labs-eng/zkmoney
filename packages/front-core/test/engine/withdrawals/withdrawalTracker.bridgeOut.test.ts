// @vitest-environment node
/** A bridge-out's run deposits to the bridge: the record bridges until the fill or refund lands. */
import { describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Address, Hex } from "viem"
import {
  acrossBridgeEscrowArgs,
  bridgeRefundEscrowAddress,
  encodeAcrossBridgeEscrowDeploy,
  predictAcrossBridgeEscrowAddressLocally,
  type BridgeRefundEscrow,
  type SwapEscrowReader,
  type WithdrawalFinalizationReader,
} from "@obsidion/sdk"
import { canRecoverSwap } from "../../../src/core/services/bridge/withdrawalPhases"
import type {
  WithdrawalDeployment,
  WithdrawalRecord,
} from "../../../src/core/services/bridge/types"
import type { BridgeInStatus } from "../../../src/core/services/crossChain/types"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { createWithdrawals, type Withdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  withdrawalStepper,
  type TrackerWiring,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"
import type { OnNetwork } from "../../../src/types/networkStamp"

const L2TX_1 = ("0x" + "11".repeat(32)) as Hex
const WID_1 = ("0x" + "ab".repeat(32)) as Hex
const FACTORY = `0x${"fa".repeat(20)}` as Address
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const BRIDGE_OUT = {
  provider: "across" as const,
  chainId: 8453,
  chainName: "Base",
  minReceived: "499000000",
  acrossFee: "500000",
  nonce: `0x${"0a".repeat(32)}` as Hex,
  recoveryCommitment: `0x${"0c".repeat(32)}` as Hex,
  relayerTip: "1",
}
const ACROSS_ARGS = acrossBridgeEscrowArgs("USDC", 8453, {
  recipient: RECIPIENT,
  acrossFee: 500_000n,
  recoveryCommitment: BRIDGE_OUT.recoveryCommitment,
  relayerTip: 1n,
  nonce: BRIDGE_OUT.nonce,
})!
const ESCROW = predictAcrossBridgeEscrowAddressLocally(FACTORY, ACROSS_ARGS)
const EXEC_TX = ("0x" + "5e".repeat(32)) as Hex
/** A log of `txHash` at the window's first position. */
const logged = (txHash: Hex) => ({ txHash, blockNumber: 1n, logIndex: 0 })

const DEPLOYMENT: WithdrawalDeployment = {
  portal: ("0x" + "aa".repeat(20)) as Hex,
  // Parsed as an AztecAddress, so it must sit below the field modulus.
  l2Token: "0x" + "0b".repeat(32),
}

/** The tracker's pass over `store` on the live deployment; each `syncOnce` runs one. */
function stepper({ store, ...wiring }: Partial<TrackerWiring> & { store: Withdrawals }) {
  const full = {
    deployment: DEPLOYMENT,
    withdrawalIds: (async () => [
      { withdrawalId: { toString: () => WID_1 } },
    ]) as unknown as TrackerWiring["withdrawalIds"],
    live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
    ...wiring,
  } as TrackerWiring
  return { syncOnce: withdrawalStepper(store, full, () => Date.now()) }
}

function makeReader(
  overrides: Partial<WithdrawalFinalizationReader> = {},
): WithdrawalFinalizationReader {
  return {
    isSpent: vi.fn(async () => false),
    resolveL1TxHash: vi.fn(async () => undefined),
    ...overrides,
  }
}

/** A funded escrow whose swap fills: the state right after the release. */
function makeEscrowReader(): SwapEscrowReader {
  return {
    daiBalance: vi.fn(async () => 95n * 10n ** 18n),
    tokenBalance: vi.fn(async () => 0n),
    isDeployed: vi.fn(async () => false),
    deploySimulates: vi.fn(async () => true),
    executedLog: vi.fn(async () => undefined),
    recoveredLog: vi.fn(async () => undefined),
    logsIn: vi.fn(async () => ({})),
  }
}

function makeNode(status: TxStatus): WithdrawalTrackerNode {
  return { getTxReceipt: vi.fn(async () => ({ status })) } as unknown as WithdrawalTrackerNode
}

async function seedStore(): Promise<Withdrawals> {
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  await store.ready
  return store
}

function submittingRecord(localId: string): OnNetwork<WithdrawalRecord> {
  return {
    localId,
    networkId: "0xnet",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1.0",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "submitting",
    startTime: 1_700_000_000_000,
  }
}

describe("withdrawal tracker bridge-out", () => {
  const FILL_TX = `0x${"f1".repeat(32)}` as Hex
  const bridgeOut = BRIDGE_OUT

  /** A bridge-out released to its escrow, tracked with `reader` and the bridge's `status`. */
  async function releasedBridge(
    reader: SwapEscrowReader,
    status: () => Promise<BridgeInStatus | undefined> = async () => ({ status: "pending" }),
    fill: (
      chainId: number,
      fillTxHash: Hex,
      recipient: Address,
    ) => Promise<bigint | undefined> = async () => undefined,
  ) {
    const store = await seedStore()
    await store.create({
      ...submittingRecord("w1"),
      swapOutput: "USDC",
      swapEscrow: ESCROW,
      swapEscrowFactory: FACTORY,
      bridgeOut,
    })
    await store.apply("w1", {
      type: "mined",
      l2TxHash: L2TX_1,
      blockNumber: 100,
      rawAmount: "1000000",
    })
    const provider = { id: "across" as const, status: vi.fn(status), fill: vi.fn(fill) }
    const tracker = stepper({
      store,
      node: makeNode(TxStatus.PROVEN),
      finalizationReader: makeReader({ isSpent: vi.fn(async () => true) }),
      swapEscrowReader: reader,
      bridgeOut: (id) => (id === "across" ? provider : null),
    })
    await tracker.syncOnce()
    await tracker.syncOnce()
    return { store, tracker, provider }
  }

  /** A bridge-out released to its escrow, whose run then empties it. */
  async function ranBridge(
    status: () => Promise<BridgeInStatus | undefined>,
    fill?: (chainId: number, fillTxHash: Hex, recipient: Address) => Promise<bigint | undefined>,
  ) {
    const reader = makeEscrowReader()
    const ran = await releasedBridge(reader, status, fill)
    ;(reader.daiBalance as ReturnType<typeof vi.fn>).mockResolvedValue(0n)
    ;(reader.isDeployed as ReturnType<typeof vi.fn>).mockResolvedValue(true)
    ;(reader.executedLog as ReturnType<typeof vi.fn>).mockResolvedValue(logged(EXEC_TX))
    await ran.tracker.syncOnce()
    return { ...ran, reader }
  }

  it("a run deposits to the bridge: bridging until the fill lands, then done with the fill", async () => {
    let filled = false
    const { store, tracker, provider } = await ranBridge(async () =>
      filled ? { status: "filled", fillTxHash: FILL_TX } : { status: "pending" },
    )
    expect(await store.get("w1")).toMatchObject({
      phase: "bridging",
      swapExecuteTxHash: EXEC_TX,
    })
    expect(provider.status).toHaveBeenCalledWith(EXEC_TX)

    filled = true
    await tracker.syncOnce()
    expect(await store.get("w1")).toMatchObject({
      phase: "done",
      bridgeOut: { ...bridgeOut, fillTxHash: FILL_TX },
    })
  })

  it("stays bridging until the fill's amount is read", async () => {
    const fill = vi.fn(async () => 499_500_000n)
    fill.mockRejectedValueOnce(new Error("rpc down"))
    const { store, tracker } = await ranBridge(
      async () => ({ status: "filled", fillTxHash: FILL_TX }),
      fill,
    )
    expect((await store.get("w1"))?.phase).toBe("bridging")
    await tracker.syncOnce()
    expect(await store.get("w1")).toMatchObject({
      phase: "done",
      bridgeOut: { fillTxHash: FILL_TX, filledAmount: "499500000" },
    })
  })

  it("a refunded deposit parks recoverable with a leg to recover, until the recovery empties it", async () => {
    const { store, tracker, reader } = await ranBridge(async () => ({ status: "refunded" }))
    const parked = (await store.get("w1"))!
    expect(parked.phase).toBe("recoverable")
    expect(canRecoverSwap(parked)).toBe(true)

    // The refund sits at the escrow in the bridge's input token; the record stays parked.
    await tracker.syncOnce()
    expect(await store.get("w1")).toMatchObject({
      phase: "recoverable",
      phaseEnteredAt: parked.phaseEnteredAt,
    })
    ;(reader.recoveredLog as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...logged(FILL_TX),
      blockNumber: 2n,
      target: RECIPIENT,
      token: ACROSS_ARGS.acrossInputToken,
      amount: 499_000_000n,
    })
    await tracker.syncOnce()
    expect(await store.get("w1")).toMatchObject({
      phase: "recovered",
      recoveryTxHash: FILL_TX,
      recoveryTarget: RECIPIENT,
    })
  })

  it("a funded escrow whose run reverts parks recoverable, simulated with its own factory's run", async () => {
    const reader = makeEscrowReader()
    ;(reader.deploySimulates as ReturnType<typeof vi.fn>).mockResolvedValue(false)
    const { store } = await releasedBridge(reader)
    expect((await store.get("w1"))?.phase).toBe("recoverable")
    expect(reader.deploySimulates).toHaveBeenCalledWith(
      FACTORY,
      encodeAcrossBridgeEscrowDeploy(ACROSS_ARGS),
      RECIPIENT,
    )
  })
})

describe("withdrawal tracker executor bridge-out", () => {
  const EXECUTOR = `0x${"e0".repeat(20)}` as Hex
  const RELEASE_TX = `0x${"7e".repeat(32)}` as Hex

  /**
   * A bridge-out the executor released in `release`, null when the reader finds no release, whose
   * Across deposit reports `status` and refunds `refund`; `rebuilt` as another device's rescan
   * made it.
   */
  async function released(
    status: BridgeInStatus,
    release: Hex | null = RELEASE_TX,
    refund: { refundTo: Address; refundEscrow?: BridgeRefundEscrow } = { refundTo: RECIPIENT },
    rebuilt = false,
  ) {
    const store = await seedStore()
    const { recoveryCommitment: _, ...bridgeOut } = BRIDGE_OUT
    await store.create({
      ...submittingRecord("w1"),
      swapOutput: "USDC",
      deployment: { ...DEPLOYMENT, executor: EXECUTOR },
      bridgeOut: { ...bridgeOut, executor: EXECUTOR, ...refund },
      ...(rebuilt ? { rebuilt } : {}),
    })
    await store.apply("w1", { type: "mined", l2TxHash: L2TX_1, blockNumber: 100 })
    const provider = {
      id: "across" as const,
      status: vi.fn(async () => status),
      fill: vi.fn(async () => 499_500_000n),
    }
    const reader = makeEscrowReader()
    const tracker = stepper({
      store,
      node: makeNode(TxStatus.PROVEN),
      finalizationReader: makeReader({
        isSpent: vi.fn(async () => true),
        resolveL1TxHash: vi.fn(async () => release ?? undefined),
        recoveryIn: vi.fn(async () => undefined),
      }),
      swapEscrowReader: reader,
      bridgeOut: (id) => (id === "across" ? provider : null),
    })
    await tracker.syncOnce()
    await tracker.syncOnce()
    return { record: await store.get("w1"), provider, store, tracker, reader }
  }

  it("reads the deposit off the release: bridging while pending, done once it fills", async () => {
    const pending = await released({ status: "pending" })
    expect(pending.record).toMatchObject({ phase: "bridging", l1TxHash: RELEASE_TX })
    expect(pending.provider.status).toHaveBeenCalledWith(RELEASE_TX)
    const FILL_TX = `0x${"f1".repeat(32)}` as Hex
    const { record } = await released({ status: "filled", fillTxHash: FILL_TX })
    expect(record).toMatchObject({
      phase: "done",
      bridgeOut: { fillTxHash: FILL_TX, filledAmount: "499500000" },
    })
  })

  it("settles done when the release is outside the reader's window", async () => {
    const { record, provider } = await released({ status: "pending" }, null)
    expect(record).toMatchObject({ phase: "done" })
    expect(provider.status).not.toHaveBeenCalled()
  })

  const OPENED = { factory: FACTORY, recoveryCommitment: BRIDGE_OUT.recoveryCommitment }
  it.each([
    ["its escrow recoverable", OPENED, true],
    ["an escrow the record cannot open recoverable, with no exit", undefined, false],
  ])("parks a refund to %s, until a recovery empties it", async (_, refundEscrow, exits) => {
    const refundTo = bridgeRefundEscrowAddress(OPENED)
    const { store, tracker, reader } = await released({ status: "refunded" }, RELEASE_TX, {
      refundTo,
      ...(refundEscrow && { refundEscrow }),
    })
    const parked = (await store.get("w1"))!
    expect(parked).toMatchObject({ phase: "recoverable", bridgeOut: { refunded: true } })
    expect(canRecoverSwap(parked)).toBe(exits)

    // Only the refunded token leaving the refunded escrow is the recovery.
    const RECOVERY_TX = `0x${"4e".repeat(32)}` as Hex
    vi.mocked(reader.recoveredLog).mockImplementation(async (escrow, { token } = {}) =>
      escrow === refundTo && token === ACROSS_ARGS.acrossInputToken
        ? { ...logged(RECOVERY_TX), target: RECIPIENT, token, amount: 499_000_000n }
        : undefined,
    )
    await tracker.syncOnce()
    expect(await store.get("w1")).toMatchObject({
      phase: "recovered",
      recoveryTxHash: RECOVERY_TX,
      recoveryTarget: RECIPIENT,
    })
  })

  it("dates a rebuilt record's recovery by its burn, not by when this device found it", async () => {
    const refund = { refundTo: bridgeRefundEscrowAddress(OPENED), refundEscrow: OPENED }
    const { store, tracker, reader } = await released(
      { status: "refunded" },
      RELEASE_TX,
      refund,
      true,
    )
    vi.mocked(reader.recoveredLog).mockResolvedValue({
      ...logged(`0x${"4e".repeat(32)}`),
      target: RECIPIENT,
      token: ACROSS_ARGS.acrossInputToken,
      amount: 499_000_000n,
    })
    await tracker.syncOnce()
    const settled = (await store.get("w1"))!
    expect(settled.phase).toBe("recovered")
    expect(settled.endTime).toBe(settled.startTime)
  })

  // The reader's window skips a recovery made long after the release and long before now.
  it.each([
    ["settles an escrow with code and no refund left", true, 0n, "recovered"],
    ["waits on an escrow that still holds the refund", true, 499_000_000n, "recoverable"],
    ["waits on an escrow with no code, whose refund has yet to show", false, 0n, "recoverable"],
  ])("%s when it finds no recovery log", async (_, deployed, balance, phase) => {
    const refundTo = bridgeRefundEscrowAddress(OPENED)
    const { store, tracker, reader } = await released({ status: "refunded" }, RELEASE_TX, {
      refundTo,
      refundEscrow: OPENED,
    })
    vi.mocked(reader.isDeployed).mockResolvedValue(deployed)
    vi.mocked(reader.tokenBalance).mockImplementation(async (token, escrow) =>
      token === ACROSS_ARGS.acrossInputToken && escrow === refundTo ? balance : 1n,
    )
    await tracker.syncOnce()
    const record = (await store.get("w1"))!
    expect(record.phase).toBe(phase)
    expect(record.recoveryTarget).toBeUndefined()
  })

  it("settles a refund to the recipient recovered, with nothing left to recover", async () => {
    const REFUND_TX = `0x${"af".repeat(32)}` as Hex
    const { record } = await released({ status: "refunded", refundTxHash: REFUND_TX })
    expect(record).toMatchObject({
      phase: "recovered",
      recoveryTarget: RECIPIENT,
      recoveryTxHash: REFUND_TX,
    })
  })
})
