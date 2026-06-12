/**
 * Speed-up-tx-request unit tests for `ObsidionWallet.proveSpeedUp`.
 *
 * Mock PXE / mock node — no sandbox required. Verifies:
 *   - Happy path: persisted record + receipt mocked as not-yet-mined → returns
 *     `{ provenSpeedUpTx, speedUpTxHash }`. The built `txRequest` reuses the
 *     original `tx_nonce`, sets `cancellable=true`, replays the original
 *     payload byte-equivalent, and applies the multiplier×bump.
 *   - Pre-mine skip: `receipt.isMined() === true` → `{ skipped: 'already-mined' }`.
 *   - Pre-mine robustness: `getTxReceipt` throws / returns undefined / returns
 *     DROPPED → all proceed to prove.
 *   - NoPendingTxRecord: store has no record → rejects.
 *   - Concurrency: regular `sendTx` mid-prove → throws `LocalProvingInFlight`.
 *   - Multiplier rounding: 1.5x → ceiling-rounded.
 *   - Multiplier validation: out-of-range value → rejects.
 *   - Paylink ciphertext preservation: paylink-shape `executionPayload` round-
 *     trips byte-equivalent into the speed-up `txRequest`.
 *   - Cancel-local pipeline: `requestLocalCancel` mid-prove rejects with
 *     `AbortError` (mirrors cancel pipeline).
 */
import { Fr } from "@aztec/foundation/curves/bn254"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { stubSimulateTx } from "../utils/stubSimulateTx.js"

import {
  InMemoryPendingTxStore,
  type IPendingTxStore,
  type PendingTxRecord,
} from "../../src/obsidion/pending/index.js"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { provingProgress } from "@obsidion/proving-progress"

// ─── Helpers ────────────────────────────────────────────────────────────────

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
 * Drain microtasks/macrotasks until predicate truthy or maxTicks*10ms reached.
 * Mirrors the cancel-tx-request test helper — async hashing in the build path
 * doesn't always settle within a single microtask drain.
 */
async function settleUntil(predicate: () => boolean, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 10))
  }
}

interface StubBuild {
  wallet: ObsidionWallet
  stubPxe: any
  stubNode: any
  proveTxDeferreds: ReturnType<typeof deferred<any>>[]
  proveTxCallCount: () => number
  store: IPendingTxStore
  speedUpTxHashStr: string
  capturedRequests: any[]
  /** Captured args passed to the stubbed `account.createTxExecutionRequest`. */
  capturedAccountCalls: Array<{
    payload: ExecutionPayload
    gasSettings: GasSettings
    chainInfo: any
    executionOptions: any
  }>
}

interface BuildOpts {
  pendingTxStore?: IPendingTxStore
  /** Stub for `aztecNode.getTxReceipt`. */
  getTxReceipt?: (hash: any) => Promise<any> | any
  /** Distinct tx hash returned by `tx.getTxHash()` for the speed-up-leg prove. */
  speedUpTxHashStr?: string
}

function buildStubWallet(opts: BuildOpts = {}): StubBuild {
  const speedUpTxHashStr = opts.speedUpTxHashStr ?? "0x" + "ef".repeat(32)
  const proveTxDeferreds: ReturnType<typeof deferred<any>>[] = []
  const capturedRequests: any[] = []
  const capturedAccountCalls: StubBuild["capturedAccountCalls"] = []

  const stubTx = {
    getTxHash: () => ({ toString: () => speedUpTxHashStr }),
  }
  const stubProvenTxResult = {
    getOffchainEffects: () => [],
    publicInputs: {
      // Pre-submission gas guard reads the proven tail's metered gas;
      // empty is always within limits.
      gasUsed: Gas.empty(),
      constants: { anchorBlockHeader: { globalVariables: { timestamp: 0 } } },
    },
    toTx: async () => stubTx,
    stats: undefined,
  }

  const stubPxe: any = {
    // Manual-sync discipline: wallet sync points call `pxe.sync()` (patched
    // @aztec/pxe). Stubs provide a no-op so wallet methods can run.
    sync: vi.fn(async () => {}),
    proveTx: vi.fn(async (req: any) => {
      capturedRequests.push(req)
      const d = deferred<any>()
      proveTxDeferreds.push(d)
      return await d.promise.then(
        (v) => v ?? stubProvenTxResult,
        (e) => {
          throw e
        },
      )
    }),
  }
  const stubNode: any = {
    sendTx: vi.fn(async () => {}),
    getTxEffect: vi.fn(async () => undefined),
    getTxReceipt: vi.fn(opts.getTxReceipt ?? (async () => undefined)),
    getNodeInfo: vi.fn(async () => ({ l1ChainId: 31337, rollupVersion: 1 })),
    getCurrentMinFees: vi.fn(async () => ({ mul: () => ({ mul: () => ({}) }) })),
    getBlockHeader: vi.fn(async () => ({})),
    getL1ContractAddresses: vi.fn(async () => ({ rollupAddress: "0x0" })),
  }

  const store = opts.pendingTxStore ?? new InMemoryPendingTxStore()
  const wallet = new ObsidionWallet(stubPxe, stubNode, {
    pendingTxStore: store,
  })

  // Stub the wallet's `getChainInfo` so we don't need a real node round-trip.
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
  // Account stub: capture the args passed by `buildSpeedUpTxRequest` so we
  // can assert on `txNonce`, `cancellable`, payload identity, and
  // `feePaymentMethodOptions`.
  ;(wallet as any).getAccountFromAddress = vi.fn(async () => ({
    createTxExecutionRequest: vi.fn(
      async (payload: ExecutionPayload, gasSettings: GasSettings, chainInfo: any, executionOptions: any) => {
        capturedAccountCalls.push({ payload, gasSettings, chainInfo, executionOptions })
        return {
          _stub: "txRequest",
          txContext: { gasSettings },
          executionOptions,
          payload,
        }
      },
    ),
  }))
  // Stubs needed for the `wallet.sendTx` concurrency test only.
  ;(wallet as any).completeFeeOptions = vi.fn(async () => ({
    gasSettings: GasSettings.fallback({ maxFeesPerGas: GasFees.empty() }),
    walletFeePaymentMethod: undefined,
    accountFeePaymentMethodOptions: 0,
  }))
  ;(wallet as any).simulateTxAssumingSynced = stubSimulateTx

  return {
    wallet,
    stubPxe,
    stubNode,
    proveTxDeferreds,
    proveTxCallCount: () => (stubPxe.proveTx as any).mock.calls.length,
    store,
    speedUpTxHashStr,
    capturedRequests,
    capturedAccountCalls,
  }
}

async function seedRecord(
  store: IPendingTxStore,
  overrides: Partial<PendingTxRecord> = {},
): Promise<PendingTxRecord> {
  const txHash = overrides.txHash ?? "0x" + "ab".repeat(32)
  const record: PendingTxRecord = {
    txHash,
    txNonce: overrides.txNonce ?? new Fr(0xdeadbeefn),
    from: overrides.from ?? AztecAddress.fromBigInt(0x42n),
    executionPayload: overrides.executionPayload ?? new ExecutionPayload([], [], [], []),
    feeOptions:
      overrides.feeOptions ??
      ({
        gasSettings: GasSettings.fallback({
          maxFeesPerGas: new GasFees(100n, 200n),
        }),
        walletFeePaymentMethod: undefined,
        accountFeePaymentMethodOptions: 0,
      } as any),
    expiresAtMs: overrides.expiresAtMs ?? Date.now() + 60_000,
    submittedAt: overrides.submittedAt ?? Date.now(),
    kind: overrides.kind ?? "send",
  }
  await store.create(record)
  return record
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

describe("ObsidionWallet.proveSpeedUp — happy path", () => {
  it("returns { provenSpeedUpTx, speedUpTxHash } when receipt is not-yet-mined; replays payload + nonce; cancellable=true", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    const originalNonce = new Fr(0xfeed1234n)
    const originalPayload = new ExecutionPayload([], [], [], [])
    const record = await seedRecord(build.store, {
      txNonce: originalNonce,
      executionPayload: originalPayload,
    })

    const p = build.wallet.proveSpeedUp(record.txHash, 1.5)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    build.proveTxDeferreds[0]!.resolve(undefined)

    const result = (await p) as { provenSpeedUpTx: any; speedUpTxHash: string }
    expect(result.speedUpTxHash).toBe(build.speedUpTxHashStr)
    expect(result.provenSpeedUpTx).toBeDefined()
    expect(result.speedUpTxHash).not.toBe(record.txHash)
    // Submission is the caller's responsibility — wallet must NOT submit.
    expect(build.stubNode.sendTx).not.toHaveBeenCalled()
    // Operation context cleared after a successful prove.
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()

    // Inspect the request the wallet built. The stubbed account captures the
    // args passed to `createTxExecutionRequest` so we can assert structural
    // identity to the original payload + reuse of the original tx_nonce.
    expect(build.capturedAccountCalls.length).toBe(1)
    const call = build.capturedAccountCalls[0]!
    expect(call.executionOptions.txNonce.equals(originalNonce)).toBe(true)
    expect(call.executionOptions.cancellable).toBe(true)
    // No fee execution payload was provided (stub feeOptions has no
    // walletFeePaymentMethod) so the merged payload IS the original payload.
    expect(call.payload).toBe(originalPayload)
  })
})

describe("ObsidionWallet.proveSpeedUp — pre-mine probe", () => {
  it("skips when receipt.isMined() === true (positive evidence)", async () => {
    const build = buildStubWallet({
      getTxReceipt: async () => ({ isMined: () => true, status: "proven" }),
    })
    const record = await seedRecord(build.store)
    const result = await build.wallet.proveSpeedUp(record.txHash, 2)
    expect(result).toEqual({ skipped: "already-mined" })
    // No prove was kicked off.
    expect(build.proveTxCallCount()).toBe(0)
    expect(build.stubNode.sendTx).not.toHaveBeenCalled()
  })

  it("proceeds to prove when receipt is undefined", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    const record = await seedRecord(build.store)
    const p = build.wallet.proveSpeedUp(record.txHash, 2)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    expect(build.proveTxCallCount()).toBe(1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).resolves.toMatchObject({ speedUpTxHash: build.speedUpTxHashStr })
  })

  it("proceeds to prove when receipt status is DROPPED (isMined returns false)", async () => {
    const build = buildStubWallet({
      getTxReceipt: async () => ({ isMined: () => false, status: "dropped" }),
    })
    const record = await seedRecord(build.store)
    const p = build.wallet.proveSpeedUp(record.txHash, 2)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    expect(build.proveTxCallCount()).toBe(1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).resolves.toMatchObject({ speedUpTxHash: build.speedUpTxHashStr })
  })

  it("proceeds to prove when getTxReceipt throws (RPC error / unknown-tx shape)", async () => {
    const build = buildStubWallet({
      getTxReceipt: async () => {
        throw new Error("tx not found in mempool")
      },
    })
    const record = await seedRecord(build.store)
    const p = build.wallet.proveSpeedUp(record.txHash, 3)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    expect(build.proveTxCallCount()).toBe(1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).resolves.toMatchObject({ speedUpTxHash: build.speedUpTxHashStr })
  })
})

describe("ObsidionWallet.proveSpeedUp — error paths", () => {
  it("rejects with NoPendingTxRecord when the store has no record", async () => {
    const build = buildStubWallet()
    await expect(
      build.wallet.proveSpeedUp(
        "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        2,
      ),
    ).rejects.toThrow(/NoPendingTxRecord/)
    expect(build.proveTxCallCount()).toBe(0)
  })

  it("rejects with LocalProvingInFlight when a regular sendTx is mid-prove", async () => {
    const build = buildStubWallet()
    const record = await seedRecord(build.store)
    const from = record.from

    // Kick off a regular sendTx — the scope registers a kind:'send' context.
    const p1 = build.wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => build.proveTxDeferreds.length >= 1)

    // Concurrent proveSpeedUp must throw `LocalProvingInFlight`.
    await expect(build.wallet.proveSpeedUp(record.txHash, 2)).rejects.toThrow(
      /LocalProvingInFlight/,
    )

    // Drain the original sendTx so the test's afterEach has nothing pending.
    build.proveTxDeferreds[0]!.resolve(undefined)
    await p1
  })

  it("rejects with InvalidMultiplier when given an out-of-range multiplier (runtime check)", async () => {
    const build = buildStubWallet()
    const record = await seedRecord(build.store)
    await expect(
      build.wallet.proveSpeedUp(record.txHash, 2.5 as any),
    ).rejects.toThrow(/InvalidMultiplier/)
    expect(build.proveTxCallCount()).toBe(0)
  })
})

describe("ObsidionWallet.proveSpeedUp — fee bump", () => {
  it("multiplies original maxFeesPerGas by 1.5 in the bumped speed-up request (ceiling-rounded)", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    // Original fees: feePerDaGas=101, feePerL2Gas=201 — odd values force
    // ceiling-rounding in `GasFees.mul(1.5)`.
    const record = await seedRecord(build.store, {
      feeOptions: {
        gasSettings: GasSettings.fallback({
          maxFeesPerGas: new GasFees(101n, 201n),
        }),
        walletFeePaymentMethod: undefined,
        accountFeePaymentMethodOptions: 0,
      } as any,
    })

    const p = build.wallet.proveSpeedUp(record.txHash, 1.5)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await p

    // The captured `gasSettings.maxFeesPerGas` carries the bumped fees.
    expect(build.capturedAccountCalls.length).toBe(1)
    const bumped = build.capturedAccountCalls[0]!.gasSettings.maxFeesPerGas
    // 101 * 1.5 = 151.5 → ceil → 152
    // 201 * 1.5 = 301.5 → ceil → 302
    expect(bumped.feePerDaGas).toBe(152n)
    expect(bumped.feePerL2Gas).toBe(302n)
  })

  it("integer multiplier (2) doubles the fees exactly", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    const record = await seedRecord(build.store, {
      feeOptions: {
        gasSettings: GasSettings.fallback({
          maxFeesPerGas: new GasFees(100n, 200n),
        }),
        walletFeePaymentMethod: undefined,
        accountFeePaymentMethodOptions: 0,
      } as any,
    })

    const p = build.wallet.proveSpeedUp(record.txHash, 2)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await p

    const bumped = build.capturedAccountCalls[0]!.gasSettings.maxFeesPerGas
    expect(bumped.feePerDaGas).toBe(200n)
    expect(bumped.feePerL2Gas).toBe(400n)
  })
})

describe("ObsidionWallet.proveSpeedUp — paylink ciphertext preservation", () => {
  it("paylink-shape executionPayload round-trips byte-equivalent into the speed-up request", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })

    // Construct a paylink-ish payload: a non-trivial set of `extraHashedArgs`
    // (the ciphertext lives in a `HashedValues` here as bytes) plus capsules
    // and authWitnesses so we can assert deep-equality after round-trip.
    // We don't actually hash anything — `ExecutionPayload` is just a holder.
    const paylinkCiphertextBytes = [
      0x01, 0x02, 0x03, 0xff, 0xab, 0xcd, 0xde, 0xad, 0xbe, 0xef,
    ]
    // Use a marker object as a stand-in for a HashedValues / Capsule etc.
    // `ExecutionPayload` doesn't validate its own internals here — the
    // wallet's builder simply forwards the payload reference to the account
    // entrypoint. We rely on REFERENCE equality of the payload object
    // surviving the speed-up build.
    const paylinkPayload = new ExecutionPayload(
      [{ _kind: "fakePaylinkCall", ciphertext: paylinkCiphertextBytes } as any],
      [{ _kind: "fakeAuthWit" } as any],
      [{ _kind: "fakeCapsule" } as any],
      [{ _kind: "fakeHashedValues", bytes: paylinkCiphertextBytes } as any],
    )

    const record = await seedRecord(build.store, {
      executionPayload: paylinkPayload,
    })

    const p = build.wallet.proveSpeedUp(record.txHash, 2)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await p

    // The captured payload IS the original payload (no fee payload was
    // merged — stub feeOptions has no walletFeePaymentMethod). This is the
    // strongest preservation guarantee available without going through
    // encode/decode.
    expect(build.capturedAccountCalls.length).toBe(1)
    const forwarded = build.capturedAccountCalls[0]!.payload
    expect(forwarded).toBe(paylinkPayload)
    expect(forwarded.calls).toEqual(paylinkPayload.calls)
    expect(forwarded.authWitnesses).toEqual(paylinkPayload.authWitnesses)
    expect(forwarded.capsules).toEqual(paylinkPayload.capsules)
    expect(forwarded.extraHashedArgs).toEqual(paylinkPayload.extraHashedArgs)
  })
})

describe("ObsidionWallet.proveSpeedUp — local-cancel pipeline", () => {
  it("requestLocalCancel during prove rejects the speed-up promise with AbortError", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    const record = await seedRecord(build.store)

    const p = build.wallet.proveSpeedUp(record.txHash, 2)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    // Fire the local cancel before the prove resolves — the post-prove
    // throwIfCancelled seam in proveTxWithProgress catches it.
    expect(build.wallet.requestLocalCancel().phase).toBe("aborted-local")
    build.proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).rejects.toThrow(/AbortError/)
    // Caller never submits — no node.sendTx call happened.
    expect(build.stubNode.sendTx).not.toHaveBeenCalled()
  })
})
