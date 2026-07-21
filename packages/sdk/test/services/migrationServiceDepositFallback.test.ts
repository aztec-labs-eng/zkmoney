import { beforeEach, describe, expect, it, vi } from "vitest"

// The fallback's contract: frozen-first, and ONLY the message-membership-witness failure routes
// to the unprocessed flavor — every other failure is a real error, not a classification signal.

vi.mock("@oxide/oxide-client/frozen_deposit.js", () => ({
  buildFrozenDepositRefundProof: vi.fn(),
}))

vi.mock("@oxide/oxide-client/unprocessed_deposit.js", () => ({
  buildUnprocessedDepositRefundProof: vi.fn(),
}))

vi.mock("@oxide/oxide-client/archive_ref.js", () => ({
  resolveArchive: vi.fn(),
}))

vi.mock("@oxide/oxide-lib/hash.js", () => ({
  computeClaimMessageHash: vi.fn(() => ({ toString: () => "0xmsghash" })),
  computeClaimMessageNullifier: vi.fn(async () => ({ toString: () => "0xclaimnull" })),
}))

import { Fr } from "@aztec/aztec.js/fields"
import { buildFrozenDepositRefundProof } from "@oxide/oxide-client/frozen_deposit.js"
import { buildUnprocessedDepositRefundProof } from "@oxide/oxide-client/unprocessed_deposit.js"
import { resolveArchive } from "@oxide/oxide-client/archive_ref.js"
import { MigrationService } from "../../src/services/MigrationService.js"
import { DepositExitError } from "../../src/services/DepositExitError.js"

const FAKE_ARCHIVE = {
  root: new Fr(42n),
  checkpointEndBlock: { hash: async () => "0xanchor" },
} as any

function makeService() {
  const portal = {
    address: { toString: () => "0xportal" },
    getFreezeArchive: vi.fn(async () => new Fr(42n)),
    freeze: vi.fn(),
    refundFrozenDeposit: vi.fn(async () => ({})),
    refundUnprocessedDeposit: vi.fn(async () => ({})),
    getL2Portal: vi.fn(async () => ({ toString: () => "0xl2portal" })),
    getRollupVersion: vi.fn(async () => 1n),
    getChainId: vi.fn(() => 31337),
  }
  const node = {
    getL1ToL2MessageMembershipWitness: vi.fn(async () => undefined),
    // Present witness = the claim nullifier really is in the frozen tree.
    getNullifierMembershipWitness: vi.fn(async () => ({ index: 1n })),
  }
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

function fallbackArgs() {
  return {
    l1Recipient: { toString: () => "0xrecipient" } as any,
    amount: 500n,
    messageSecret: new Fr(1n),
    l2Recipient: { toString: () => "0xl2recipient" } as any,
    l2RecipientAddressPreimage: { fake: "preimage" } as any,
    l2RecipientMasterTaggingSecretKey: { fake: "tsk" } as any,
    messageKey: new Fr(2n),
    messageLeafIndex: 9n,
    inboxSiblingPath: [new Fr(7n)],
  }
}

describe("MigrationService.exitDepositWithFallback", () => {
  beforeEach(() => {
    vi.mocked(buildFrozenDepositRefundProof).mockReset()
    vi.mocked(buildUnprocessedDepositRefundProof).mockReset()
    vi.mocked(resolveArchive).mockReset()
    vi.mocked(resolveArchive).mockResolvedValue(FAKE_ARCHIVE)
    const finalization = {
      siloedNullifier: new Fr(1n),
      messageHash: new Fr(2n),
      signature: { toString: () => "0xsig" },
    }
    vi.mocked(buildFrozenDepositRefundProof).mockResolvedValue({
      proof: Buffer.from("p"),
      finalization,
      publicInputs: [],
    } as any)
    vi.mocked(buildUnprocessedDepositRefundProof).mockResolvedValue({
      proof: Buffer.from("p"),
      finalization,
      publicInputs: [],
    } as any)
  })

  it("frozen succeeds: unprocessed never called", async () => {
    const { service, portal } = makeService()

    const result = await service.exitDepositWithFallback(fallbackArgs())

    expect(result.flavor).toBe("frozenDeposit")
    expect(buildUnprocessedDepositRefundProof).not.toHaveBeenCalled()
    expect(portal.refundFrozenDeposit).toHaveBeenCalledOnce()
    expect(portal.refundUnprocessedDeposit).not.toHaveBeenCalled()
  })

  it("membership-witness failure falls back to the unprocessed flavor (AE5)", async () => {
    const { service, portal } = makeService()
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(
      new Error("No L1->L2 membership witness for deposit message 0x02 at 0xanchor"),
    )

    const result = await service.exitDepositWithFallback(fallbackArgs())

    expect(result.flavor).toBe("unprocessedDeposit")
    // The failed frozen attempt submitted nothing.
    expect(portal.refundFrozenDeposit).not.toHaveBeenCalled()
    expect(portal.refundUnprocessedDeposit).toHaveBeenCalledOnce()
    // Same inputs minus messageKey (the frozen attempt already proved non-absorption).
    expect(buildUnprocessedDepositRefundProof).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amount: 500n, messageLeafIndex: 9n }),
    )
  })

  it("claimed-nullifier failure CONFIRMED → already-claimed — no fallback, no L1 call", async () => {
    const { service, portal } = makeService()
    const raw = new Error(
      "Could not compute low-nullifier witness for claim nullifier 0x03 - the deposit may have already been claimed on L2.",
    )
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(raw)

    const err = await service.exitDepositWithFallback(fallbackArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("already-claimed")
    expect(err.cause).toBe(raw)
    expect(buildUnprocessedDepositRefundProof).not.toHaveBeenCalled()
    expect(portal.refundFrozenDeposit).not.toHaveBeenCalled()
    expect(portal.refundUnprocessedDeposit).not.toHaveBeenCalled()
  })

  it("anchor-mismatch failure → DepositExitError transient — no fallback", async () => {
    const { service } = makeService()
    const raw = new Error("Anchor block 0xdead is not in archive 0x42")
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(raw)

    const err = await service.exitDepositWithFallback(fallbackArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
    expect(buildUnprocessedDepositRefundProof).not.toHaveBeenCalled()
  })
})

describe("MigrationService.buildDepositExitWithFallback", () => {
  beforeEach(() => {
    vi.mocked(buildFrozenDepositRefundProof).mockReset()
    vi.mocked(buildUnprocessedDepositRefundProof).mockReset()
    vi.mocked(resolveArchive).mockReset()
    vi.mocked(resolveArchive).mockResolvedValue(FAKE_ARCHIVE)
    const finalization = {
      siloedNullifier: new Fr(1n),
      messageHash: new Fr(2n),
      signature: { toString: () => "0xsig" },
    }
    vi.mocked(buildFrozenDepositRefundProof).mockResolvedValue({
      proof: Buffer.from("frozen-proof"),
      finalization,
      publicInputs: [],
    } as any)
    vi.mocked(buildUnprocessedDepositRefundProof).mockResolvedValue({
      proof: Buffer.from("unprocessed-proof"),
      finalization,
      publicInputs: [],
    } as any)
  })

  it("returns frozen-flavor proof material without any L1 write", async () => {
    const { service, portal } = makeService()

    const built = await service.buildDepositExitWithFallback(fallbackArgs())

    expect(built.flavor).toBe("frozenDeposit")
    expect(built.proof.toString()).toBe("frozen-proof")
    expect(built.finalization.siloedNullifier.toBigInt()).toBe(1n)
    expect(portal.refundFrozenDeposit).not.toHaveBeenCalled()
    expect(portal.refundUnprocessedDeposit).not.toHaveBeenCalled()
  })

  it("membership-witness miss escalates to the unprocessed flavor, still no L1 write", async () => {
    const { service, portal } = makeService()
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(
      new Error("No L1->L2 membership witness for deposit message 0x02 at 0xanchor"),
    )

    const built = await service.buildDepositExitWithFallback(fallbackArgs())

    expect(built.flavor).toBe("unprocessedDeposit")
    expect(built.proof.toString()).toBe("unprocessed-proof")
    expect(portal.refundFrozenDeposit).not.toHaveBeenCalled()
    expect(portal.refundUnprocessedDeposit).not.toHaveBeenCalled()
  })

  it("claimed-nullifier failure CONFIRMED → already-claimed, no fallback", async () => {
    const { service } = makeService()
    const raw = new Error("Failed to prove claim nullifier non-inclusion at the freeze anchor")
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(raw)

    const err = await service.buildDepositExitWithFallback(fallbackArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("already-claimed")
    expect(err.cause).toBe(raw)
    expect(buildUnprocessedDepositRefundProof).not.toHaveBeenCalled()
  })

  it("claimed-nullifier failure with an unconfirmable node → transient, not written off", async () => {
    const { service, node } = makeService()
    const raw = new Error("Failed to prove claim nullifier non-inclusion at the freeze anchor")
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(raw)
    node.getNullifierMembershipWitness.mockRejectedValue(new Error("node unavailable") as never)

    const err = await service.buildDepositExitWithFallback(fallbackArgs()).catch((e) => e)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
    expect(buildUnprocessedDepositRefundProof).not.toHaveBeenCalled()
  })

  it("unprocessed-leg failure → DepositExitError transient with cause", async () => {
    const { service } = makeService()
    const raw = new Error("enclave unreachable")
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(
      new Error("No L1->L2 membership witness for deposit message 0x02 at 0xanchor"),
    )
    vi.mocked(buildUnprocessedDepositRefundProof).mockRejectedValue(raw)

    const err = await service.buildDepositExitWithFallback(fallbackArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
  })

  it("unprocessed-leg failure matching the frozen benign patterns is still transient", async () => {
    const { service } = makeService()
    const raw = new Error("nullifier non-inclusion check failed")
    vi.mocked(buildFrozenDepositRefundProof).mockRejectedValue(
      new Error("No L1->L2 membership witness for deposit message 0x02 at 0xanchor"),
    )
    vi.mocked(buildUnprocessedDepositRefundProof).mockRejectedValue(raw)

    const err = await service.buildDepositExitWithFallback(fallbackArgs()).catch((e) => e)
    expect(err).toBeInstanceOf(DepositExitError)
    expect(err.reason).toBe("transient")
    expect(err.cause).toBe(raw)
  })
})
