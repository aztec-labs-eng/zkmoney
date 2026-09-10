/**
 * Local-pipeline cancel + suspend/resume tests for `ObsidionWallet`.
 *
 * These exercise the wallet boundary using mock PXE / mock node — no sandbox
 * required. The mock `proveTx` resolves on a controllable trigger so we can
 * inject `requestLocalCancel`, `suspendCurrentProve`, `discardParkedProve`
 * mid-prove and observe the resulting state machine.
 */
import { Fr } from "@aztec/foundation/curves/bn254"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { stubNodeInfo } from "../utils/obsidionWalletStubs.js"
import { stubSimulateTx } from "../utils/stubSimulateTx.js"

import {
  InMemoryPendingTxStore,
  type IPendingTxStore,
  type PendingTxRecord,
} from "../../src/obsidion/pending/index.js"
import { ObsidionWallet, type ParkedProveInputs } from "../../src/obsidion/ObsidionWallet.js"
import { provingProgress } from "@obsidion/proving-progress"

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Returns a deferred whose resolve/reject are callable from outside the
 * promise constructor. Used to control mock `pxe.proveTx` settling.
 */
function deferred<T>(): {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
} {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * Drain microtasks until `predicate()` returns truthy or `maxTicks` is reached.
 * Used to wait for the wallet's `sendTx` to reach a known synchronous seam
 * (e.g. `pxe.proveTx` having been called) without artificial timing.
 */
async function settleUntil(predicate: () => boolean, maxTicks = 20): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return
    await Promise.resolve()
  }
}

interface StubBuild {
  wallet: ObsidionWallet
  stubPxe: any
  stubNode: any
  proveTxDeferreds: ReturnType<typeof deferred<any>>[]
  proveTxCallCount: () => number
  store: IPendingTxStore
  txHash: string
}

/**
 * Build a wallet with controllable `pxe.proveTx`. Each call returns a fresh
 * deferred whose `.resolve(provenTx)` or `.reject(err)` lets the test drive
 * timing.
 */
function buildStubWallet(opts?: {
  txHash?: string
  pendingTxStore?: IPendingTxStore
  proveTxThrowsSync?: unknown
}): StubBuild {
  const txHash = opts?.txHash ?? "0x" + "ab".repeat(32)
  const proveTxDeferreds: ReturnType<typeof deferred<any>>[] = []

  const stubTx = {
    getTxHash: () => ({ toString: () => txHash }),
  }
  const stubProvenTx = {
    getOffchainEffects: () => [],
    publicInputs: {
      gasUsed: Gas.empty(),
      constants: { anchorBlockHeader: { globalVariables: { timestamp: 0 } } },
    },
    toTx: async () => stubTx,
  }

  const stubPxe: any = {
    // Manual-sync discipline: wallet sync points call `pxe.sync()`. Stubs
    // provide a no-op so wallet methods can run.
    sync: vi.fn(async () => {}),
    proveTx: vi.fn(async () => {
      if (opts?.proveTxThrowsSync) throw opts.proveTxThrowsSync
      const d = deferred<any>()
      proveTxDeferreds.push(d)
      // Default: resolve to stubProvenTx unless the test rejects it.
      return await d.promise.then(
        (v) => v ?? stubProvenTx,
        (e) => {
          throw e
        },
      )
    }),
  }
  const stubNode: any = {
    sendTx: vi.fn(async () => {}),
    getTxEffect: vi.fn(async () => undefined),
    getNodeInfo: vi.fn(async () => stubNodeInfo()),
    getCurrentMinFees: vi.fn(async () => ({ mul: () => ({ mul: () => ({}) }) })),
    getBlockHeader: vi.fn(async () => ({})),
    getL1ContractAddresses: vi.fn(async () => ({ rollupAddress: "0x0" })),
  }

  const store = opts?.pendingTxStore ?? new InMemoryPendingTxStore()
  const wallet = new ObsidionWallet(stubPxe, stubNode, { pendingTxStore: store })

  ;(wallet as any).completeFeeOptions = vi.fn(async () => ({
    gasSettings: GasSettings.empty(),
    walletFeePaymentMethod: undefined,
    accountFeePaymentMethodOptions: 0,
  }))
  ;(wallet as any).simulateTxAssumingSynced = stubSimulateTx
  ;(wallet as any).getAccountFromAddress = vi.fn(async () => ({
    createTxExecutionRequest: vi.fn(async () => ({ _stub: "txRequest" })),
  }))
  ;(wallet as any).getChainInfo = vi.fn(async () => ({
    chainId: new Fr(31337),
    version: new Fr(1),
  }))
  ;(wallet as any).aztecNode = stubNode
  ;(wallet as any).log = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  }

  return {
    wallet,
    stubPxe,
    stubNode,
    proveTxDeferreds,
    proveTxCallCount: () => (stubPxe.proveTx as any).mock.calls.length,
    store,
    txHash,
  }
}

const sampleInputs = (
  overrides: Partial<Extract<ParkedProveInputs, { kind: "send" }>> = {},
): ParkedProveInputs => ({
  kind: "send",
  recipient: overrides.recipient ?? AztecAddress.fromBigIntUnsafe(1n),
  amount: overrides.amount ?? 100n,
  assetAddress: overrides.assetAddress ?? AztecAddress.fromBigIntUnsafe(2n),
  note: overrides.note,
  feeMethodKind: overrides.feeMethodKind ?? "sponsored",
})

beforeEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
})
afterEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
})

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("ObsidionWallet — local-pipeline cancel", () => {
  it.each([false, true])(
    "persists before RPC and closes the cancel/park window (resumed=%s)",
    async (resumed) => {
      const { wallet, stubNode, proveTxDeferreds, txHash } = buildStubWallet()
      const from = await AztecAddress.random()
      const payload = new ExecutionPayload([], [], [], [])
      const durable = deferred<void>()
      const entered = deferred<void>()
      const beforeSubmit = vi.fn(async (hash: string) => {
        expect(hash).toBe(txHash)
        expect(stubNode.sendTx).not.toHaveBeenCalled()
        entered.resolve()
        await durable.promise
      })
      if (resumed) {
        const first = wallet.sendTx(payload, { from, wait: NO_WAIT })
        await settleUntil(() => proveTxDeferreds.length === 1)
        wallet.suspendCurrentProve({ inputFingerprint: "migration-test" })
        await first
        proveTxDeferreds[0]!.resolve(undefined)
      }
      const pending = wallet.sendTx(payload, { from, wait: NO_WAIT, beforeSubmit })
      if (!resumed) {
        await settleUntil(() => proveTxDeferreds.length === 1)
        proveTxDeferreds[0]!.resolve(undefined)
      }
      await entered.promise
      expect(wallet.requestLocalCancel().phase).toBe("too-late")
      if (!resumed)
        expect(wallet.suspendCurrentProve({ inputFingerprint: "migration-test" }).phase).toBe(
          "too-late",
        )
      expect(stubNode.sendTx).not.toHaveBeenCalled()
      durable.resolve()
      await pending
      expect(beforeSubmit).toHaveBeenCalledTimes(1)
      expect(stubNode.sendTx).toHaveBeenCalledTimes(1)
    },
  )

  it("does not submit when durable pre-submission persistence fails", async () => {
    const { wallet, stubNode, proveTxDeferreds } = buildStubWallet()
    const pending = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from: await AztecAddress.random(),
      wait: NO_WAIT,
      beforeSubmit: async () => {
        throw new Error("storage full")
      },
    })
    const failed = expect(pending).rejects.toThrow("storage full")
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await failed
    expect(stubNode.sendTx).not.toHaveBeenCalled()
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()
  })

  it("happy path: sendTx with no cancel completes normally and persists the record", async () => {
    const { wallet, stubNode, store, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const sendPromise = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    const result = (await sendPromise) as any
    expect(stubNode.sendTx).toHaveBeenCalledTimes(1)
    const list = await store.list()
    expect(list.length).toBe(1)
    void result
  })

  it("requestLocalCancel returns 'no-active-prove' when no scope is in-flight", () => {
    const { wallet } = buildStubWallet()
    expect(wallet.requestLocalCancel().phase).toBe("no-active-prove")
  })

  it("requestLocalCancel during pre-prove → throws AbortError, never calls node.sendTx", async () => {
    const { wallet, stubNode, store, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()

    // Drive the cancel via the parked-prove status event — fires when scope opens.
    let cancelInvoked = false
    provingProgress.on("stage-start", () => {
      // Fired by proveTxWithProgress before pxe.proveTx — perfect cancel seam.
      if (cancelInvoked) return
      cancelInvoked = true
      const phase = wallet.requestLocalCancel().phase
      expect(phase).toBe("aborted-local")
    })

    const p = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)

    await expect(p).rejects.toThrow(/AbortError/)
    expect(stubNode.sendTx).not.toHaveBeenCalled()
    // No record should have been written.
    expect((await store.list()).length).toBe(0)
    // proveTxDeferreds may or may not have been pushed depending on whether
    // the abort fired pre- or post-pxe.proveTx. Tolerate both: the key
    // invariants are that node.sendTx wasn't called and the call rejected.
    void proveTxDeferreds
  })

  it("requestLocalCancel during prove (post-prove abort seam) throws AbortError", async () => {
    const { wallet, stubNode, store, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    // Fire the cancel BEFORE resolving the prove — the post-prove
    // throwIfCancelled seam must catch it.
    expect(wallet.requestLocalCancel().phase).toBe("aborted-local")
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).rejects.toThrow(/AbortError/)
    expect(stubNode.sendTx).not.toHaveBeenCalled()
    expect((await store.list()).length).toBe(0)
  })

  it("requestLocalCancel after node.sendTx is too-late → call resolves OK", async () => {
    const { wallet, store, proveTxDeferreds, stubNode } = buildStubWallet()
    const from = await AztecAddress.random()

    // Have node.sendTx flip a flag we can observe to time the cancel.
    let sendTxResolve!: () => void
    const sendTxBlocker = new Promise<void>((res) => {
      sendTxResolve = res
    })
    let cancelObservedPhase: string | undefined
    stubNode.sendTx = vi.fn(async () => {
      // Cancel arrives mid-submit — `requestLocalCancel` must NOT abort here.
      // Either `'too-late'` if we tightened the timing, or whatever the
      // wallet returns once `ctx.submitStarted` is true. We assert the
      // important invariant: it does NOT return 'aborted-local'.
      cancelObservedPhase = wallet.requestLocalCancel().phase
      await sendTxBlocker
    })

    const p = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    // Let the wallet enter sendTx; then unblock.
    await settleUntil(() => (stubNode.sendTx as any).mock.calls.length === 1)
    sendTxResolve()

    await expect(p).resolves.toBeDefined()
    expect((await store.list()).length).toBe(1)
    // The cancel landed mid-submit — it must NOT have aborted (we're past the seam).
    expect(cancelObservedPhase).not.toBe("aborted-local")
  })

  it("two concurrent withProvingScope: the second throws LocalProvingInFlight", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    // Second call: should throw immediately because a scope is already registered.
    await expect(
      wallet.sendTx(new ExecutionPayload([], [], [], []), { from, wait: NO_WAIT } as any),
    ).rejects.toThrow(/LocalProvingInFlight/)
    proveTxDeferreds[0]!.resolve(undefined)
    await p1
  })

  it("sequential sends: tx A completes, tx B succeeds (regression)", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await p1
    // Now tx B starts fresh.
    const p2 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 2)
    proveTxDeferreds[1]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
  })

  it("stale-signal: prove throws generic error → context cleared, B can start fresh", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.reject(new Error("circuit failed"))
    await expect(p1).rejects.toThrow(/circuit failed/)
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()
    // Tx B can now start.
    const p2 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length >= 2)
    proveTxDeferreds[1]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
  })
})

describe("ObsidionWallet — suspend / resume parked-prove", () => {
  it("suspend during prove → reuse on retap (happy path)", async () => {
    const build = buildStubWallet()
    const { wallet, stubNode, proveTxDeferreds, store } = build
    const from = await AztecAddress.random()
    const inputs = sampleInputs()
    const fingerprint = ObsidionWallet.computeInputFingerprint(inputs)

    // Tap 1: start sendTx, then suspend mid-prove.
    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    // Wait for the marker to be set (pxe.proveTx called).
    await settleUntil(() => proveTxDeferreds.length >= 1)
    const phase = wallet.suspendCurrentProve({ inputFingerprint: fingerprint }).phase
    expect(phase).toBe("parked")

    const result1 = await p1
    expect(result1.status).toBe("parked")
    expect(typeof result1.parkedProveKey).toBe("string")

    // Background prove finishes.
    proveTxDeferreds[0]!.resolve(undefined)
    // Let the .then handler run.
    await settleUntil(() => wallet.parkedProveStatus() === "ready")
    expect(wallet.parkedProveStatus()).toBe("ready")

    // Tap 2: re-send with same inputs (key match) → fast path reuses parked prove.
    const beforeProveCount = build.proveTxCallCount()
    const p2 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    const result2 = (await p2) as any
    expect(build.proveTxCallCount()).toBe(beforeProveCount) // no new prove
    expect(stubNode.sendTx).toHaveBeenCalledTimes(1) // submit happened on retap
    expect((await store.list()).length).toBe(1)
    expect(wallet.parkedProveStatus()).toBe("none") // slot cleared
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()
    void result2
  })

  it("walk-away discard clears slot and operation context", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 1)
    const inputs = sampleInputs()
    wallet.suspendCurrentProve({ inputFingerprint: ObsidionWallet.computeInputFingerprint(inputs) })
    await p1

    let parkedNoneEvents = 0
    provingProgress.on("parked-prove-status", (e: { status: string }) => {
      if (e.status === "none") parkedNoneEvents++
    })

    wallet.discardParkedProve()
    expect(wallet.parkedProveStatus()).toBe("none")
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()
    expect(parkedNoneEvents).toBe(1)

    // A subsequent sendTx must succeed (no stranded operation context).
    const p2 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 2)
    proveTxDeferreds[1]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
    // Background prove from tap 1 may resolve now — silently no-op (identity guard).
    proveTxDeferreds[0]!.resolve(undefined)
  })

  it("a throw from the parked key-check discards the slot and clears the suspended context (no cancel/speed-up lockout)", async () => {
    const build = buildStubWallet()
    const { wallet, proveTxDeferreds } = build
    const from = await AztecAddress.random()
    const fingerprint = ObsidionWallet.computeInputFingerprint(sampleInputs())

    // Tap 1: start + suspend → a ready parked prove with a registered suspended context.
    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 1)
    wallet.suspendCurrentProve({ inputFingerprint: fingerprint })
    await p1
    proveTxDeferreds[0]!.resolve(undefined)
    await settleUntil(() => wallet.parkedProveStatus() === "ready")
    expect(provingProgress.getCurrentOperationContext()).toBeDefined()

    // Tap 2: the key-check buildSendRequest throws. A transient getChainInfo error
    // stands in for the new cancel guard / a dismissed retap sheet — all reach the
    // same catch, and all would otherwise leave the same lockout-prone suspended
    // context. The catch discards on ANY throw (deliberate — see the catch comment).
    ;(wallet as any).getChainInfo = vi.fn(async () => {
      throw new Error("transient key-check failure")
    })
    await expect(
      wallet.sendTx(new ExecutionPayload([], [], [], []), { from, wait: NO_WAIT } as any),
    ).rejects.toThrow("transient key-check failure")

    // Slot AND suspended context are cleared, so the next scope-registering op
    // (cancel / speed-up / fresh send) cannot hit LocalProvingInFlight.
    expect(wallet.parkedProveStatus()).toBe("none")
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()

    // Confirm: a fresh send registers a scope cleanly (no stranded context).
    ;(wallet as any).getChainInfo = vi.fn(async () => ({
      chainId: new Fr(31337),
      version: new Fr(1),
    }))
    const p3 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 2)
    proveTxDeferreds[1]!.resolve(undefined)
    await expect(p3).resolves.toBeDefined()
  })

  it("background prove fails → parked status flips to 'failed', retap starts a fresh prove", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const inputs = sampleInputs()
    const fingerprint = ObsidionWallet.computeInputFingerprint(inputs)

    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 1)
    wallet.suspendCurrentProve({ inputFingerprint: fingerprint })
    await p1

    proveTxDeferreds[0]!.reject(new Error("simulation reverted"))
    await settleUntil(() => wallet.parkedProveStatus() === "failed")
    expect(wallet.parkedProveStatus()).toBe("failed")

    // Re-tap with identical inputs → fast path detects 'failed' and discards.
    const p2 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length === 2) // a NEW prove was kicked off
    proveTxDeferreds[1]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
  })

  it("suspend → second-suspend rejected with ParkedProveExists", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const inputs = sampleInputs()
    const fingerprint = ObsidionWallet.computeInputFingerprint(inputs)

    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 1)
    wallet.suspendCurrentProve({ inputFingerprint: fingerprint })
    await p1

    expect(() => wallet.suspendCurrentProve({ inputFingerprint: fingerprint })).toThrow(
      /ParkedProveExists/,
    )
    proveTxDeferreds[0]!.resolve(undefined)
  })

  it("suspend with no active prove returns 'no-active-prove'", () => {
    const { wallet } = buildStubWallet()
    const phase = wallet.suspendCurrentProve({ inputFingerprint: "x" }).phase
    expect(phase).toBe("no-active-prove")
  })

  it("requestLocalCancel during a suspended prove returns 'suspended-no-op' and does NOT kill the parked prove", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const inputs = sampleInputs()
    const fp = ObsidionWallet.computeInputFingerprint(inputs)

    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 1)
    wallet.suspendCurrentProve({ inputFingerprint: fp })
    await p1

    expect(wallet.requestLocalCancel().phase).toBe("suspended-no-op")
    proveTxDeferreds[0]!.resolve(undefined)
    await settleUntil(() => wallet.parkedProveStatus() === "ready")
    expect(wallet.parkedProveStatus()).toBe("ready") // not killed
  })

  it("discard-then-resolve race: identity guard prevents callback from mutating", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const inputs = sampleInputs()
    const fp = ObsidionWallet.computeInputFingerprint(inputs)

    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 1)
    wallet.suspendCurrentProve({ inputFingerprint: fp })
    await p1

    // Discard SYNCHRONOUSLY before resolving the parked promise.
    wallet.discardParkedProve()
    expect(wallet.parkedProveStatus()).toBe("none")

    let postDiscardEvents: string[] = []
    provingProgress.on("parked-prove-status", (e: { status: string }) => {
      postDiscardEvents.push(e.status)
    })

    proveTxDeferreds[0]!.resolve(undefined)
    // Drain the microtask queue so the identity-guarded callback runs.
    await settleUntil(() => false, 5)
    // The identity-guarded callback observed slot === undefined and exited;
    // no further parked-prove-status events fire.
    expect(postDiscardEvents).toEqual([])
    expect(wallet.parkedProveStatus()).toBe("none")
  })

  it("matchesParkedProve returns false when no parked, true on match, false on mismatch", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const inputs = sampleInputs()
    const fp = ObsidionWallet.computeInputFingerprint(inputs)

    expect(wallet.matchesParkedProve(inputs)).toBe(false) // none parked

    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 1)
    wallet.suspendCurrentProve({ inputFingerprint: fp })
    await p1

    expect(wallet.matchesParkedProve(inputs)).toBe(true)
    expect(wallet.matchesParkedProve(sampleInputs({ amount: 999n }))).toBe(false)

    proveTxDeferreds[0]!.resolve(undefined)
  })

  it("markParkedProveFailed forces 'failed' and emits exactly once", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const inputs = sampleInputs()
    const fp = ObsidionWallet.computeInputFingerprint(inputs)

    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any) as Promise<any>
    await settleUntil(() => proveTxDeferreds.length >= 1)
    wallet.suspendCurrentProve({ inputFingerprint: fp })
    await p1

    let failedEvents = 0
    provingProgress.on("parked-prove-status", (e: { status: string }) => {
      if (e.status === "failed") failedEvents++
    })
    wallet.markParkedProveFailed("watchdog: app suspended too long")
    expect(wallet.parkedProveStatus()).toBe("failed")
    expect(failedEvents).toBe(1)

    // Second call is a no-op (already terminal).
    wallet.markParkedProveFailed("again")
    expect(failedEvents).toBe(1)

    proveTxDeferreds[0]!.resolve(undefined) // background prove still resolves silently
  })
})
