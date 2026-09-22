/**
 * Cancel guard at the passkey-sign boundary.
 *
 * The passkey fires via `authProvider.createAuthWit` inside
 * `ObsidionAccountEntrypoint.createTxExecutionRequest`, AFTER the confirm gate
 * resolves but before the proving-scope `AbortController` is registered. An
 * off-chain cancel landing in that window used to still pop the OS sheet. The
 * fix threads an `isCancelled` predicate down to a guard placed immediately
 * before the sign.
 *
 * Two levels of coverage:
 *   1. Guard: a real `ObsidionAccountEntrypoint` runs its full pre-sign hashing
 *      for real, then the guard throws the MARKED pre-dispatch AbortError before
 *      `createAuthWit` when `isCancelled()` is true (and reaches the sign when
 *      it is false / undefined). A spy `createAuthWit` that throws a sentinel
 *      stands in for the sign, so no valid witness/request is needed.
 *   2. Threading: `wallet.sendTx({ isCancelled })` forwards the predicate into
 *      the `executionOptions` that reach the account's `createTxExecutionRequest`
 *      (where the guard reads it). The account is stubbed here, so this asserts
 *      the plumbing, not the guard.
 */
import { Fr } from "@aztec/foundation/curves/bn254"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { Gas, GasFees } from "@aztec/stdlib/gas"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { stubGasSettingsFallback, stubNodeInfo } from "../utils/obsidionWalletStubs.js"
import { stubSimulateTx } from "../utils/stubSimulateTx.js"
import { InMemoryPendingTxStore, type IPendingTxStore } from "../../src/obsidion/pending/index.js"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { ObsidionAccountEntrypoint } from "../../src/obsidion/alpha/account/ObsidionAccountEntrypoint.js"
import { isPaylinkPreDispatchAbortError } from "../../src/obsidion/cancel/abort.js"
import { provingProgress } from "@obsidion/proving-progress"

// ─── Guard (real entrypoint) ─────────────────────────────────────────────────

describe("ObsidionAccountEntrypoint — pre-sign cancel guard", () => {
  const SIGN_REACHED = "SIGN_REACHED"

  // A spy that throws a sentinel when the sign is reached. If `createAuthWit`
  // is called, the method rejects with SIGN_REACHED; if the guard fires first,
  // it is never called and the method rejects with the marked AbortError.
  function makeEntrypoint() {
    const createAuthWit = vi.fn(async () => {
      throw new Error(SIGN_REACHED)
    })
    const authProvider = { createAuthWit } as any
    const entrypoint = new ObsidionAccountEntrypoint(
      AztecAddress.fromBigIntUnsafe(0x1234n),
      authProvider,
    )
    return { entrypoint, createAuthWit }
  }

  const chainInfo = { chainId: new Fr(31337), version: new Fr(1) }

  const gasSettings = stubGasSettingsFallback({ maxFeesPerGas: new GasFees(100n, 200n) })
  const baseOptions = {
    cancellable: true,
    txNonce: new Fr(0x1234n),
    feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
  }
  // Empty payload: no intents → the else branch runs the real entrypoint
  // hashing (EncodedAppEntrypointCalls, HashedValues.fromArgs, poseidon2) before
  // the guard. Reaching the guard therefore proves it sits AFTER the hashing.
  const emptyExec = () => new ExecutionPayload([], [], [], [])

  it("throws the marked pre-dispatch AbortError and never signs when isCancelled() is true", async () => {
    const { entrypoint, createAuthWit } = makeEntrypoint()
    let err: unknown
    try {
      await entrypoint.createTxExecutionRequest(emptyExec(), gasSettings, chainInfo, {
        ...baseOptions,
        isCancelled: () => true,
      })
    } catch (e) {
      err = e
    }
    expect(err).toBeDefined()
    expect(isPaylinkPreDispatchAbortError(err)).toBe(true)
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  it("reaches the sign when isCancelled() is false", async () => {
    const { entrypoint, createAuthWit } = makeEntrypoint()
    await expect(
      entrypoint.createTxExecutionRequest(emptyExec(), gasSettings, chainInfo, {
        ...baseOptions,
        isCancelled: () => false,
      }),
    ).rejects.toThrow(SIGN_REACHED)
    expect(createAuthWit).toHaveBeenCalledTimes(1)
  })

  it("is inert (reaches the sign) when isCancelled is absent — setup / cancel callers", async () => {
    const { entrypoint, createAuthWit } = makeEntrypoint()
    await expect(
      entrypoint.createTxExecutionRequest(emptyExec(), gasSettings, chainInfo, { ...baseOptions }),
    ).rejects.toThrow(SIGN_REACHED)
    expect(createAuthWit).toHaveBeenCalledTimes(1)
  })
})

// ─── Threading (stub account) ────────────────────────────────────────────────

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function settleUntil(predicate: () => boolean, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe("ObsidionWallet.sendTx — isCancelled threading", () => {
  let store: IPendingTxStore
  let capturedExecutionOptions: any[]
  let proveTxDeferreds: ReturnType<typeof deferred<any>>[]
  let wallet: ObsidionWallet

  beforeEach(() => {
    provingProgress.removeAllListeners()
    provingProgress.clearOperationContext()
    capturedExecutionOptions = []
    proveTxDeferreds = []

    const stubTx = { getTxHash: () => ({ toString: () => "0x" + "ab".repeat(32) }) }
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
      sync: vi.fn(async () => {}),
      proveTx: vi.fn(async () => {
        const d = deferred<any>()
        proveTxDeferreds.push(d)
        return await d.promise.then((v) => v ?? stubProvenTxResult)
      }),
    }
    const stubNode: any = {
      sendTx: vi.fn(async () => {}),
      getTxEffect: vi.fn(async () => undefined),
      getTxReceipt: vi.fn(async () => undefined),
      getNodeInfo: vi.fn(async () => stubNodeInfo()),
      getCurrentMinFees: vi.fn(async () => ({ mul: () => ({ mul: () => ({}) }) })),
      getBlockHeader: vi.fn(async () => ({})),
      getL1ContractAddresses: vi.fn(async () => ({ rollupAddress: "0x0" })),
    }
    store = new InMemoryPendingTxStore()
    wallet = new ObsidionWallet(stubPxe, stubNode, { pendingTxStore: store })
    ;(wallet as any).getChainInfo = vi.fn(async () => ({ chainId: new Fr(31337), version: new Fr(1) }))
    ;(wallet as any).aztecNode = stubNode
    ;(wallet as any).log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
    ;(wallet as any).completeFeeOptions = vi.fn(async () => ({
      gasSettings: stubGasSettingsFallback(),
      walletFeePaymentMethod: undefined,
      accountFeePaymentMethodOptions: 0,
    }))
    ;(wallet as any).simulateTxAssumingSynced = stubSimulateTx
    ;(wallet as any).getAccountFromAddress = vi.fn(async () => ({
      createTxExecutionRequest: vi.fn(async (_p: any, _g: any, _c: any, executionOptions: any) => {
        capturedExecutionOptions.push(executionOptions)
        return { _stub: "txRequest" }
      }),
    }))
  })

  afterEach(() => {
    provingProgress.removeAllListeners()
    provingProgress.clearOperationContext()
  })

  it("forwards opts.isCancelled into the executionOptions that reach the account guard", async () => {
    const isCancelled = () => false
    const p = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from: AztecAddress.fromBigIntUnsafe(0x42n),
      isCancelled,
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await p

    expect(capturedExecutionOptions.length).toBe(1)
    expect(capturedExecutionOptions[0].isCancelled).toBe(isCancelled)
  })

  it("leaves executionOptions.isCancelled undefined when the caller wires none", async () => {
    const p = wallet.sendTx(new ExecutionPayload([], [], [], []), {
      from: AztecAddress.fromBigIntUnsafe(0x42n),
      wait: NO_WAIT,
    } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await p

    expect(capturedExecutionOptions.length).toBe(1)
    expect(capturedExecutionOptions[0].isCancelled).toBeUndefined()
  })
})
