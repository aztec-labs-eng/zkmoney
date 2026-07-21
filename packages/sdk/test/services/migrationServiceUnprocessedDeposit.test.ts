import { beforeEach, describe, expect, it, vi } from "vitest"

// Boundary test, mirroring migrationServiceFrozenDeposit.test.ts: the oxide helper does the real
// work; our flavor's responsibility is archive resolution, the cheap proven-absorbed guard,
// verbatim input pass-through (incl. inboxSiblingPath), tip threading, and submitting from
// service state.

vi.mock("@oxide/oxide-client/unprocessed_deposit.js", () => ({
  buildUnprocessedDepositRefundProof: vi.fn(),
}))

vi.mock("@oxide/oxide-client/archive_ref.js", () => ({
  resolveArchive: vi.fn(),
}))

import { Fr } from "@aztec/aztec.js/fields"
import { buildUnprocessedDepositRefundProof } from "@oxide/oxide-client/unprocessed_deposit.js"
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
    siloedNullifier: new Fr(321n),
    messageHash: new Fr(654n),
    signature: { toString: () => "0xsig" },
    // Decoy: a submitter must never take the recipient from proof output.
    l1Recipient: { toString: () => "0xdecoy" },
  }
}

function makeService(nodeOverrides: Record<string, unknown> = {}) {
  const portal = {
    getFreezeArchive: vi.fn(async () => new Fr(42n)),
    freeze: vi.fn(),
    refundUnprocessedDeposit: vi.fn(async () => ({})),
  }
  const node = { getL1ToL2MessageMembershipWitness: vi.fn(async () => undefined), ...nodeOverrides }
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
    amount: 500n,
    messageSecret: new Fr(1n),
    l2Recipient: { toString: () => "0xl2recipient" } as any,
    l2RecipientAddressPreimage: { fake: "preimage" } as any,
    l2RecipientMasterTaggingSecretKey: { fake: "tsk" } as any,
    messageLeafIndex: 9n,
    inboxSiblingPath: [new Fr(7n), new Fr(8n)],
    ...overrides,
  }
}

describe("MigrationService.exitUnprocessedDeposit", () => {
  beforeEach(() => {
    vi.mocked(buildUnprocessedDepositRefundProof).mockReset()
    vi.mocked(resolveArchive).mockReset()
    vi.mocked(resolveArchive).mockResolvedValue(FAKE_ARCHIVE)
    vi.mocked(buildUnprocessedDepositRefundProof).mockResolvedValue({
      proof: FAKE_PROOF,
      finalization: makeFinalization(),
      publicInputs: [],
    } as any)
  })

  it("passes injected inputs through verbatim, including the sibling path to the L1 submit", async () => {
    const { service, portal } = makeService()
    const args = depositArgs()

    const result = await service.exitUnprocessedDeposit(args)

    expect(result.amount).toBe(500n)
    expect(buildUnprocessedDepositRefundProof).toHaveBeenCalledOnce()
    expect(buildUnprocessedDepositRefundProof).toHaveBeenCalledWith(
      portal,
      expect.objectContaining({
        frozenArchive: FAKE_ARCHIVE,
        l1Recipient: args.l1Recipient,
        amount: 500n,
        processorTip: 0n,
        messageSecret: args.messageSecret,
        l2Recipient: args.l2Recipient,
        l2RecipientAddressPreimage: args.l2RecipientAddressPreimage,
        l2RecipientMasterTaggingSecretKey: args.l2RecipientMasterTaggingSecretKey,
        messageLeafIndex: 9n,
      }),
    )
    const [
      recipient,
      amount,
      tip,
      siloedNullifier,
      messageHash,
      leafIndex,
      siblingPath,
      proof,
      signature,
    ] = portal.refundUnprocessedDeposit.mock.calls[0]
    expect(recipient).toBe(args.l1Recipient)
    expect(recipient.toString()).not.toBe("0xdecoy")
    expect(amount).toBe(500n)
    expect(tip).toBe(0n)
    expect(siloedNullifier.toBigInt()).toBe(321n)
    expect(messageHash.toBigInt()).toBe(654n)
    expect(leafIndex).toBe(9n)
    expect(siblingPath).toBe(args.inboxSiblingPath)
    expect(proof).toBe(FAKE_PROOF)
    expect(signature.toString()).toBe("0xsig")
  })

  it("threads processorTip to both the build and the L1 submit", async () => {
    const { service, portal } = makeService()

    await service.exitUnprocessedDeposit(depositArgs({ processorTip: 5n }))

    expect(buildUnprocessedDepositRefundProof).toHaveBeenCalledWith(
      portal,
      expect.objectContaining({ processorTip: 5n }),
    )
    expect(portal.refundUnprocessedDeposit.mock.calls[0][2]).toBe(5n)
  })

  it("guard: rejects a proven-absorbed message before proving when messageKey is provided", async () => {
    const { service, portal, node } = makeService({
      getL1ToL2MessageMembershipWitness: vi.fn(async () => [1n, { fake: "path" }]),
    })

    const err = await service
      .exitUnprocessedDeposit(depositArgs({ messageKey: new Fr(2n) }))
      .catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(String((err.cause as Error).message)).toContain("proven-absorbed")
    expect(node.getL1ToL2MessageMembershipWitness).toHaveBeenCalledWith(
      "0xanchor",
      expect.anything(),
    )
    expect(buildUnprocessedDepositRefundProof).not.toHaveBeenCalled()
    expect(portal.refundUnprocessedDeposit).not.toHaveBeenCalled()
  })

  it("skips the guard when no messageKey is provided", async () => {
    const { service, node } = makeService()

    await service.exitUnprocessedDeposit(depositArgs())

    expect(node.getL1ToL2MessageMembershipWitness).not.toHaveBeenCalled()
    expect(buildUnprocessedDepositRefundProof).toHaveBeenCalledOnce()
  })

  it("build failure → DepositExitError transient with cause, no L1 call", async () => {
    const { service, portal } = makeService()
    const raw = new Error("witness solve failed")
    vi.mocked(buildUnprocessedDepositRefundProof).mockRejectedValue(raw)

    const err = await service.exitUnprocessedDeposit(depositArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
    expect(portal.refundUnprocessedDeposit).not.toHaveBeenCalled()
  })

  it("build failure matching the frozen-avenue benign patterns is still transient (no claim-nullifier step here)", async () => {
    const { service, portal } = makeService()
    const raw = new Error("nullifier non-inclusion check failed")
    vi.mocked(buildUnprocessedDepositRefundProof).mockRejectedValue(raw)

    const err = await service.exitUnprocessedDeposit(depositArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
    expect(portal.refundUnprocessedDeposit).not.toHaveBeenCalled()
  })

  it("buildUnprocessedRefundProof is public and performs no L1 write", async () => {
    const { service, portal } = makeService()

    const { proof, finalization } = await service.buildUnprocessedRefundProof(depositArgs())

    expect(proof).toBe(FAKE_PROOF)
    expect(finalization.messageHash.toBigInt()).toBe(654n)
    expect(portal.refundUnprocessedDeposit).not.toHaveBeenCalled()
  })

  it("refuses to build when the portal is not frozen", async () => {
    const { service, portal } = makeService()
    portal.getFreezeArchive.mockResolvedValue(Fr.ZERO)

    const err = await service.exitUnprocessedDeposit(depositArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(String((err.cause as Error).message)).toContain("not frozen")
    expect(buildUnprocessedDepositRefundProof).not.toHaveBeenCalled()
  })

  it("refuses to submit through a portal wrapper without refundUnprocessedDeposit", async () => {
    const { service, portal } = makeService()
    delete (portal as any).refundUnprocessedDeposit

    await expect(service.exitUnprocessedDeposit(depositArgs())).rejects.toThrow(
      "cannot submit unprocessed-deposit refunds",
    )
  })
})
