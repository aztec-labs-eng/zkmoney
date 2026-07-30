/**
 * Unit tests for the PaylinkService cancel-orchestrator gates.
 *
 * - `claimPaylink` router: `isCancelled` returning `true` AFTER
 *   `reconstructPaylinkPublicKeys` + `reconstructPaylinkContract` and BEFORE
 *   leaf dispatch throws the MARKED `makePaylinkPreDispatchAbortError`, and the
 *   per-flavor leaf's `claimPayment` is NOT invoked.
 *
 * - `refundPaylink`: same gate AFTER reconstruct and BEFORE sendAndWait,
 *   plus the leaf-spread test (`kind: "paylink-refund"` lands on the
 *   merged `sendOptions`).
 *
 * - `prepareDepositSubmit` (helper used by `createPaylinkContract`):
 *   gate #1 (pre-buildTeeOperation) fires before any async setup work
 *   (fee resolution, resolver validation, sim + sign). The two-gate
 *   contract is documented in the helper's docstring.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import {
  assertNotCancelled,
  isPaylinkPreDispatchAbortError,
} from "../../src/obsidion/cancel/abort.js"
import { prepareDepositSubmit } from "../../src/services/paylink/paylinkDepositSubmit.js"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"

// Stub the claim/refund submit helper so the refund gate tests reach
// `sendAndWait` without driving real fee resolution / TEE prep. `importOriginal`
// preserves `buildOperationCall`, which `prepareDepositSubmit` (the deposit gate
// test below) still imports from this module.
vi.mock("../../src/services/paylink/paylinkClaimSubmit.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../src/services/paylink/paylinkClaimSubmit.js")
  >()
  return {
    ...actual,
    preparePaylinkClaimSubmit: vi.fn(async () => ({
      initFn: async () => ({ interaction: {}, sendOpts: {} }),
      buildResult: (x: unknown) => x,
      sendOptions: {},
    })),
  }
})

// Stub paylink key derivation — cancel-gate tests only care that
// `reconstructPaylinkContract` runs before `assertNotCancelled`, not real crypto.
vi.mock("../../src/services/paylink/paylinkKeys.js", async (importOriginal) => {
  const { Fr } = await import("@aztec/aztec.js/fields")
  const actual = await importOriginal<typeof import("../../src/services/paylink/paylinkKeys.js")>()
  return {
    ...actual,
    derivePaylinkKeys: vi.fn(async () => ({
      publicKeys: {} as any,
      secretKey: Fr.fromString("0x1"),
      taggingSecret: Fr.fromString("0x4"),
      taggingPublicKey: {} as any,
    })),
    reconstructPaylinkPublicKeys: vi.fn(async () => ({} as any)),
  }
})

function makeStubWallet(): any {
  return {
    getDefaultSendOptions: vi.fn(async () => ({})),
  }
}

function makeStubSender(): any {
  const addr = AztecAddress.fromBigIntUnsafe(11n)
  return {
    getAddress: () => addr,
  }
}

function makeStubContractInstance(): any {
  return {
    address: AztecAddress.fromBigIntUnsafe(33n),
    methods: {
      claim: () => ({}),
      refund_pre_claim: () => ({}),
      refund_post_claim: () => ({}),
    },
  }
}

function makeService(): {
  service: PaylinkService
  reconstructSpy: ReturnType<typeof vi.fn>
  prepareSpy: ReturnType<typeof vi.fn>
  contractInstance: any
} {
  const wallet = makeStubWallet()
  const sender = makeStubSender()
  // tokenService stub: claimPaylink and refundPaylink both reach through
  // `this.tokenService` for the TEE signer + token contract in U6. The
  // cancel-gate tests stub `sendAndWait` / `getClaimService`, so these
  // accessors are only exercised on the dispatch-through paths — undefined
  // returns are tolerated there because nothing downstream uses them in
  // these spy-based tests.
  const tokenService: any = {
    teeSigner: () => undefined,
    getTokenContract: async () => undefined,
  }
  const contractService: any = {}
  // PaylinkService.{claimPaylink,refundPaylink,createPaylinkContract} reach
  // for `this.getTeeSigner()` to build the `ClaimSubmitContext`. The
  // cancel-gate tests don't drive a real TEE batch (spied `sendAndWait`
  // short-circuits before initFn runs), so a present-but-undefined stub is
  // sufficient — the constructor's 7th arg wires it through ServiceBase.
  const teeSignerStub: any = {}
  const service = new PaylinkService(
    wallet,
    sender,
    tokenService,
    contractService,
    undefined,
    teeSignerStub,
  )
  const contractInstance = makeStubContractInstance()
  // `reconstructPaylinkContract` returns `{ contract, instance }` so the router
  // can derive the spend-metadata resolver from the instance. Mirror that shape;
  // instance fields aren't consumed by these tests but the destructure in the
  // production code requires the property to exist.
  const reconstructSpy = vi.fn(async () => ({
    contract: contractInstance,
    instance: {} as any,
  }))
  ;(service as any).reconstructPaylinkContract = reconstructSpy
  const prepareSpy = vi.fn(async (_t: unknown, _p: unknown) => ({}))
  ;(service as any).prepareClaimInputs = prepareSpy
  return { service, reconstructSpy, prepareSpy, contractInstance }
}

const sampleClaimParams = {
  secret: Fr.fromString("0x1"),
  initHash: Fr.fromString("0x2"),
  txHash: Fr.fromString("0x3").toString(),
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  amount: 1000n,
  ciphertext: [Fr.fromString("0xaa")],
  taggingPublicKey: {} as any,
}

describe("PaylinkService.claimPaylink — isCancelled gate", () => {
  let getClaimServiceSpy: any
  let leafClaimPayment: any

  beforeEach(() => {
    leafClaimPayment = vi.fn(async () => ({
      txPromise: Promise.resolve({ txHash: "0xstub", receipt: {} }),
      txHash: Promise.resolve("0xstub"),
    }))
    getClaimServiceSpy = { claimPayment: leafClaimPayment }
  })

  it("throws makePaylinkPreDispatchAbortError when isCancelled() returns true AFTER reconstruct", async () => {
    const { service, reconstructSpy } = makeService()
    ;(service as any).getClaimService = vi.fn(() => getClaimServiceSpy)

    let err: unknown
    try {
      await service.claimPaylink(DEFAULT_CONTRACTS.paylinkDirect, sampleClaimParams, {} as any, {
        isCancelled: () => true,
      })
    } catch (e) {
      err = e
    }

    expect(err).toBeInstanceOf(Error)
    expect((err as Error).name).toBe("AbortError")
    expect(isPaylinkPreDispatchAbortError(err)).toBe(true)
    // Gate runs AFTER reconstruct; the reconstruct call should still have happened.
    expect(reconstructSpy).toHaveBeenCalledTimes(1)
    // Leaf is NOT invoked.
    expect(leafClaimPayment).not.toHaveBeenCalled()
  })

  it("does NOT throw and dispatches to the leaf when isCancelled() returns false", async () => {
    const { service } = makeService()
    ;(service as any).getClaimService = vi.fn(() => getClaimServiceSpy)

    await service.claimPaylink(DEFAULT_CONTRACTS.paylinkDirect, sampleClaimParams, {} as any, {
      isCancelled: () => false,
    })
    expect(leafClaimPayment).toHaveBeenCalledTimes(1)
  })

  it("does NOT throw and dispatches to the leaf when options omits isCancelled (back-compat)", async () => {
    const { service } = makeService()
    ;(service as any).getClaimService = vi.fn(() => getClaimServiceSpy)

    await service.claimPaylink(DEFAULT_CONTRACTS.paylinkDirect, sampleClaimParams, {} as any)
    expect(leafClaimPayment).toHaveBeenCalledTimes(1)
  })

  it("forwards operationId + kind into the leaf's options arg", async () => {
    const { service } = makeService()
    ;(service as any).getClaimService = vi.fn(() => getClaimServiceSpy)

    await service.claimPaylink(DEFAULT_CONTRACTS.paylinkDirect, sampleClaimParams, {} as any, {
      operationId: "op-router-1",
      kind: "paylink-claim",
    })
    expect(leafClaimPayment).toHaveBeenCalledTimes(1)
    // 5-arg signature post-U5: (contractInstance, proof, recipient,
    // submitContext, options?). operationId / kind live on `options` at
    // index 4.
    const leafOpts = leafClaimPayment.mock.calls[0][4]
    expect(leafOpts.operationId).toBe("op-router-1")
    expect(leafOpts.kind).toBe("paylink-claim")
  })
})

describe("PaylinkService.refundPaylink — isCancelled gate + kind spread", () => {
  // Spy on `sendAndWait` to capture the merged sendOptions without driving
  // the real interaction.send / wallet pipeline.
  function spySendAndWait(service: any): Array<any> {
    const calls: Array<any> = []
    service.sendAndWait = vi.fn((_initFn: any, _buildResult: any, opts: any) => {
      calls.push(opts)
      return {
        txPromise: Promise.resolve({ txHash: "0xstub" }),
        txHash: Promise.resolve("0xstub"),
      }
    })
    return calls
  }

  const refundArgs = () =>
    [
      DEFAULT_CONTRACTS.paylinkDirect,
      Fr.fromString("0x1"),
      Fr.fromString("0x2"),
      Fr.fromString("0x4"), // taggingSecret
      new TxHash(Fr.fromString("0x3")),
      true, // gracePeriod
    ] as const

  it("throws makePaylinkPreDispatchAbortError when isCancelled() returns true AFTER reconstruct", async () => {
    const { service, reconstructSpy } = makeService()
    const sendCalls = spySendAndWait(service)

    let err: unknown
    try {
      await service.refundPaylink(...refundArgs(), {
        isCancelled: () => true,
      })
    } catch (e) {
      err = e
    }

    expect(err).toBeInstanceOf(Error)
    expect((err as Error).name).toBe("AbortError")
    expect(isPaylinkPreDispatchAbortError(err)).toBe(true)
    expect(reconstructSpy).toHaveBeenCalledTimes(1)
    // sendAndWait must NOT run.
    expect(sendCalls).toHaveLength(0)
  })

  it("forwards operationId + kind: 'paylink-refund' onto the sendAndWait opts when caller passes them", async () => {
    const { service } = makeService()
    const sendCalls = spySendAndWait(service)

    await service.refundPaylink(...refundArgs(), {
      operationId: "op-refund-1",
      kind: "paylink-refund",
    })

    // U5: `operationId` / `kind` live as siblings of `sendOptions` on the
    // `sendAndWait` opts (not nested inside `sendOptions`). `sendAndWait`
    // itself merges them into the wallet-bound `sendOptions` before
    // `.send()`. The previous shape duplicated them into both locations;
    // the spy now asserts on the outer-arg position.
    expect(sendCalls).toHaveLength(1)
    expect(sendCalls[0].operationId).toBe("op-refund-1")
    expect(sendCalls[0].kind).toBe("paylink-refund")
  })

  it("omits operationId / kind when caller does not pass them (back-compat)", async () => {
    const { service } = makeService()
    const sendCalls = spySendAndWait(service)

    await service.refundPaylink(...refundArgs())

    expect(sendCalls).toHaveLength(1)
    expect(sendCalls[0].operationId).toBeUndefined()
    expect(sendCalls[0].kind).toBeUndefined()
  })
})

describe("assertNotCancelled — behavioral contract", () => {
  it("no-ops when options is undefined", () => {
    expect(() => assertNotCancelled(undefined)).not.toThrow()
  })

  it("no-ops when options.isCancelled is undefined", () => {
    expect(() => assertNotCancelled({})).not.toThrow()
  })

  it("no-ops when predicate returns false", () => {
    expect(() => assertNotCancelled({ isCancelled: () => false })).not.toThrow()
  })

  it("throws MARKED AbortError when predicate returns true", () => {
    let caught: unknown
    try {
      assertNotCancelled({ isCancelled: () => true })
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe("AbortError")
    expect(isPaylinkPreDispatchAbortError(caught)).toBe(true)
  })

  it("no-ops when predicate returns truthy non-boolean (strict-equality-with-true contract)", () => {
    // 1, {}, "yes" are all truthy but not `true` — the strict `=== true`
    // check in assertNotCancelled means these do NOT trigger throw, even
    // though the inline gates' `if (truthy)` check would have.
    expect(() =>
      assertNotCancelled({ isCancelled: (() => 1) as unknown as () => boolean }),
    ).not.toThrow()
    expect(() =>
      assertNotCancelled({ isCancelled: (() => ({})) as unknown as () => boolean }),
    ).not.toThrow()
    expect(() =>
      assertNotCancelled({ isCancelled: (() => "yes") as unknown as () => boolean }),
    ).not.toThrow()
  })

  it("propagates predicate exception unmodified (no try/catch wrap)", () => {
    const inner = new Error("predicate-bomb")
    let caught: unknown
    try {
      assertNotCancelled({
        isCancelled: () => {
          throw inner
        },
      })
    } catch (e) {
      caught = e
    }
    expect(caught).toBe(inner)
    expect(isPaylinkPreDispatchAbortError(caught)).toBe(false)
  })
})

describe("prepareDepositSubmit — gate #1 (pre-buildTeeOperation)", () => {
  // Minimal stubs sufficient for gate #1 short-circuit. None of these should
  // be accessed when the gate fires — that's the whole point of the gate.
  function depositArgs(options?: { isCancelled?: () => boolean }): any {
    const tripwire = (label: string) => () => {
      throw new Error(`tripwire: ${label} accessed past gate #1`)
    }
    const wallet: any = {
      // If gate #1 fails to short-circuit, fee resolution would call this.
      getDefaultSendOptions: vi.fn(tripwire("wallet.getDefaultSendOptions")),
    }
    return {
      wallet,
      node: {} as any,
      sender: AztecAddress.fromBigIntUnsafe(11n),
      teeSigner: {} as any,
      tokenContract: {
        address: AztecAddress.fromBigIntUnsafe(22n),
        methods: { reset_randomness_index: tripwire("tokenContract.methods.reset_randomness_index") },
      } as any,
      depositInteraction: {} as any,
      paylinkInstance: { address: AztecAddress.fromBigIntUnsafe(33n) } as any,
      authwit: {} as any,
      options: { ...(options ?? {}), resolveSpendMetadata: async () => ({} as any) },
      _wallet: wallet,
    }
  }

  it("throws MARKED AbortError when isCancelled() returns true; does NOT touch wallet/tokenContract past the gate", async () => {
    const args = depositArgs({ isCancelled: () => true })

    let caught: unknown
    try {
      await prepareDepositSubmit(args)
    } catch (e) {
      caught = e
    }

    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe("AbortError")
    expect(isPaylinkPreDispatchAbortError(caught)).toBe(true)
    // Tripwires must NOT have been hit — gate #1 fires before any downstream work.
    expect(args._wallet.getDefaultSendOptions).not.toHaveBeenCalled()
  })

  it("does NOT throw an AbortError when isCancelled() returns false (back-compat for live deposits)", async () => {
    const args = depositArgs({ isCancelled: () => false })

    let caught: unknown
    try {
      await prepareDepositSubmit(args)
    } catch (e) {
      caught = e
    }

    // Gate #1 must NOT have fired — verified by NOT seeing the MARKED AbortError.
    // The helper will fail downstream when it tries to call `wallet.simulateTx`
    // / TEE-sign with stub inputs; that's expected (these are unit tests for
    // the cancel gate, not the full TEE pipeline). The important assertion is
    // that whatever error surfaces is NOT the MARKED pre-dispatch abort.
    expect(isPaylinkPreDispatchAbortError(caught)).toBe(false)
  })

  it("does NOT throw an AbortError when options omits isCancelled (back-compat)", async () => {
    const args = depositArgs(/* no isCancelled */)

    let caught: unknown
    try {
      await prepareDepositSubmit(args)
    } catch (e) {
      caught = e
    }

    expect(isPaylinkPreDispatchAbortError(caught)).toBe(false)
  })
})
