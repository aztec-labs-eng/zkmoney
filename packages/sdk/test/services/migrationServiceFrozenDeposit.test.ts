import { beforeEach, describe, expect, it, vi } from "vitest"

// The oxide helper does the real work (witnesses + Noir proof + TEE co-sig) and oxide's own e2e
// covers it. Our flavor's responsibility is the boundary: resolve the freeze archive, pass the
// injected inputs through verbatim, and submit from service state.

vi.mock("@oxide/oxide-client/frozen_deposit.js", () => ({
  buildFrozenDepositRefundProof: vi.fn(),
}))

vi.mock("@oxide/oxide-client/archive_ref.js", () => ({
  resolveArchive: vi.fn(),
}))

vi.mock("@oxide/oxide-lib/deposit_message_hashing.js", () => ({
  computeDepositMessageHash: vi.fn(() => ({ toString: () => "0xmsghash" })),
  computeSiloedDepositMessageNullifier: vi.fn(async () => ({ toString: () => "0xclaimnull" })),
}))

import { Fr } from "@aztec/aztec.js/fields"
import { buildFrozenDepositRefundProof } from "@oxide/oxide-client/frozen_deposit.js"
import { resolveArchive } from "@oxide/oxide-client/archive_ref.js"
import { MigrationService } from "../../src/services/MigrationService.js"
import { DepositExitError } from "../../src/services/DepositExitError.js"

const FAKE_ARCHIVE = {
  root: new Fr(42n),
  checkpointEndBlock: { hash: async () => "0xanchor" },
} as any
const FAKE_PROOF = Buffer.from("proof")

function makeFinalization() {
  return {
    siloedNullifier: new Fr(123n),
    signature: { toString: () => "0xsig" },
    // Decoy: a submitter must never take the recipient from proof output.
    l1Recipient: { toString: () => "0xdecoy" },
  }
}

function makeService() {
  const portal = {
    address: { toString: () => "0xportal" },
    getFreezeArchive: vi.fn(async () => new Fr(42n)),
    freeze: vi.fn(),
    refundFrozenDeposit: vi.fn(async () => ({})),
    getL2Portal: vi.fn(async () => ({ toString: () => "0xl2portal" })),
    getRollupVersion: vi.fn(async () => 1n),
    getChainId: vi.fn(() => 31337),
  }
  // Present witness = the claim nullifier really is in the frozen tree.
  const node = { getNullifierMembershipWitness: vi.fn(async () => ({ index: 1n })) }
  const service = new MigrationService({
    node: node as any,
    token: { address: { toString: () => "0xtoken" } as any, methods: {} },
    exit: {
      portal: portal as any,
      teeSigner: { fake: "signer" } as any,
      owner: { toString: () => "0xowner" } as any,
      resolveSpendMetadata: vi.fn() as any,
    },
  })
  return { service, portal, node }
}

function depositArgs(overrides: Record<string, unknown> = {}) {
  return {
    l1Recipient: { toString: () => "0xrecipient" } as any,
    amount: 700n,
    sharedSecretSalt: new Fr(1n),
    l2Recipient: { toString: () => "0xl2recipient" } as any,
    l2RecipientAddressPreimage: { fake: "preimage" } as any,
    l2RecipientMasterFallbackSecretKey: { fake: "tsk" } as any,
    l2RecipientMasterNullifierHidingKey: { fake: "nsk" } as any,
    messageKey: new Fr(2n),
    messageLeafIndex: 5n,
    ...overrides,
  }
}

describe("MigrationService.exitFrozenDeposit", () => {
  beforeEach(() => {
    vi.mocked(buildFrozenDepositRefundProof).mockReset()
    vi.mocked(resolveArchive).mockReset()
    vi.mocked(resolveArchive).mockResolvedValue(FAKE_ARCHIVE)
    vi.mocked(buildFrozenDepositRefundProof).mockResolvedValue({
      proof: FAKE_PROOF,
      finalization: makeFinalization(),
      publicInputs: [],
    } as any)
  })

  it("passes injected inputs through to the proof build verbatim", async () => {
    const { service, portal } = makeService()
    const args = depositArgs()

    const result = await service.exitFrozenDeposit(args)

    expect(result.amount).toBe(700n)
    expect(buildFrozenDepositRefundProof).toHaveBeenCalledOnce()
    expect(buildFrozenDepositRefundProof).toHaveBeenCalledWith(
      portal,
      expect.objectContaining({
        l2Token: expect.objectContaining({ toString: expect.any(Function) }),
        archive: FAKE_ARCHIVE,
        l1Recipient: args.l1Recipient,
        amount: 700n,
        processorTip: 0n,
        sharedSecretSalt: args.sharedSecretSalt,
        l2Recipient: args.l2Recipient,
        l2RecipientAddressPreimage: args.l2RecipientAddressPreimage,
        l2RecipientMasterFallbackSecretKey: args.l2RecipientMasterFallbackSecretKey,
        l2RecipientMasterNullifierHidingKey: args.l2RecipientMasterNullifierHidingKey,
        messageKey: args.messageKey,
        messageLeafIndex: 5n,
      }),
    )
  })

  it("submits with the caller's recipient and the service's portal, not proof output", async () => {
    const { service, portal } = makeService()
    const args = depositArgs()

    await service.exitFrozenDeposit(args)

    const [recipient, amount, tip, siloedNullifier, proof, signature] =
      portal.refundFrozenDeposit.mock.calls[0]
    expect(recipient).toBe(args.l1Recipient)
    expect(recipient.toString()).not.toBe("0xdecoy")
    expect(amount).toBe(700n)
    expect(tip).toBe(0n)
    expect(siloedNullifier.toBigInt()).toBe(123n)
    expect(proof).toBe(FAKE_PROOF)
    expect(signature.toString()).toBe("0xsig")
  })

  it.each([
    "Could not compute low-nullifier witness for claim nullifier 0x03 - already claimed on L2.",
    "Failed to prove claim nullifier non-inclusion at the freeze anchor",
  ])(
    "claimed deposit CONFIRMED in the frozen tree → already-claimed, no L1 call (%s)",
    async (pinMessage) => {
      const { service, portal, node } = makeService()
      const raw = new Error(pinMessage)
      vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(raw)

      const err = await service.exitFrozenDeposit(depositArgs()).catch((e) => e)
      expect(err).toBeInstanceOf(DepositExitError)
      expect(err.reason).toBe("already-claimed")
      expect(err.cause).toBe(raw)
      // Sanitized message: raw oxide text lives only on cause.
      expect(err.message).not.toContain(pinMessage)
      expect(node.getNullifierMembershipWitness).toHaveBeenCalledOnce()
      expect(portal.refundFrozenDeposit).not.toHaveBeenCalled()
    },
  )

  it("benign-shaped failure with an UNREACHABLE node → transient, never written off", async () => {
    const { service, node } = makeService()
    const raw = new Error("Could not compute low-nullifier witness for claim nullifier 0x03")
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(raw)
    node.getNullifierMembershipWitness.mockRejectedValue(new Error("fetch failed: ECONNREFUSED"))

    const err = await service.exitFrozenDeposit(depositArgs()).catch((e) => e)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
  })

  it("benign-shaped failure with the nullifier ABSENT from the tree → transient (pruned node)", async () => {
    const { service, node } = makeService()
    const raw = new Error("Cannot prove nullifier non-inclusion")
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(raw)
    node.getNullifierMembershipWitness.mockResolvedValue(undefined as any)

    const err = await service.exitFrozenDeposit(depositArgs()).catch((e) => e)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
  })

  it("an unrecognized oxide message never reaches the confirmation, let alone already-claimed", async () => {
    const { service, node } = makeService()
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(
      new Error("some reworded oxide failure"),
    )

    const err = await service.exitFrozenDeposit(depositArgs()).catch((e) => e)
    expect(err.reason).toBe("transient")
    expect(node.getNullifierMembershipWitness).not.toHaveBeenCalled()
  })

  it("RPC failure mid-build → DepositExitError transient with cause, no L1 call", async () => {
    const { service, portal } = makeService()
    const raw = new Error("fetch failed: ECONNREFUSED 127.0.0.1:8545")
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(raw)

    const err = await service.exitFrozenDeposit(depositArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
    expect(portal.refundFrozenDeposit).not.toHaveBeenCalled()
  })

  it("buildDepositRefundProof is public and performs no L1 write", async () => {
    const { service, portal } = makeService()

    const { proof, finalization } = await service.buildDepositRefundProof(depositArgs())

    expect(proof).toBe(FAKE_PROOF)
    expect(finalization.siloedNullifier.toBigInt()).toBe(123n)
    expect(portal.refundFrozenDeposit).not.toHaveBeenCalled()
  })

  it("refuses to build when the portal is not frozen", async () => {
    const { service, portal } = makeService()
    portal.getFreezeArchive.mockResolvedValue(Fr.ZERO)

    const err = await service.exitFrozenDeposit(depositArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(String((err.cause as Error).message)).toContain("not frozen")
    expect(buildFrozenDepositRefundProof).not.toHaveBeenCalled()
  })

  it("refuses to submit through a portal wrapper without refundFrozenDeposit", async () => {
    const { service, portal } = makeService()
    delete (portal as any).refundFrozenDeposit

    await expect(service.exitFrozenDeposit(depositArgs())).rejects.toThrow(
      "cannot submit frozen-deposit refunds",
    )
  })

  it("retries archive resolution via advanceChain", async () => {
    const { service } = makeService()
    const advanceChain = vi.fn(async () => {})
    vi.mocked(resolveArchive)
      .mockRejectedValueOnce(new Error("missing successor block"))
      .mockRejectedValueOnce(new Error("missing successor block"))
      .mockResolvedValue(FAKE_ARCHIVE)

    await service.exitFrozenDeposit(depositArgs({ advanceChain }))

    expect(advanceChain).toHaveBeenCalledTimes(2)
    expect(buildFrozenDepositRefundProof).toHaveBeenCalledOnce()
  })
})
