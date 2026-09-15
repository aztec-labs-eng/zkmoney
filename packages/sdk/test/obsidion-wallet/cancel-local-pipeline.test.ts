/**
 * Local-pipeline abort tests for `ObsidionWallet.sendTx`.
 *
 * Mock PXE / mock node, no sandbox. The mock `proveTx` resolves on a controllable trigger so a
 * cancel can land at a known seam and the resulting state can be observed.
 */
import { Fr } from "@aztec/foundation/curves/bn254"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { stubNodeInfo } from "../utils/obsidionWalletStubs.js"
import { stubSimulateTx } from "../utils/stubSimulateTx.js"

import { InMemoryPendingTxStore, type IPendingTxStore } from "../../src/obsidion/pending/index.js"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import {
  cancelOperation,
  currentOperation,
  operationStatus,
  resetOperationsForTests,
  startOperation,
  subscribeOperationStatus,
} from "../../src/obsidion/cancel/operation.js"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"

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
  store: IPendingTxStore
  txHash: string
}

function buildStubWallet(opts?: { txHash?: string; pendingTxStore?: IPendingTxStore }): StubBuild {
  const txHash = opts?.txHash ?? "0x" + "ab".repeat(32)
  const proveTxDeferreds: ReturnType<typeof deferred<any>>[] = []

  const stubTx = { getTxHash: () => ({ toString: () => txHash }) }
  const stubProvenTx = {
    getOffchainEffects: () => [],
    publicInputs: {
      gasUsed: Gas.empty(),
      constants: { anchorBlockHeader: { globalVariables: { timestamp: 0 } } },
    },
    toTx: async () => stubTx,
  }

  const stubPxe: any = {
    sync: vi.fn(async () => {}),
    proveTx: vi.fn(async () => {
      const d = deferred<any>()
      proveTxDeferreds.push(d)
      return await d.promise.then((v) => v ?? stubProvenTx)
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
  ;(wallet as any).log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

  return { wallet, stubPxe, stubNode, proveTxDeferreds, store, txHash }
}

const payload = () => new ExecutionPayload([], [], [], [])

beforeEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
  resetOperationsForTests()
})
afterEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
  resetOperationsForTests()
})

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("ObsidionWallet.sendTx — operation lifetime", () => {
  it("opens its own operation when none is live and ends it on return", async () => {
    const { wallet, stubNode, store, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    expect(currentOperation()).toBeDefined()
    proveTxDeferreds[0]!.resolve(undefined)
    await p
    expect(stubNode.sendTx).toHaveBeenCalledTimes(1)
    expect((await store.list()).length).toBe(1)
    expect(currentOperation()).toBeUndefined()
  })

  it("joins the live operation by id and leaves it live after returning", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const op = startOperation("send")
    const seen: string[] = []
    provingProgress.on("stage-start", (e: { operationId?: string }) => {
      if (e.operationId) seen.push(e.operationId)
    })
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT, operationId: op.operationId } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await p
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((id) => id === op.operationId)).toBe(true)
    expect(currentOperation()).toBe(op.context)
    expect(op.context.submitStarted).toBe(true)
  })

  it("refuses an id-less send while an operation is live, before the entry sync", async () => {
    const { wallet, stubPxe } = buildStubWallet()
    const from = await AztecAddress.random()
    const op = startOperation("send")
    await expect(wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)).rejects.toMatchObject({
      name: "LocalProvingInFlight",
    })
    expect(stubPxe.sync).not.toHaveBeenCalled()
    expect(currentOperation()).toBe(op.context)
    expect(op.context.abortController.signal.aborted).toBe(false)
  })

  it("refuses a send naming a different operation", async () => {
    const { wallet, stubPxe } = buildStubWallet()
    const from = await AztecAddress.random()
    startOperation("send", "op-a")
    await expect(
      wallet.sendTx(payload(), { from, wait: NO_WAIT, operationId: "op-b" } as any),
    ).rejects.toMatchObject({ name: "LocalProvingInFlight" })
    expect(stubPxe.sync).not.toHaveBeenCalled()
    expect(currentOperation()?.operationId).toBe("op-a")
  })

  it("sets submittedTxHash on the context once the node accepted the tx", async () => {
    const { wallet, proveTxDeferreds, txHash } = buildStubWallet()
    const from = await AztecAddress.random()
    const op = startOperation("send")
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT, operationId: op.operationId } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    expect(op.context.submittedTxHash).toBeUndefined()
    proveTxDeferreds[0]!.resolve(undefined)
    await p
    expect(op.context.submittedTxHash).toBe(txHash)
  })

  it("leaves submittedTxHash unset and rethrows when the node rejects the tx", async () => {
    const { wallet, stubNode, proveTxDeferreds } = buildStubWallet()
    stubNode.sendTx = vi.fn(async () => {
      throw new Error("Existing nullifier")
    })
    const from = await AztecAddress.random()
    const op = startOperation("send")
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT, operationId: op.operationId } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).rejects.toThrow(/Existing nullifier/)
    expect(op.context.submittedTxHash).toBeUndefined()
    expect(op.context.submitStarted).toBe(true)
  })

  it("tells status subscribers it is sending before the node call", async () => {
    const { wallet, stubNode, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const op = startOperation("send", "op-a")
    const phases: string[] = []
    subscribeOperationStatus(() => phases.push(operationStatus("op-a").phase))
    let atNodeCall: string[] = []
    stubNode.sendTx = vi.fn(async () => {
      atNodeCall = [...phases]
    })
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT, operationId: op.operationId } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await p
    expect(atNodeCall).toEqual(["sending"])
  })

  it("awaits the before-send write with the tx hash once sending, before the node call", async () => {
    const { wallet, stubNode, proveTxDeferreds, txHash } = buildStubWallet()
    const from = await AztecAddress.random()
    const op = startOperation("send", "op-a")
    const write = deferred<void>()
    const order: string[] = []
    op.beforeSend(async (hash) => {
      order.push(`write:${hash}:${operationStatus("op-a").phase}`)
      await write.promise
    })
    provingProgress.on("stage-start", (e: { stage: string }) => {
      if (e.stage === ProvingStage.Mining) order.push("mining")
    })
    stubNode.sendTx = vi.fn(async () => {
      order.push("node")
    })
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT, operationId: op.operationId } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await settleUntil(() => order.length === 1, 200)
    expect(order).toEqual([`write:${txHash}:sending`])
    expect(cancelOperation("op-a")).toBe("too-late")

    write.resolve()
    await p
    expect(order).toEqual([`write:${txHash}:sending`, "mining", "node"])
  })

  it("sends nothing when the before-send write throws", async () => {
    const { wallet, stubNode, proveTxDeferreds, store } = buildStubWallet()
    const from = await AztecAddress.random()
    const op = startOperation("send")
    op.beforeSend(async () => {
      throw new Error("disk full")
    })
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT, operationId: op.operationId } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)

    await expect(p).rejects.toThrow("disk full")
    expect(stubNode.sendTx).not.toHaveBeenCalled()
    expect(op.context.submittedTxHash).toBeUndefined()
    expect(await store.list()).toEqual([])
  })
})

describe("ObsidionWallet.sendTx — cancel", () => {
  it("cancel before prove rejects with AbortError and never submits", async () => {
    const { wallet, stubNode, store } = buildStubWallet()
    const from = await AztecAddress.random()
    let fired = false
    provingProgress.on("stage-start", () => {
      if (fired) return
      fired = true
      expect(cancelOperation(currentOperation()!.operationId)).toBe("aborted")
    })
    await expect(wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)).rejects.toThrow(
      /AbortError/,
    )
    expect(stubNode.sendTx).not.toHaveBeenCalled()
    expect((await store.list()).length).toBe(0)
    expect(currentOperation()).toBeUndefined()
  })

  it("cancel during prove lands at the post-prove seam", async () => {
    const { wallet, stubNode, store, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    expect(cancelOperation(currentOperation()!.operationId)).toBe("aborted")
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).rejects.toThrow(/AbortError/)
    expect(stubNode.sendTx).not.toHaveBeenCalled()
    expect((await store.list()).length).toBe(0)
  })

  it("cancel during node.sendTx answers too-late and the record persists", async () => {
    const { wallet, store, proveTxDeferreds, stubNode } = buildStubWallet()
    const from = await AztecAddress.random()
    let outcome: string | undefined
    stubNode.sendTx = vi.fn(async () => {
      outcome = cancelOperation(currentOperation()!.operationId)
    })
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p).resolves.toBeDefined()
    expect(outcome).toBe("too-late")
    expect((await store.list()).length).toBe(1)
  })

  it("cancel while parked on a never-settled confirm gate releases everything", async () => {
    const { wallet, stubNode, stubPxe, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const gate = deferred<void>()
    const p = wallet.sendTx(payload(), { from, wait: NO_WAIT, confirmGate: gate.promise } as any)
    await settleUntil(() => stubPxe.sync.mock.calls.length === 1)
    await settleUntil(() => currentOperation() !== undefined)
    // Let the prelude reach the gate before cancelling.
    for (let i = 0; i < 50; i++) await Promise.resolve()
    expect(cancelOperation(currentOperation()!.operationId)).toBe("aborted")
    await expect(p).rejects.toMatchObject({ name: "AbortError" })
    expect(stubNode.sendTx).not.toHaveBeenCalled()
    expect(proveTxDeferreds.length).toBe(0)
    expect(currentOperation()).toBeUndefined()
    // The next send starts cleanly without the test clearing anything.
    const p2 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
  })

  it("an already-aborted operation rejects at the confirm gate without waiting", async () => {
    const { wallet, stubNode } = buildStubWallet()
    const from = await AztecAddress.random()
    const op = startOperation("send")
    const gate = new Promise<void>(() => {})
    const p = wallet.sendTx(payload(), {
      from,
      wait: NO_WAIT,
      operationId: op.operationId,
      confirmGate: gate,
    } as any)
    cancelOperation(op.operationId)
    await expect(p).rejects.toMatchObject({ name: "AbortError" })
    expect(stubNode.sendTx).not.toHaveBeenCalled()
  })
})

describe("ObsidionWallet.sendTx — cleanup", () => {
  it("second send while the first proves throws LocalProvingInFlight", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p1 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    await expect(wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)).rejects.toMatchObject({
      name: "LocalProvingInFlight",
    })
    proveTxDeferreds[0]!.resolve(undefined)
    await p1
  })

  it("second send during the first's entry sync throws LocalProvingInFlight without syncing", async () => {
    const { wallet, stubPxe, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const sync = deferred<void>()
    stubPxe.sync.mockImplementationOnce(() => sync.promise)
    const p1 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => stubPxe.sync.mock.calls.length === 1)
    await expect(wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)).rejects.toMatchObject({
      name: "LocalProvingInFlight",
    })
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    sync.resolve()
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p1).resolves.toBeDefined()
  })

  it("entry-sync rejection releases the pin and the operation; the next send succeeds", async () => {
    const { wallet, stubPxe, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    stubPxe.sync.mockImplementationOnce(async () => {
      throw new Error("sync down")
    })
    await expect(wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)).rejects.toThrow(
      /sync down/,
    )
    expect(currentOperation()).toBeUndefined()
    const p2 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
  })

  it("a prove failure ends the wallet's own operation; the next send starts fresh", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const p1 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.reject(new Error("circuit failed"))
    await expect(p1).rejects.toThrow(/circuit failed/)
    expect(currentOperation()).toBeUndefined()
    const p2 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length >= 2)
    proveTxDeferreds[1]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
  })

  it("a prove failure inside a joined operation leaves that operation live", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    const op = startOperation("send")
    const p1 = wallet.sendTx(payload(), { from, wait: NO_WAIT, operationId: op.operationId } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.reject(new Error("circuit failed"))
    await expect(p1).rejects.toThrow(/circuit failed/)
    expect(currentOperation()).toBe(op.context)
  })

  it("a change listener that throws only on clear does not leak the pin", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    provingProgress.on("operation-context-change", (ev: { context: unknown }) => {
      if (ev.context === undefined) throw new Error("clear-bomb")
    })
    const p1 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p1).resolves.toBeDefined()
    expect(currentOperation()).toBeUndefined()
    const p2 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 2)
    proveTxDeferreds[1]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
  })

  it("a change listener that throws on register releases the pin; the next send succeeds", async () => {
    const { wallet, proveTxDeferreds } = buildStubWallet()
    const from = await AztecAddress.random()
    let bombed = false
    provingProgress.on("operation-context-change", (ev: { context: unknown }) => {
      if (ev.context !== undefined && !bombed) {
        bombed = true
        throw new Error("register-bomb")
      }
    })
    await expect(wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)).rejects.toThrow(
      /register-bomb/,
    )
    expect(currentOperation()).toBeUndefined()
    const p2 = wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => proveTxDeferreds.length === 1)
    proveTxDeferreds[0]!.resolve(undefined)
    await expect(p2).resolves.toBeDefined()
  })

  it("two wallets: B is refused while A is parked in its entry sync, and A completes", async () => {
    const a = buildStubWallet()
    const b = buildStubWallet({ txHash: "0x" + "cd".repeat(32) })
    const from = await AztecAddress.random()
    const sync = deferred<void>()
    a.stubPxe.sync.mockImplementationOnce(() => sync.promise)
    const pa = a.wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => a.stubPxe.sync.mock.calls.length === 1)
    const live = currentOperation()
    expect(live).toBeDefined()
    await expect(b.wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)).rejects.toMatchObject({
      name: "LocalProvingInFlight",
    })
    expect(currentOperation()).toBe(live)
    expect(live!.abortController.signal.aborted).toBe(false)
    sync.resolve()
    await settleUntil(() => a.proveTxDeferreds.length === 1)
    a.proveTxDeferreds[0]!.resolve(undefined)
    await expect(pa).resolves.toBeDefined()
    expect(currentOperation()).toBeUndefined()
  })

  it("two wallets: B is refused while A's caller still holds the operation after the send", async () => {
    const a = buildStubWallet()
    const b = buildStubWallet({ txHash: "0x" + "cd".repeat(32) })
    const from = await AztecAddress.random()
    const op = startOperation("send")
    const pa = a.wallet.sendTx(payload(), {
      from,
      wait: NO_WAIT,
      operationId: op.operationId,
    } as any)
    await settleUntil(() => a.proveTxDeferreds.length === 1)
    a.proveTxDeferreds[0]!.resolve(undefined)
    await pa
    await expect(b.wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)).rejects.toMatchObject({
      name: "LocalProvingInFlight",
    })
    op.end()
    const pb = b.wallet.sendTx(payload(), { from, wait: NO_WAIT } as any)
    await settleUntil(() => b.proveTxDeferreds.length === 1)
    b.proveTxDeferreds[0]!.resolve(undefined)
    await expect(pb).resolves.toBeDefined()
  })
})
