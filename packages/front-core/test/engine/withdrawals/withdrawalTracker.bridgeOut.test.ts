// @vitest-environment node
/** A bridge-out's release deposits to the bridge: the record bridges until its fill or refund lands. */
import { describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Address, Hex } from "viem"
import type { WithdrawalFinalizationReader } from "@obsidion/sdk"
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
const REFUND_TO = `0x${"5a".repeat(20)}` as Address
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
  refundTo: REFUND_TO,
}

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
   * Across deposit reports `status` and fills with `fill`.
   */
  async function released(
    status: () => BridgeInStatus,
    {
      release = RELEASE_TX,
      fill = async () => 499_500_000n,
    }: { release?: Hex | null; fill?: () => Promise<bigint> } = {},
  ) {
    const store = await seedStore()
    await store.create({
      ...submittingRecord("w1"),
      swapOutput: "USDC",
      deployment: { ...DEPLOYMENT, executor: EXECUTOR },
      bridgeOut: BRIDGE_OUT,
    })
    await store.apply("w1", { type: "mined", l2TxHash: L2TX_1, blockNumber: 100 })
    const provider = {
      id: "across" as const,
      status: vi.fn(async () => status()),
      fill: vi.fn(fill),
    }
    const tracker = stepper({
      store,
      node: makeNode(TxStatus.PROVEN),
      finalizationReader: makeReader({
        isSpent: vi.fn(async () => true),
        resolveL1TxHash: vi.fn(async () => release ?? undefined),
        recoveryIn: vi.fn(async () => undefined),
      }),
      bridgeOut: (id) => (id === "across" ? provider : null),
    })
    await tracker.syncOnce()
    return { store, tracker, provider }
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

  it("settles a refund recovered to the refund account, with nothing left to recover", async () => {
    const REFUND_TX = `0x${"af".repeat(32)}` as Hex
    const { store } = await released(() => ({ status: "refunded", refundTxHash: REFUND_TX }))
    expect(await store.get("w1")).toMatchObject({
      phase: "recovered",
      recoveryTarget: REFUND_TO,
      recoveryTxHash: REFUND_TX,
    })
  })
})
