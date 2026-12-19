/** A second send waits for the first one's turn to end, instead of failing at once. */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import {
  ExecutionPayload,
  MinedTxReceipt,
  PendingTxReceipt,
  TxExecutionResult,
  TxHash,
  TxStatus,
} from "@aztec-labs/stdlib/tx"
import { TxSimulationResultWithAppOffset } from "@aztec-labs/aztec.js/wallet"
import { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ObsidionWallet, type SendTxOptions } from "../../src/obsidion/ObsidionWallet.js"
import { serialTurns } from "../../src/obsidion/sendTurns.js"
import type { PayloadFinalizer } from "../../src/obsidion/stagedExecution.js"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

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

/**
 * A wallet over a fake PXE and node whose sends each submit a tx that expires `expiresInS` after
 * it is proven. The node holds every tx pending until the test sets `chain.mined`, and fails the
 * next `chain.failedReads` receipt reads and the next `chain.failedSyncs` syncs; the pace moves the clock by each wait. `waits` records
 * what the sends report of their wait for the last tx. Each sync moves the PXE one block, and
 * `proved` records the block each proof ran at. A proof finishes once `proving` resolves.
 */
function sendsOverFakeChain(expiresInS = 0, proving: Promise<void> = Promise.resolve()) {
  const chain = { mined: false, failedReads: 0, failedSyncs: 0 }
  const sent: string[] = []
  const syncs: { mined: boolean; at: number }[] = []
  const proved: number[] = []
  let block = 0
  const pxe = {
    sync: async () => {
      if (chain.failedSyncs > 0) {
        chain.failedSyncs--
        throw new Error("node unreachable")
      }
      block++
      syncs.push({ mined: chain.mined, at: Date.now() })
    },
    getSyncedBlockHeader: async () => ({
      globalVariables: { blockNumber: block, timestamp: BigInt(block * 10) },
    }),
    proveTx: async () => {
      proved.push(block)
      await proving
      return {
        publicInputs: {
          gasUsed: Gas.empty(),
          expirationTimestamp: expiresInS ? BigInt(Math.floor(Date.now() / 1000) + expiresInS) : 0n,
          constants: { anchorBlockHeader: { globalVariables: { timestamp: 0n } } },
        },
        getOffchainEffects: () => [],
        toTx: async () => ({ getTxHash: () => TxHash.fromField(new Fr(sent.length + 1)) }),
      }
    },
  }
  const node = {
    getNodeInfo: async () => ({
      l1ChainId: 1,
      rollupVersion: 1,
      txsLimits: { gas: { daGas: 1e9, l2Gas: 1e9 } },
    }),
    getTxEffect: async () => undefined,
    sendTx: async (tx: { getTxHash(): TxHash }) => void sent.push(tx.getTxHash().toString()),
    getTxReceipt: async (hash: TxHash) => {
      if (chain.failedReads > 0) {
        chain.failedReads--
        throw new Error("node unreachable")
      }
      return chain.mined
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
        : new PendingTxReceipt(hash, undefined)
    },
  }
  const simulated = vi.spyOn(BaseWallet.prototype, "simulateViaEntrypoint").mockResolvedValue(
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
  const waits: boolean[] = []
  const progress = { stage: () => {}, lastSendWait: (waiting: boolean) => void waits.push(waiting) }
  const turns = serialTurns()
  const wallet = new ObsidionWallet(pxe as never, node as never, "0xrollup", {
    prover: { turn: (send) => turns.turn(() => send(progress)) },
    pace: {
      mark: () => 0,
      wait: async (ms) => {
        vi.setSystemTime(Date.now() + ms)
        await flush()
      },
    },
  })
  const payload = { calls: [{}], authWitnesses: [], capsules: [], extraHashedArgs: [] }
  const send = (wait?: typeof NO_WAIT, finalize?: PayloadFinalizer) =>
    wallet.sendTx(
      payload as never,
      {
        from: NO_FROM,
        wait,
        finalize,
        fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
      } as never,
    )
  return { chain, sent, syncs, proved, waits, wallet, send, payload, simulated }
}

describe("ObsidionWallet sends after a send that did not wait", () => {
  // A pending tx's nullifiers reach the PXE only in a block: an earlier sync re-selects its notes.
  it("syncs the next send only once a block includes the last one's tx", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { chain, sent, syncs, send } = sendsOverFakeChain()

    await send(NO_WAIT)
    const second = send(NO_WAIT)
    await flush()
    expect(syncs.map((s) => s.mined)).toEqual([false])
    chain.mined = true
    await second
    expect(syncs.map((s) => s.mined)).toEqual([false, true])
    expect(sent).toHaveLength(2)
  })

  it("reads the last tx's receipt again after a failed read, and syncs the next send only once a block includes the tx", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { chain, syncs, send } = sendsOverFakeChain()

    await send(NO_WAIT)
    chain.failedReads = 1
    const second = send(NO_WAIT)
    await flush()
    await flush()
    expect(chain.failedReads).toBe(0)
    expect(syncs).toHaveLength(1)
    chain.mined = true
    await second
    expect(syncs.map((s) => s.mined)).toEqual([false, true])
  })

  // A stuck tx holds the next send until it expires, and 5 minutes at most.
  it.each([
    { expiresInS: 60, waitS: 60 },
    { expiresInS: 3600, waitS: 300 },
  ])(
    "syncs the next send $waitS s after a tx that expires in $expiresInS s and never lands",
    async ({ expiresInS, waitS }) => {
      vi.useFakeTimers({ toFake: ["Date"] })
      const { syncs, send } = sendsOverFakeChain(expiresInS)

      await send(NO_WAIT)
      const until = syncs[0]!.at + waitS * 1000
      await send(NO_WAIT)
      expect(syncs[1]!.at).toBeGreaterThanOrEqual(until - 1_000)
      expect(syncs[1]!.at).toBeLessThan(until + 2_000)
    },
  )

  it("reports the wait for the last send's tx while it lasts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { chain, waits, send } = sendsOverFakeChain()

    await send(NO_WAIT)
    expect(waits).toEqual([])
    const second = send(NO_WAIT)
    await flush()
    expect(waits).toEqual([true])
    chain.mined = true
    await second
    expect(waits).toEqual([true, false])
  })

  it("advances after a send that waited for its own receipt, and leaves nothing to wait for", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { chain, syncs, waits, send } = sendsOverFakeChain()
    chain.mined = true

    await send()
    // The entry sync, then one more once the receipt is in, so reads see the tx.
    expect(syncs).toHaveLength(2)
    await send(NO_WAIT)
    expect(syncs).toHaveLength(3)
    expect(waits).toEqual([])
  })

  it("returns the receipt of a send that landed when the sync after it fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const proving = deferred()
    const { chain, sent, syncs, send } = sendsOverFakeChain(0, proving.promise)
    chain.mined = true

    const landed = send()
    await flush()
    expect(syncs).toHaveLength(1)
    chain.failedSyncs = 1
    proving.resolve()
    await expect(landed).resolves.toMatchObject({ receipt: { status: TxStatus.PROPOSED } })
    expect(sent).toHaveLength(1)
  })
})

describe("ObsidionWallet send anchor", () => {
  it("proves at the entry sync's block, and an advance asked for mid-send runs after submit, before the receipt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const proving = deferred()
    const { chain, sent, syncs, proved, wallet, send } = sendsOverFakeChain(0, proving.promise)

    let landed = false
    const sending = send().then(() => void (landed = true))
    await flush()
    expect(proved).toEqual([1])
    const advanced = wallet.advance()
    await flush()
    expect(syncs).toHaveLength(1)
    proving.resolve()
    await advanced
    expect(sent).toHaveLength(1)
    expect(syncs).toHaveLength(2)
    expect(landed).toBe(false)
    chain.mined = true
    await sending
  })
})

describe("ObsidionWallet staged send", () => {
  // Proving executes again, so it can spend other inputs than the simulation the finalizer saw.
  it("submits nothing when the finalizer refuses the proof, and submits a proof it accepts", async () => {
    const { chain, sent, send, payload } = sendsOverFakeChain()
    chain.mined = true
    const refusal = new Error("the proof is not the one the finalizer signed")
    const finalizer =
      (verifyProven: () => Promise<void>): PayloadFinalizer =>
      async () => ({ payload: payload as never, verifyProven })

    await expect(
      send(
        undefined,
        finalizer(() => Promise.reject(refusal)),
      ),
    ).rejects.toBe(refusal)
    expect(sent).toEqual([])
    await send(
      undefined,
      finalizer(async () => {}),
    )
    expect(sent).toHaveLength(1)
  })
})

describe("ObsidionWallet payload preparation", () => {
  it("holds one fresh anchor for preparation, simulation, finalization and proof while an advance waits", async () => {
    const c = sendsOverFakeChain()
    const payload = c.payload as unknown as ExecutionPayload
    const observed: number[] = []
    let advance: Promise<void> | undefined
    const prepared = vi.fn(async (anchor: { blockNumber: number; timestamp: bigint }) => {
      expect(anchor).toEqual({ blockNumber: 1, timestamp: 10n })
      observed.push(anchor.blockNumber) // Authority observation and attestation use this header.
      advance = c.wallet.advance()
      await flush()
      expect(c.syncs).toHaveLength(1)
      return payload
    })
    const finalize = vi.fn(async () => {
      expect(c.syncs).toHaveLength(1)
      return { payload }
    })
    await c.wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from: NO_FROM,
      wait: NO_WAIT,
      preparePayload: prepared,
      finalize,
      fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
    })
    await advance
    expect(observed).toEqual([1])
    expect(c.proved).toEqual([1])
    expect(c.syncs).toHaveLength(2)
    expect((c.simulated.mock.calls as unknown[][])[0]![0]).toEqual(payload)
    expect(finalize).toHaveBeenCalledTimes(1)
    expect(c.sent).toHaveLength(1)
  })

  it("rejects preparation before simulation, hash persistence or broadcast", async () => {
    const c = sendsOverFakeChain()
    const onTxHash = vi.fn()
    const options: SendTxOptions<typeof NO_WAIT> = {
      from: NO_FROM,
      wait: NO_WAIT,
      onTxHash,
      preparePayload: async () => {
        throw new Error("authority unavailable")
      },
    }
    await expect(c.wallet.sendTx(new ExecutionPayload([], [], [], []), options)).rejects.toThrow(
      "authority unavailable",
    )
    expect(c.simulated).not.toHaveBeenCalled()
    expect(onTxHash).not.toHaveBeenCalled()
    expect(c.proved).toEqual([])
    expect(c.sent).toEqual([])
  })
  it("awaits durable hash persistence before broadcast", async () => {
    const c = sendsOverFakeChain()
    const onTxHash = vi.fn(async () => {
      throw new Error("storage unavailable")
    })
    const payload = { calls: [{}], authWitnesses: [], capsules: [], extraHashedArgs: [] }
    await expect(
      c.wallet.sendTx(payload as never, {
        from: NO_FROM,
        wait: NO_WAIT,
        onTxHash,
        fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
      }),
    ).rejects.toThrow("storage unavailable")
    expect(onTxHash).toHaveBeenCalledTimes(1)
    expect(c.proved).toEqual([1])
    expect(c.sent).toEqual([])
  })
})
