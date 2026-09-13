/**
 * Local-pipeline cancel tests for `ObsidionWallet`.
 *
 * These exercise the wallet boundary using mock PXE / mock node — no sandbox
 * required. The mock `proveTx` resolves on a controllable trigger so we can
 * inject `requestLocalCancel` mid-prove and observe the resulting state machine.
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
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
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

    // Drive the cancel via the first stage-start event — fires when scope opens.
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

  it("second send while the first proves throws LocalProvingInFlight", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    await expect(
      wallet.sendTx(new ExecutionPayload([], [], [], []), { from, wait: NO_WAIT } as any),
    ).rejects.toMatchObject({ name: "LocalProvingInFlight" })
    proveTxDeferreds[0]!.resolve(undefined)
    await p1
  })

  it("second send during the first's entry sync throws LocalProvingInFlight without syncing", async () => {
    const { wallet, stubPxe, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const sync = deferred<void>()
    stubPxe.sync.mockImplementationOnce(() => sync.promise)
    const p1 = wallet.sendTx(new ExecutionPayload([], [], [], []), { from, wait: NO_WAIT } as any)
    await settleUntil(() => stubPxe.sync.mock.calls.length === 1)
    await expect(
      wallet.sendTx(new ExecutionPayload([], [], [], []), { from, wait: NO_WAIT } as any),
    ).rejects.toMatchObject({ name: "LocalProvingInFlight" })
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    sync.resolve()
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p1).resolves.toBeDefined()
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
