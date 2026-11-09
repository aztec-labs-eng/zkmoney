// @vitest-environment node
/** A bridge-out's run deposits to the bridge: the record bridges until the fill or refund lands. */
import { describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Address, Hex } from "viem"
import type { SwapEscrowReader, WithdrawalFinalizationReader } from "@obsidion/sdk"
import type { WithdrawalDeployment, WithdrawalRecord } from "../../src/core/services/bridge/types"
import type { BridgeInStatus } from "../../src/core/services/crossChain/types"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { memoryStore } from "../../src/engine/store"
import { createWithdrawals, type Withdrawals } from "../../src/engine/withdrawals"
import {
  withdrawalStepper,
  type TrackerWiring,
  type WithdrawalTrackerNode,
} from "../../src/engine/withdrawalTracker"
import type { OnNetwork } from "../../src/types/networkStamp"

const L2TX_1 = ("0x" + "11".repeat(32)) as Hex
const WID_1 = ("0x" + "ab".repeat(32)) as Hex
const ESCROW = `0x${"e5".repeat(20)}` as Address
const FACTORY = `0x${"fa".repeat(20)}` as Address
const EXEC_TX = ("0x" + "5e".repeat(32)) as Hex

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
    isDeployed: vi.fn(async () => false),
    deploySimulates: vi.fn(async () => true),
    executedTxHash: vi.fn(async () => undefined),
    recoveredTxHash: vi.fn(async () => undefined),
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
    recipient: "0x1234567890abcdef1234567890abcdef12345678" as Address,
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
  const bridgeOut = {
    chainId: 8453,
    chainName: "Base",
    minReceived: "499000000",
    acrossFee: "500000",
    nonce: `0x${"0a".repeat(32)}` as Hex,
    recoveryCommitment: `0x${"0c".repeat(32)}` as Hex,
    relayerTip: "1",
  }

  /** A bridge-out released to its escrow, whose run then empties it. */
  async function ranBridge(
    status: () => Promise<BridgeInStatus | undefined>,
    bridgeFill?: TrackerWiring["bridgeFill"],
  ) {
    const store = await seedStore()
    const reader = makeEscrowReader()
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
    const bridgeStatus = vi.fn(status)
    const tracker = stepper({
      store,
      node: makeNode(TxStatus.PROVEN),
      finalizationReader: makeReader({ isSpent: vi.fn(async () => true) }),
      swapEscrowReader: reader,
      bridgeStatus,
      bridgeFill,
    })
    await tracker.syncOnce()
    await tracker.syncOnce()
    ;(reader.daiBalance as ReturnType<typeof vi.fn>).mockResolvedValue(0n)
    ;(reader.isDeployed as ReturnType<typeof vi.fn>).mockResolvedValue(true)
    ;(reader.executedTxHash as ReturnType<typeof vi.fn>).mockResolvedValue(EXEC_TX)
    await tracker.syncOnce()
    return { store, tracker, bridgeStatus }
  }

  it("a run deposits to the bridge: bridging until the fill lands, then done with the fill", async () => {
    let filled = false
    const { store, tracker, bridgeStatus } = await ranBridge(async () =>
      filled ? { status: "filled", fillTxHash: FILL_TX } : { status: "pending" },
    )
    expect(await store.get("w1")).toMatchObject({
      phase: "bridging",
      swapExecuteTxHash: EXEC_TX,
    })
    expect(bridgeStatus).toHaveBeenCalledWith(EXEC_TX)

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

  it("a refunded deposit leaves the funds at the escrow: recoverable", async () => {
    const { store } = await ranBridge(async () => ({ status: "refunded" }))
    expect((await store.get("w1"))?.phase).toBe("recoverable")
  })
})
