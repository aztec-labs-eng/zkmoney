/** A second send waits for the first one's turn to end, instead of failing at once. */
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
      getSyncedBlockHeader: async () => ({ globalVariables: { blockNumber: 0 } }),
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
      hash: async () => new Fr(block),
      globalVariables: { blockNumber: block },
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
  return { chain, sent, syncs, proved, waits, wallet, send, payload, pxe, node }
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

/**
 * A wallet over a fake chain whose account holds three notes. Like the PXE, a send's simulation
 * picks the first note that is unspent at the PXE's anchor block: a note reads as spent only at an
 * anchor that holds the block that spent it. The node puts each tx in the next block at once.
 * `restart` opens a new wallet over the same PXE and chain, as the app does when it starts again:
 * the PXE keeps the anchor it last synced to.
 */
function paymentsOverFakeNotes() {
  const chain = { tip: 10, spentAt: new Map<string, number>() }
  const notes = ["note-a", "note-b", "note-c"]
  const included = new Map<string, number>()
  const spent: string[] = []
  let picked: string | undefined
  const pxe = {
    anchor: chain.tip,
    syncs: 0,
    sync: async () => {
      pxe.anchor = chain.tip
      pxe.syncs++
    },
    // A fresh timestamp: only the block, not the age, can make a send sync.
    getSyncedBlockHeader: async () => ({
      globalVariables: {
        blockNumber: pxe.anchor,
        timestamp: BigInt(Math.floor(Date.now() / 1000)),
      },
    }),
    proveTx: async () => ({
      publicInputs: {
        gasUsed: Gas.empty(),
        expirationTimestamp: 0n,
        constants: { anchorBlockHeader: { globalVariables: { timestamp: 0n } } },
      },
      getOffchainEffects: () => [],
      toTx: async () => {
        const hash = TxHash.fromField(new Fr(spent.length + 1))
        return { getTxHash: () => hash }
      },
    }),
  }
  const unspentAtAnchor = (note: string) => !((chain.spentAt.get(note) ?? Infinity) <= pxe.anchor)
  const node = {
    getNodeInfo: async () => ({
      l1ChainId: 1,
      rollupVersion: 1,
      txsLimits: { gas: { daGas: 1e9, l2Gas: 1e9 } },
    }),
    getTxEffect: async () => undefined,
    sendTx: async (tx: { getTxHash(): TxHash }) => {
      chain.tip++
      chain.spentAt.set(picked!, chain.tip)
      spent.push(picked!)
      included.set(tx.getTxHash().toString(), chain.tip)
    },
    getTxReceipt: async (hash: TxHash) =>
      new MinedTxReceipt(
        hash,
        TxStatus.PROPOSED,
        TxExecutionResult.SUCCESS,
        1n,
        {} as never,
        included.get(hash.toString()) as never,
        1 as never,
        0,
        1 as never,
        undefined,
      ),
  }
  const simulated = TxSimulationResultWithAppOffset.fromResultAndOffset(
    {
      privateExecutionResult: { entrypoint: { offchainEffects: [], nestedExecutionResults: [] } },
      publicInputs: { gasUsed: Gas.empty() },
    } as never,
    0,
  )
  const simulate = vi
    .spyOn(BaseWallet.prototype, "simulateViaEntrypoint")
    .mockImplementation(async () => {
      picked = notes.find(unspentAtAnchor)
      if (!picked) throw new Error("no unspent note")
      return simulated
    })
  vi.spyOn(BaseWallet.prototype, "createTxExecutionRequestFromPayloadAndFee").mockResolvedValue(
    {} as never,
  )
  const progress = { stage: () => {}, lastSendWait: () => {} }
  const open = () => {
    const turns = serialTurns()
    return new ObsidionWallet(pxe as never, node as never, "0xrollup", {
      prover: { turn: (send) => turns.turn(() => send(progress)) },
      pace: { mark: () => 0, wait: async () => flush() },
    })
  }
  let wallet = open()
  const restart = () => void (wallet = open())
  const payload = { calls: [{}], authWitnesses: [], capsules: [], extraHashedArgs: [] }
  const send = (wait?: typeof NO_WAIT) =>
    wallet.sendTx(
      payload as never,
      { from: NO_FROM, wait, fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } } } as never,
    )
  return { pxe, spent, send, restart, simulate }
}

describe("ObsidionWallet never spends a note twice", () => {
  it("leaves out the note the last payment spent, after a payment that waited for its receipt", async () => {
    const { spent, send } = paymentsOverFakeNotes()

    await send()
    await send()
    await send()
    expect(spent).toEqual(["note-a", "note-b", "note-c"])
  })

  it("leaves out the note the last payment spent, after a payment that did not wait", async () => {
    const { spent, send } = paymentsOverFakeNotes()

    await send(NO_WAIT)
    await send(NO_WAIT)
    expect(spent).toEqual(["note-a", "note-b"])
  })

  it("leaves out the note a payment spent before the app restarted", async () => {
    const { spent, send, restart } = paymentsOverFakeNotes()

    await send()
    // The app closes before anything syncs past the payment's block, and opens again at once.
    restart()
    await send()
    await send()
    expect(spent).toEqual(["note-a", "note-b", "note-c"])
  })

  it("leaves out the note a payment that did not wait spent before the app restarted", async () => {
    const { spent, send, restart } = paymentsOverFakeNotes()

    await send(NO_WAIT)
    restart()
    await send()
    expect(spent).toEqual(["note-a", "note-b"])
  })

  it("keeps a recent anchor that already holds the last payment's block", async () => {
    const { pxe, spent, send } = paymentsOverFakeNotes()

    await send()
    // The balance read after a payment syncs past its block.
    await pxe.sync()
    const syncs = pxe.syncs
    await send()
    // The one sync is the advance once its receipt is in, so reads see the tx.
    expect(pxe.syncs).toBe(syncs + 1)
    expect(spent).toEqual(["note-a", "note-b"])
  })

  it("sends again at a fresh anchor when its pre-simulation fails at a kept one", async () => {
    const { pxe, spent, send, simulate } = paymentsOverFakeNotes()

    await send()
    await pxe.sync()
    const syncs = pxe.syncs
    // A note received since the kept anchor is what the send needs.
    simulate.mockRejectedValueOnce(new Error("no unspent note"))
    await send()
    // The retry's advance, then the advance once its receipt is in.
    expect(pxe.syncs).toBe(syncs + 2)
    expect(spent).toEqual(["note-a", "note-b"])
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

describe("ObsidionWallet warm-up during a send", () => {
  it("warms nothing while a send holds the anchor, and warms once the send ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { wallet, pxe, send } = sendsOverFakeChain()
    const read: string[] = []
    let proving = false
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const prove = pxe.proveTx
    Object.assign(pxe, {
      getPrivateEvents: async (_sel: unknown, f: { contractAddress: Fr }) => {
        read.push(f.contractAddress.toString())
        return []
      },
      proveTx: async () => {
        proving = true
        await held
        return prove()
      },
    })
    const target = async () => ({ contractAddress: new Fr(1), scopes: [] } as never)

    const sending = send(NO_WAIT)
    while (!proving) await flush()
    await wallet.warmContractSyncs([target])
    expect(read).toEqual([])
    release()
    await sending
    await wallet.warmContractSyncs([target])
    expect(read).toEqual([new Fr(1).toString()])
  })

  it("warms the rest of a warm-up a send cut short once the send ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { wallet, pxe, send } = sendsOverFakeChain()
    // A warm-up waits for the session's first advance.
    await wallet.advance()
    const read: string[] = []
    Object.assign(pxe, {
      getPrivateEvents: async (_sel: unknown, f: { contractAddress: Fr }) => {
        read.push(f.contractAddress.toString())
        return []
      },
    })
    let sending: Promise<unknown> | undefined
    const target = (contract: number) => async () =>
      ({ contractAddress: new Fr(contract), scopes: [] } as never)
    const startSend = async () => {
      sending = send(NO_WAIT)
      return target(1)()
    }
    await wallet.warmContractSyncs([startSend, target(2)])
    await sending
    await wallet.warmContractSyncs([target(1), target(2)])
    expect(read).toEqual([new Fr(1).toString(), new Fr(2).toString()])
  })
})
