/** A second send waits for the first to release the anchor pin, instead of failing at once. */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import {
  MinedTxReceipt,
  PendingTxReceipt,
  TxExecutionResult,
  TxHash,
  TxStatus,
} from "@aztec-labs/stdlib/tx"
import { TxSimulationResultWithAppOffset } from "@aztec-labs/aztec.js/wallet"
import { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { serialTurns } from "../../src/obsidion/sendTurns.js"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

afterEach(() => vi.restoreAllMocks())

describe("serialTurns", () => {
  it("runs turns in call order, and a failed turn lets the next one run", async () => {
    const turns = serialTurns()
    const first = deferred()
    const order: string[] = []
    const a = turns.turn(async () => {
      order.push("a")
      await first.promise
      throw new Error("a failed")
    })
    const b = turns.turn(async () => void order.push("b"))
    await flush()
    expect(order).toEqual(["a"])
    first.resolve()
    await expect(a).rejects.toThrow()
    await b
    expect(order).toEqual(["a", "b"])
  })
})

describe("ObsidionWallet send turns", () => {
  it("starts a second send's entry sync only once the first send ended", async () => {
    const syncs: ReturnType<typeof deferred>[] = []
    const pxe = {
      sync: () => {
        const sync = deferred()
        syncs.push(sync)
        return sync.promise
      },
    }
    // The stub node answers nothing, so each send fails right after its entry sync.
    const wallet = new ObsidionWallet(pxe as never, {} as never, "0xrollup")
    const first = wallet.sendTx({} as never, {} as never)
    const second = wallet.sendTx({} as never, {} as never)
    const firstEnded = expect(first).rejects.toBeDefined()
    const secondEnded = expect(second).rejects.toBeDefined()
    await flush()
    expect(syncs).toHaveLength(1)

    syncs[0]!.resolve()
    await firstEnded
    await flush()
    expect(syncs).toHaveLength(2)
    syncs[1]!.resolve()
    await secondEnded
  })
})

describe("ObsidionWallet sends after a send that did not wait", () => {
  // A pending tx's nullifiers reach the PXE only in a block: an earlier sync re-selects its notes.
  it("syncs the next send only once a block includes the last one's tx", async () => {
    let mined = false
    const sent: string[] = []
    const syncs: boolean[] = []
    const pxe = {
      sync: async () => void syncs.push(mined),
      getSyncedBlockHeader: async () => ({ globalVariables: { blockNumber: 1 } }),
      proveTx: async () => ({
        publicInputs: {
          gasUsed: Gas.empty(),
          expirationTimestamp: 0n,
          constants: { anchorBlockHeader: { globalVariables: { timestamp: 0n } } },
        },
        getOffchainEffects: () => [],
        toTx: async () => ({ getTxHash: () => TxHash.fromField(new Fr(sent.length + 1)) }),
      }),
    }
    const node = {
      getNodeInfo: async () => ({
        l1ChainId: 1,
        rollupVersion: 1,
        txsLimits: { gas: { daGas: 1e9, l2Gas: 1e9 } },
      }),
      getTxEffect: async () => undefined,
      sendTx: async (tx: { getTxHash(): TxHash }) => void sent.push(tx.getTxHash().toString()),
      getTxReceipt: async (hash: TxHash) =>
        mined
          ? new MinedTxReceipt(
              hash,
              TxStatus.PROPOSED,
              TxExecutionResult.SUCCESS,
              1n,
              {} as never,
              1 as never,
              1 as never,
              0,
              1 as never,
              undefined,
            )
          : new PendingTxReceipt(hash, undefined),
    }
    vi.spyOn(BaseWallet.prototype, "simulateViaEntrypoint").mockResolvedValue(
      TxSimulationResultWithAppOffset.fromResultAndOffset(
        {
          privateExecutionResult: {
            entrypoint: { offchainEffects: [], nestedExecutionResults: [] },
          },
          publicInputs: { gasUsed: Gas.empty() },
        } as never,
        0,
      ),
    )
    vi.spyOn(BaseWallet.prototype, "createTxExecutionRequestFromPayloadAndFee").mockResolvedValue(
      {} as never,
    )
    const wallet = new ObsidionWallet(pxe as never, node as never, "0xrollup", {
      pace: { wait: () => new Promise((r) => setTimeout(r, 1)) },
    })
    const payload = { calls: [{}], authWitnesses: [], capsules: [], extraHashedArgs: [] }
    const opts = {
      from: NO_FROM,
      wait: NO_WAIT,
      fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
    }

    await wallet.sendTx(payload as never, opts as never)
    const second = wallet.sendTx(payload as never, opts as never)
    await flush()
    expect(syncs).toEqual([false])
    mined = true
    await second
    expect(syncs).toEqual([false, true])
    expect(sent).toHaveLength(2)
  })
})
