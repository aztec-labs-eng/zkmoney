// @vitest-environment node
/** A withdrawal as ETH on the executor settles with the ETH its WETH adapter unwrapped. */
import { describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Address, Hex } from "viem"
import type { WithdrawalFinalizationReader } from "@obsidion/sdk"
import type { WithdrawalDeployment } from "../../../src/core/services/bridge/types"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  withdrawalStepper,
  type TrackerWiring,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

const L2TX = ("0x" + "11".repeat(32)) as Hex
const L1TX = ("0x" + "22".repeat(32)) as Hex
const WID = ("0x" + "ab".repeat(32)) as Hex
const EXECUTOR = ("0x" + "e0".repeat(20)) as Hex
const WETH_ADAPTER = ("0x" + "a5".repeat(20)) as Address
const DEPLOYMENT: WithdrawalDeployment = {
  portal: ("0x" + "aa".repeat(20)) as Hex,
  // Parsed as an AztecAddress, so it must sit below the field modulus.
  l2Token: "0x" + "0b".repeat(32),
}

describe("withdrawal tracker executor swap", () => {
  it("settles done with the ETH its WETH adapter unwrapped", async () => {
    const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => Date.now() })
    await store.ready
    await store.create({
      localId: "w1",
      networkId: "0xnet",
      recipient: "0x1234567890abcdef1234567890abcdef12345678",
      recipientProvenance: "saved-recipient",
      amount: "100.0",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      phase: "submitting",
      startTime: 1_700_000_000_000,
      deployment: { ...DEPLOYMENT, executor: EXECUTOR },
      swapOutput: "ETH",
      executorSwap: {
        executor: EXECUTOR,
        nonce: ("0x" + "9c".repeat(32)) as Hex,
        minOut: "1",
        wethAdapter: WETH_ADAPTER,
      },
    })
    await store.apply("w1", { type: "mined", l2TxHash: L2TX, blockNumber: 100 })
    const finalizationReader: WithdrawalFinalizationReader = {
      isSpent: vi.fn(async () => true),
      resolveL1TxHash: vi.fn(async () => L1TX),
      ethUnwrappedIn: vi.fn(async (_tx: Hex, from: Address) =>
        from === WETH_ADAPTER ? 31_000_000_000_000_000n : 0n,
      ),
    }
    const wiring = {
      deployment: DEPLOYMENT,
      withdrawalIds: (async () => [
        { withdrawalId: { toString: () => WID } },
      ]) as unknown as TrackerWiring["withdrawalIds"],
      live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
      node: {
        getTxReceipt: vi.fn(async () => ({ status: TxStatus.PROVEN })),
      } as unknown as WithdrawalTrackerNode,
      finalizationReader,
    } as TrackerWiring
    await withdrawalStepper(store, wiring, () => Date.now())()

    expect(await store.get("w1")).toMatchObject({
      phase: "done",
      l1TxHash: L1TX,
      receivedAmount: "31000000000000000",
    })
  })
})
