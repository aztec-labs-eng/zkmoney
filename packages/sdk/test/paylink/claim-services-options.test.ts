/**
 * Unit tests for the per-flavor paylink claim services.
 *
 * Verifies that each leaf's `claimPayment` merges caller-supplied
 * `operationId` and `kind` into the `sendOptions` object passed to
 * `ServiceBase.sendAndWait` — which is the object spread into
 * `interaction.send(...)` and ultimately reaches `wallet.sendTx`'s opts.
 *
 * Strategy: instantiate each service with a minimal stub wallet/sender,
 * spy on the instance's `sendAndWait` to capture the third arg, and assert
 * the captured `sendOptions` shape.
 *
 * Per-flavor leaves intentionally do NOT consume `options.isCancelled` —
 * that gate lives in the router (`PaylinkService.claimPaylink`). This
 * suite therefore asserts only the spread plumbing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { PaylinkDirectClaimService } from "../../src/services/paylink/claimServices/PaylinkDirectClaimService.js"
import { PaylinkEmailClaimService } from "../../src/services/paylink/claimServices/PaylinkEmailClaimService.js"
import { PaylinkZKPNameClaimService } from "../../src/services/paylink/claimServices/PaylinkZKPNameClaimService.js"
import type { ClaimSubmitContext } from "../../src/services/paylink/types.js"
import type { TokenService } from "../../src/services/TokenService.js"
import type { TeeSigner } from "@oxide/tee/types.js"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"

// Typecheck-only stub for the per-claim submit context. After U5, leaves
// receive a `ClaimSubmitContext` (the router-prepared bag) as the 4th
// positional arg. Runtime tests are not in scope here — the spy replaces
// `sendAndWait` upstream of dispatch. Note that `preparePaylinkClaimSubmit`
// runs BEFORE `sendAndWait` and uses `submitContext.tokenService` /
// `submitContext.paylinkInstance`, so the runtime-success path of this
// test would require a richer stub; the typecheck path needs only fields
// shaped like the type.
const TEE_CTX_STUB: ClaimSubmitContext = {
  tokenService: undefined as unknown as TokenService,
  teeSigner: undefined as unknown as TeeSigner,
  paylinkSecret: Fr.fromString("0x0"),
  paylinkInstance: undefined as unknown as ContractInstanceWithAddress,
  depositTxHash: new TxHash(Fr.fromString("0x0")),
}

function makeStubWallet(): any {
  return {
    getDefaultSendOptions: vi.fn(async () => ({})),
  }
}

function makeStubSender(): any {
  const addr = AztecAddress.fromBigInt(11n)
  return {
    getAddress: () => addr,
  }
}

function makeStubRecipient(): any {
  const addr = AztecAddress.fromBigInt(22n)
  return {
    getAddress: () => addr,
  }
}

function makeStubContract(): any {
  return {
    address: AztecAddress.fromBigInt(33n),
    methods: {
      claim: () => ({ /* stub interaction — never invoked because sendAndWait is spied */ }),
    },
  }
}

/**
 * Install a spy on the instance's `sendAndWait` that records the third arg
 * (the options object containing the merged `sendOptions`) and returns a
 * deterministic stub. Returns the captured-calls array for later assertion.
 */
function spySendAndWait(service: any): Array<any> {
  const calls: Array<any> = []
  service.sendAndWait = vi.fn((_initFn: any, _buildResult: any, opts: any) => {
    calls.push(opts)
    return {
      txPromise: Promise.resolve({ txHash: "0xstub", receipt: {} }),
      txHash: Promise.resolve("0xstub"),
    }
  })
  return calls
}

describe("PaylinkDirectClaimService.claimPayment — sendOptions spread", () => {
  let wallet: any
  let sender: any
  let recipient: any
  let contract: any
  let service: PaylinkDirectClaimService

  beforeEach(() => {
    wallet = makeStubWallet()
    sender = makeStubSender()
    recipient = makeStubRecipient()
    contract = makeStubContract()
    service = new PaylinkDirectClaimService(wallet, sender)
  })

  it("forwards operationId and kind onto sendOptions when caller passes them", async () => {
    const calls = spySendAndWait(service)
    await service.claimPayment(contract, undefined, recipient, TEE_CTX_STUB, {
      operationId: "op-direct-1",
      kind: "paylink-claim",
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].sendOptions.operationId).toBe("op-direct-1")
    expect(calls[0].sendOptions.kind).toBe("paylink-claim")
  })

  it("omits operationId / kind when caller does not pass them (back-compat)", async () => {
    const calls = spySendAndWait(service)
    await service.claimPayment(contract, undefined, recipient, TEE_CTX_STUB)
    expect(calls).toHaveLength(1)
    expect("operationId" in calls[0].sendOptions).toBe(false)
    expect("kind" in calls[0].sendOptions).toBe(false)
  })

  it("preserves from = recipient.getAddress() and additionalScopes = [contract.address]", async () => {
    const calls = spySendAndWait(service)
    await service.claimPayment(contract, undefined, recipient, TEE_CTX_STUB, {
      operationId: "op-direct-2",
      kind: "paylink-claim",
    })
    expect(calls[0].sendOptions.from).toEqual(recipient.getAddress())
    expect(calls[0].sendOptions.additionalScopes).toEqual([contract.address])
  })
})

describe("PaylinkEmailClaimService.claimPayment — sendOptions spread", () => {
  let wallet: any
  let sender: any
  let recipient: any
  let contract: any
  let service: PaylinkEmailClaimService

  // Build the proof shape the email leaf destructures: zkProof.{vkey,proof,public_inputs[6]}.
  // Each public_input is fed to `Fr.fromHexString` — provide minimal valid hex strings.
  function makeStubProof(): any {
    const pi = Array.from({ length: 6 }, (_, i) => `0x${(i + 1).toString(16).padStart(2, "0")}`)
    return {
      zkProof: {
        vkey: "0x01",
        proof: ["0x02"],
        public_inputs: pi,
      },
    }
  }

  beforeEach(() => {
    wallet = makeStubWallet()
    sender = makeStubSender()
    recipient = makeStubRecipient()
    contract = {
      address: AztecAddress.fromBigInt(44n),
      methods: {
        claim: (..._args: unknown[]) => ({}),
      },
    }
    service = new PaylinkEmailClaimService(wallet, sender)
  })

  it("forwards operationId and kind onto sendOptions when caller passes them", async () => {
    const calls = spySendAndWait(service)
    await service.claimPayment(contract, makeStubProof(), recipient, TEE_CTX_STUB, {
      operationId: "op-email-1",
      kind: "paylink-claim",
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].sendOptions.operationId).toBe("op-email-1")
    expect(calls[0].sendOptions.kind).toBe("paylink-claim")
  })

  it("omits operationId / kind when caller does not pass them (back-compat)", async () => {
    const calls = spySendAndWait(service)
    await service.claimPayment(contract, makeStubProof(), recipient, TEE_CTX_STUB)
    expect(calls).toHaveLength(1)
    expect("operationId" in calls[0].sendOptions).toBe(false)
    expect("kind" in calls[0].sendOptions).toBe(false)
  })
})

describe("PaylinkZKPNameClaimService.claimPayment — sendOptions spread", () => {
  let wallet: any
  let sender: any
  let recipient: any
  let contract: any
  let service: PaylinkZKPNameClaimService

  beforeEach(() => {
    wallet = makeStubWallet()
    sender = makeStubSender()
    recipient = makeStubRecipient()
    contract = {
      address: AztecAddress.fromBigInt(55n),
      methods: {
        claim: (..._args: unknown[]) => ({}),
      },
    }
    service = new PaylinkZKPNameClaimService(wallet, sender)
  })

  it("forwards operationId and kind onto sendOptions when caller passes them", async () => {
    const calls = spySendAndWait(service)
    await service.claimPayment(contract, {} as any, recipient, TEE_CTX_STUB, {
      operationId: "op-zk-1",
      kind: "paylink-claim",
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].sendOptions.operationId).toBe("op-zk-1")
    expect(calls[0].sendOptions.kind).toBe("paylink-claim")
  })

  it("omits operationId / kind when caller does not pass them (back-compat)", async () => {
    const calls = spySendAndWait(service)
    await service.claimPayment(contract, {} as any, recipient, TEE_CTX_STUB)
    expect(calls).toHaveLength(1)
    expect("operationId" in calls[0].sendOptions).toBe(false)
    expect("kind" in calls[0].sendOptions).toBe(false)
  })
})
