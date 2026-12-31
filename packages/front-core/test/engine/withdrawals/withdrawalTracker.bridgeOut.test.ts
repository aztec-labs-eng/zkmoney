// @vitest-environment node
/** A bridge-out's release deposits to the bridge: the record bridges until its fill or refund lands. */
import { describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Address, Hex } from "viem"
import {
  bridgeRefundEscrowAddress,
  type RecoveryEscrowReader,
  type WithdrawalFinalizationReader,
} from "@obsidion/sdk"
import { bridgeRefundToken } from "../../../src/engine/withdrawals/refundEscrow"
import { canRecoverRefund } from "../../../src/core/services/bridge/withdrawalPhases"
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
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const EXECUTOR = `0x${"e0".repeat(20)}` as Hex
const RELEASE_TX = `0x${"7e".repeat(32)}` as Hex
const FILL_TX = `0x${"f1".repeat(32)}` as Hex
const BRIDGE_OUT = {
  provider: "across" as const,
  chainId: 8453,
  chainName: "Base",
  minReceived: "499000000",
  acrossFee: "500000",
  nonce: `0x${"0a".repeat(32)}` as Hex,
  relayerTip: "1",
  executor: EXECUTOR,
  refundTo: RECIPIENT,
}

/** The recovery escrow of a burn, and the bridge-out that names it as who Across refunds. */
const REFUND_ESCROW = {
  factory: `0x${"fa".repeat(20)}` as Address,
  recoveryCommitment: `0x${"0c".repeat(32)}` as Hex,
}
const REFUND_TO = bridgeRefundEscrowAddress(REFUND_ESCROW)
const TO_ESCROW = { ...BRIDGE_OUT, refundTo: REFUND_TO, refundEscrow: REFUND_ESCROW }
const REFUND_TOKEN = bridgeRefundToken({ swapOutput: "USDC", bridgeOut: TO_ESCROW })!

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

/** An escrow with no code and no recovery yet. */
const makeEscrowReader = () => ({
  tokenBalance: vi.fn<RecoveryEscrowReader["tokenBalance"]>(async () => 0n),
  isDeployed: vi.fn<RecoveryEscrowReader["isDeployed"]>(async () => false),
  recoveredSince: vi.fn<RecoveryEscrowReader["recoveredSince"]>(async () => undefined),
  recoveredIn: vi.fn<RecoveryEscrowReader["recoveredIn"]>(async () => undefined),
})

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
  /**
   * A bridge-out the executor released in `release`, null when the reader finds no release, whose
   * Across deposit reports `status` and fills with `fill`; `rebuilt` as another device's rescan
   * made it.
   */
  async function released(
    status: () => BridgeInStatus,
    {
      release = RELEASE_TX,
      fill = async () => 499_500_000n,
      bridgeOut = BRIDGE_OUT,
      rebuilt = false,
    }: {
      release?: Hex | null
      fill?: () => Promise<bigint>
      bridgeOut?: NonNullable<WithdrawalRecord["bridgeOut"]>
      rebuilt?: boolean
    } = {},
  ) {
    const store = await seedStore()
    await store.create({
      ...submittingRecord("w1"),
      swapOutput: "USDC",
      deployment: { ...DEPLOYMENT, executor: EXECUTOR },
      bridgeOut,
      ...(rebuilt ? { rebuilt } : {}),
    })
    await store.apply("w1", { type: "mined", l2TxHash: L2TX_1, blockNumber: 100 })
    const provider = {
      id: "across" as const,
      status: vi.fn(async () => status()),
      fill: vi.fn(fill),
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
      recoveryEscrowReader: reader,
      bridgeOut: (id) => (id === "across" ? provider : null),
    })
    await tracker.syncOnce()
    return { store, tracker, provider, reader }
  }

  it("reads the deposit off the release: bridging until the fill lands, then done with it", async () => {
    let filled = false
    const { store, tracker, provider } = await released(() =>
      filled ? { status: "filled", fillTxHash: FILL_TX } : { status: "pending" },
    )
    expect(await store.get("w1")).toMatchObject({ phase: "bridging", l1TxHash: RELEASE_TX })
    expect(provider.status).toHaveBeenCalledWith(RELEASE_TX)

    filled = true
    await tracker.syncOnce()
    expect(await store.get("w1")).toMatchObject({
      phase: "done",
      bridgeOut: { ...BRIDGE_OUT, fillTxHash: FILL_TX, filledAmount: "499500000" },
    })
  })

  it("stays bridging until the fill's amount is read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const fill = vi.fn(async () => 499_500_000n).mockRejectedValueOnce(new Error("rpc down"))
    const { store, tracker } = await released(() => ({ status: "filled", fillTxHash: FILL_TX }), {
      fill,
    })
    expect((await store.get("w1"))?.phase).toBe("bridging")
    await tracker.syncOnce()
    expect(await store.get("w1")).toMatchObject({
      phase: "done",
      bridgeOut: { fillTxHash: FILL_TX, filledAmount: "499500000" },
    })
  })

  it("settles done when the release is outside the reader's window", async () => {
    const { store, provider } = await released(() => ({ status: "pending" }), { release: null })
    expect(await store.get("w1")).toMatchObject({ phase: "done" })
    expect(provider.status).not.toHaveBeenCalled()
  })

  const { refundEscrow: _, ...UNOPENED } = TO_ESCROW
  it.each([
    ["its escrow recoverable", TO_ESCROW, true],
    ["an escrow the record cannot open recoverable, with no exit", UNOPENED, false],
  ])("parks a refund to %s, until a recovery empties it", async (_, bridgeOut, exits) => {
    const { store, tracker, reader } = await released(() => ({ status: "refunded" }), { bridgeOut })
    const parked = (await store.get("w1"))!
    expect(parked).toMatchObject({ phase: "recoverable", bridgeOut: { refunded: true } })
    expect(canRecoverRefund(parked)).toBe(exits)

    // Only the refunded token leaving the refunded escrow is the recovery.
    const RECOVERY_TX = `0x${"4e".repeat(32)}` as Hex
    reader.recoveredSince.mockImplementation(async (escrow, token, since) =>
      escrow === REFUND_TO && token === REFUND_TOKEN && since === RELEASE_TX
        ? { txHash: RECOVERY_TX, target: EXECUTOR, token, amount: 499_000_000n }
        : undefined,
    )
    await tracker.syncOnce()
    expect(await store.get("w1")).toMatchObject({
      phase: "recovered",
      recoveryTxHash: RECOVERY_TX,
      recoveryTarget: EXECUTOR,
    })
  })

  it("dates a rebuilt record's recovery by its burn, not by when this device found it", async () => {
    const { store, tracker, reader } = await released(() => ({ status: "refunded" }), {
      bridgeOut: TO_ESCROW,
      rebuilt: true,
    })
    reader.recoveredSince.mockResolvedValue({
      txHash: `0x${"4e".repeat(32)}`,
      target: RECIPIENT,
      token: REFUND_TOKEN,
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
    const { store, tracker, reader } = await released(() => ({ status: "refunded" }), {
      bridgeOut: TO_ESCROW,
    })
    reader.isDeployed.mockResolvedValue(deployed)
    reader.tokenBalance.mockImplementation(async (token, escrow) =>
      token === REFUND_TOKEN && escrow === REFUND_TO ? balance : 1n,
    )
    await tracker.syncOnce()
    const record = (await store.get("w1"))!
    expect(record.phase).toBe(phase)
    expect(record.recoveryTarget).toBeUndefined()
  })

  it("settles a refund to the recipient recovered, with nothing left to recover", async () => {
    const REFUND_TX = `0x${"af".repeat(32)}` as Hex
    const { store } = await released(() => ({ status: "refunded", refundTxHash: REFUND_TX }))
    expect(await store.get("w1")).toMatchObject({
      phase: "recovered",
      recoveryTarget: RECIPIENT,
      recoveryTxHash: REFUND_TX,
    })
  })
})
