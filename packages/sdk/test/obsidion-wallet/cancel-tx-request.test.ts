/**
 * Cancel-tx-request unit tests for `ObsidionWallet.proveCancel`.
 *
 * Mock PXE / mock node — no sandbox required. Verifies:
 *   - Happy path: persisted record + receipt mocked as not-yet-mined → returns
 *     `{ provenCancelTx, cancelTxHash }`.
 *   - Pre-mine skip: `receipt.isMined() === true` → `{ skipped: 'already-mined' }`.
 *   - Pre-mine robustness: `getTxReceipt` throws / returns
 *     undefined / returns DROPPED / throws unknown-tx — all proceed to prove.
 *   - NoPendingTxRecord: store has no record → rejects with that error.
 *   - Concurrency: regular `wallet.sendTx` mid-prove → throws
 *     `LocalProvingInFlight`.
 *   - Cancel fee multiplier: original fee × 2.5 lands in the bumped tx.
 */
import { Fr } from "@aztec/foundation/curves/bn254"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { stubGasSettingsFallback, stubNodeInfo, installCancelBuildCryptoStubs } from "../utils/obsidionWalletStubs.js"
import { stubSimulateTx } from "../utils/stubSimulateTx.js"

import {
  InMemoryPendingTxStore,
  type IPendingTxStore,
  type PendingTxRecord,
} from "../../src/obsidion/pending/index.js"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import type { MasterKeyProvider } from "../../src/obsidion/cancel/buildCancelTxRequest.js"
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
 * Drain microtasks and macrotasks until `predicate()` returns truthy or
 * `maxTicks * 10ms` is reached. We mix microtask-flushes and a short
 * `setTimeout` because some pieces of the build path (e.g. crypto-backed
 * `FunctionSelector.fromNameAndParameters`) wait on async hashing that
 * doesn't always settle within a single microtask drain.
 */
async function settleUntil(predicate: () => boolean, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 10))
  }
}

/**
 * Deterministic fake `MasterKeyProvider` for unit tests. We do not need the
 * scalars to satisfy `verify_master_key_ownership` here — `pxe.proveTx` is
 * stubbed, so the on-chain check is never exercised. The values just need to
 * be valid `Fr`s the request encoder can encode.
 */
const fakeMasterKey: MasterKeyProvider = {
  getOvsk: async () => ({ hi: new Fr(0xa1n), lo: new Fr(0xa2n) }),
  getTsk: async () => ({ hi: new Fr(0xb1n), lo: new Fr(0xb2n) }),
}

interface StubBuild {
  wallet: ObsidionWallet
  stubPxe: any
  stubNode: any
  proveTxDeferreds: ReturnType<typeof deferred<any>>[]
  proveTxCallCount: () => number
  store: IPendingTxStore
  cancelTxHashStr: string
  capturedRequests: any[]
}

interface BuildOpts {
  pendingTxStore?: IPendingTxStore
  withMasterKey?: boolean
  /** Stub for `aztecNode.getTxReceipt`. */
  getTxReceipt?: (hash: any) => Promise<any> | any
  /** Distinct tx hash returned by `tx.getTxHash()` for the cancel-leg prove. */
  cancelTxHashStr?: string
}

function buildStubWallet(opts: BuildOpts = {}): StubBuild {
  const cancelTxHashStr = opts.cancelTxHashStr ?? "0x" + "cd".repeat(32)
  const proveTxDeferreds: ReturnType<typeof deferred<any>>[] = []
  const capturedRequests: any[] = []

  const stubTx = {
    getTxHash: () => ({ toString: () => cancelTxHashStr }),
  }
  const stubProvenTxResult = {
    getOffchainEffects: () => [],
    publicInputs: {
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
    getNodeInfo: vi.fn(async () => stubNodeInfo()),
    getCurrentMinFees: vi.fn(async () => ({ mul: () => ({ mul: () => ({}) }) })),
    getBlockHeader: vi.fn(async () => ({})),
    getL1ContractAddresses: vi.fn(async () => ({ rollupAddress: "0x0" })),
  }

  const store = opts.pendingTxStore ?? new InMemoryPendingTxStore()
  const wallet = new ObsidionWallet(stubPxe, stubNode, {
    pendingTxStore: store,
    masterKeyProvider: opts.withMasterKey === false ? undefined : fakeMasterKey,
  })

  // Stub the wallet's `getChainInfo` so we don't need a real node round-trip.
  // (`buildCancelTxRequest` reads `chainInfo.chainId.toBigInt()`.)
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
  // Stubs needed for the `wallet.sendTx` concurrency test only.
  ;(wallet as any).completeFeeOptions = vi.fn(async () => ({
    gasSettings: stubGasSettingsFallback(),
    walletFeePaymentMethod: undefined,
    accountFeePaymentMethodOptions: 0,
  }))
  ;(wallet as any).simulateTxAssumingSynced = stubSimulateTx
  ;(wallet as any).getAccountFromAddress = vi.fn(async () => ({
    createTxExecutionRequest: vi.fn(async () => ({ _stub: "txRequest" })),
  }))

  return {
    wallet,
    stubPxe,
    stubNode,
    proveTxDeferreds,
    proveTxCallCount: () => (stubPxe.proveTx as any).mock.calls.length,
    store,
    cancelTxHashStr,
    capturedRequests,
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
    from: overrides.from ?? AztecAddress.fromBigIntUnsafe(0x42n),
    executionPayload: overrides.executionPayload ?? new ExecutionPayload([], [], [], []),
    feeOptions:
      overrides.feeOptions ??
      ({
        gasSettings: stubGasSettingsFallback({
          maxFeesPerGas: new GasFees(100n, 200n),
        }),
        walletFeePaymentMethod: undefined,
        accountFeePaymentMethodOptions: 0,
      } as any),
    expiresAtMs: overrides.expiresAtMs ?? Date.now() + 60_000,
    submittedAt: overrides.submittedAt ?? Date.now(),
    kind: overrides.kind ?? "send",
    feeSetupCall: overrides.feeSetupCall,
  }
  await store.create(record)
  return record
}

beforeEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
  installCancelBuildCryptoStubs()
})
afterEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
  vi.restoreAllMocks()
})

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("ObsidionWallet.proveCancel — happy path", () => {
  it("returns { provenCancelTx, cancelTxHash } when receipt is not-yet-mined", async () => {
    const build = buildStubWallet({
      // Receipt absent — caller proceeds (robustness path: undefined).
      getTxReceipt: async () => undefined,
    })
    const record = await seedRecord(build.store)

    const p = build.wallet.proveCancel(record.txHash)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    build.proveTxDeferreds[0]!.resolve(undefined)

    const result = (await p) as { provenCancelTx: any; cancelTxHash: string }
    expect(result.cancelTxHash).toBe(build.cancelTxHashStr)
    expect(result.provenCancelTx).toBeDefined()
    // Submission is the caller's responsibility — the wallet must NOT submit.
    expect(build.stubNode.sendTx).not.toHaveBeenCalled()
    // Operation context cleared after a successful prove.
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()
  })
})

describe("ObsidionWallet.proveCancel — pre-mine probe", () => {
  it("skips when receipt.isMined() === true (positive evidence)", async () => {
    const build = buildStubWallet({
      getTxReceipt: async () => ({ isMined: () => true, status: "proven" }),
    })
    const record = await seedRecord(build.store)
    const result = await build.wallet.proveCancel(record.txHash)
    expect(result).toEqual({ skipped: "already-mined" })
    // No prove was kicked off.
    expect(build.proveTxCallCount()).toBe(0)
    expect(build.stubNode.sendTx).not.toHaveBeenCalled()
  })

  it("proceeds to prove when receipt is undefined", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    const record = await seedRecord(build.store)
    const p = build.wallet.proveCancel(record.txHash)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    expect(build.proveTxCallCount()).toBe(1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).resolves.toMatchObject({ cancelTxHash: build.cancelTxHashStr })
  })

  it("proceeds to prove when receipt status is DROPPED (isMined returns false)", async () => {
    const build = buildStubWallet({
      getTxReceipt: async () => ({ isMined: () => false, status: "dropped" }),
    })
    const record = await seedRecord(build.store)
    const p = build.wallet.proveCancel(record.txHash)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    expect(build.proveTxCallCount()).toBe(1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).resolves.toMatchObject({ cancelTxHash: build.cancelTxHashStr })
  })

  it("proceeds to prove when getTxReceipt throws (RPC error / unknown-tx shape)", async () => {
    const build = buildStubWallet({
      getTxReceipt: async () => {
        throw new Error("tx not found in mempool")
      },
    })
    const record = await seedRecord(build.store)
    const p = build.wallet.proveCancel(record.txHash)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    expect(build.proveTxCallCount()).toBe(1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).resolves.toMatchObject({ cancelTxHash: build.cancelTxHashStr })
  })

  it("proceeds to prove when getTxReceipt throws a transient network error", async () => {
    const build = buildStubWallet({
      getTxReceipt: async () => {
        throw new Error("ECONNRESET")
      },
    })
    const record = await seedRecord(build.store)
    const p = build.wallet.proveCancel(record.txHash)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    expect(build.proveTxCallCount()).toBe(1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).resolves.toBeDefined()
  })
})

describe("ObsidionWallet.proveCancel — error paths", () => {
  it("rejects with NoPendingTxRecord when the store has no record", async () => {
    const build = buildStubWallet()
    await expect(
      build.wallet.proveCancel(
        "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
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

    // Concurrent proveCancel must throw `LocalProvingInFlight`.
    await expect(build.wallet.proveCancel(record.txHash)).rejects.toThrow(/LocalProvingInFlight/)

    // Drain the original sendTx so the test's afterEach has nothing pending.
    build.proveTxDeferreds[0]!.resolve(undefined)
    await p1
  })
})

describe("ObsidionWallet.proveCancel — fee bump", () => {
  it("multiplies original maxFeesPerGas by 2.5 in the bumped cancel request", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    // Original fees: feePerDaGas=100, feePerL2Gas=200.
    const record = await seedRecord(build.store, {
      feeOptions: {
        gasSettings: stubGasSettingsFallback({
          maxFeesPerGas: new GasFees(100n, 200n),
        }),
        walletFeePaymentMethod: undefined,
        accountFeePaymentMethodOptions: 0,
      } as any,
    })

    const p = build.wallet.proveCancel(record.txHash)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await p

    // The captured `txRequest.txContext.gasSettings` carries the bumped fees.
    const req = build.capturedRequests[0]
    expect(req).toBeDefined()
    const bumped = req.txContext.gasSettings.maxFeesPerGas
    // 100 * 2.5 = 250, 200 * 2.5 = 500 — `GasFees.mul` ceiling-rounds.
    expect(bumped.feePerDaGas).toBe(250n)
    expect(bumped.feePerL2Gas).toBe(500n)
  })
})

describe("ObsidionWallet.proveCancel — feeSetupCall plumbing (cancel-during-MINING regression)", () => {
  // Regression for the cancel-during-MINING bug: when the record is
  // decoded from encrypted storage, `feeOptions.walletFeePaymentMethod`
  // is undefined. Without `record.feeSetupCall`, `buildCancelTxRequest`
  // falls into `EMPTY_ENCODED_CALL` and the cancel circuit's
  // `handle_recovery_fee` → `AppPayload::execute_call` path asserts.
  // With it, the request must carry a non-empty fee-call HashedValues
  // entry (the args of the FPC fee setup call).
  it("uses persisted feeSetupCall to populate non-empty fee-call args when walletFeePaymentMethod is absent", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    const fpcAddress = AztecAddress.fromBigIntUnsafe(0xfeec0den)
    const persistedFeeCall = FunctionCall.from({
      name: "fee_entrypoint_private",
      to: fpcAddress,
      selector: FunctionSelector.fromField(new Fr(0xabcdn)),
      type: FunctionType.PRIVATE,
      hideMsgSender: false,
      isStatic: false,
      args: [new Fr(0xfee1_1234n), new Fr(0x9876n)],
      returnTypes: [],
    })
    const record = await seedRecord(build.store, {
      feeOptions: {
        gasSettings: stubGasSettingsFallback({
          maxFeesPerGas: new GasFees(100n, 200n),
        }),
        walletFeePaymentMethod: undefined,
        accountFeePaymentMethodOptions: 0,
      } as any,
      feeSetupCall: persistedFeeCall,
    })

    const p = build.wallet.proveCancel(record.txHash)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await p

    const req = build.capturedRequests[0]
    expect(req).toBeDefined()
    // `argsOfCalls` lists `[feeCallHashedArgs, entrypointHashedArgs]`
    // when a fee call is present; otherwise just `[entrypointHashedArgs]`.
    // The snapshot path MUST produce the 2-entry shape with non-zero
    // fee-call args hash.
    expect(req.argsOfCalls.length).toBe(2)
    const feeCallHashed = req.argsOfCalls[0]
    expect(feeCallHashed).toBeDefined()
    expect(feeCallHashed.values.length).toBeGreaterThan(0)
    expect(feeCallHashed.hash.toString()).not.toBe(Fr.ZERO.toString())
  })

  it("falls back to EMPTY_ENCODED_CALL when both walletFeePaymentMethod and feeSetupCall are absent", async () => {
    const build = buildStubWallet({ getTxReceipt: async () => undefined })
    const record = await seedRecord(build.store, {
      feeOptions: {
        gasSettings: stubGasSettingsFallback({
          maxFeesPerGas: new GasFees(100n, 200n),
        }),
        walletFeePaymentMethod: undefined,
        accountFeePaymentMethodOptions: 0,
      } as any,
      // feeSetupCall intentionally undefined (legacy/stub records).
    })

    const p = build.wallet.proveCancel(record.txHash)
    await settleUntil(() => build.proveTxDeferreds.length === 1)
    build.proveTxDeferreds[0]!.resolve(undefined)
    await p

    const req = build.capturedRequests[0]
    expect(req).toBeDefined()
    // No extra fee-call HashedValues — only the entrypoint args.
    expect(req.argsOfCalls.length).toBe(1)
  })
})
