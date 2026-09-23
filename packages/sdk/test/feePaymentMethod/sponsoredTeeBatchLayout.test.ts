/**
 * The sponsored TEE batch's call layout and its MAX_SPONSORED_CALLS accounting, pinned at the
 * seam where the FPC payload is assembled: [account auth?, ...ops, ...teeUnsignedInteractions,
 * publish_da] — the TEE-unsigned riders (oxide `submit`'s seam of the same name, carrying the
 * swap-on-withdraw broadcast) sit between the ops and `publish_da` and count against the 5-call
 * budget. Only the sim shape is exercised; the finalized shape reuses the same assembler.
 */
import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

const { sponsorSpy, feeSpy } = vi.hoisted(() => ({
  sponsorSpy: vi.fn(async () => ({ shape: "payload" })),
  feeSpy: vi.fn(() => ({ shape: "fee" })),
}))
vi.mock("../../src/feePaymentMethod/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/feePaymentMethod/index.js")>()),
  buildClaimSponsorPayload: sponsorSpy,
  claimFpcSponsoredFee: feeSpy,
}))

import { buildSponsoredTeeOperation } from "../../src/services/sponsoredTeeOperation.js"

const interaction = (name: string) => ({ request: async () => ({ calls: [{ name }] }) } as never)

const addr = (n: number) => AztecAddress.fromNumberUnsafe(n)

/** An FPC generation's artifact, as far as the batch builder reads it: its call width. */
const fpcArtifact = (width: number) => ({
  functions: [
    { name: "sponsor", parameters: [{ name: "calls", type: { kind: "array", length: width } }] },
  ],
})

const args = (over: Record<string, unknown> = {}) =>
  ({
    fpcAddress: addr(1),
    fpcArtifact: fpcArtifact(5),
    railId: 0,
    policy: {},
    user: addr(2),
    tokenContract: { address: addr(3) },
    signer: {},
    operations: [{ kind: "withdraw" }],
    buildOperationCall: () => interaction("withdraw"),
    operationClassWitnesses: [undefined],
    accountCall: { call: { name: "authorize_intents" }, classWitness: { leaf: 0 } },
    ...over,
  } as never)

const ctx = { wallet: {}, node: {} } as never

describe("buildSponsoredTeeOperation batch layout", () => {
  it("slots TEE-unsigned riders between the ops and publish_da", async () => {
    sponsorSpy.mockClear()
    feeSpy.mockClear()
    const result = await buildSponsoredTeeOperation(
      ctx,
      args({ teeUnsignedInteractions: [interaction("broadcast_l1_operation_16k")] }),
    )

    expect(result.payload).toEqual({ shape: "payload" })
    const assembled = sponsorSpy.mock.calls[0]![0] as unknown as {
      innerCalls: { name: string }[]
      classWitnesses: unknown[]
    }
    // Sim shape (publish_da joins at finalize): auth, op, unsigned — in oxide submit's order.
    expect(assembled.innerCalls.map((c) => c.name)).toEqual([
      "authorize_intents",
      "withdraw",
      "broadcast_l1_operation_16k",
    ])
    // Riders match by address or ByAny — no class witness.
    expect(assembled.classWitnesses).toEqual([{ leaf: 0 }, undefined, undefined])
    // The declared fee prices the rider too.
    expect(feeSpy.mock.calls[0]![1]).toBe(assembled.innerCalls)
  })

  it("fills the 5-call budget with a second op beside the rider: the paylink signup shape", async () => {
    sponsorSpy.mockClear()
    const result = await buildSponsoredTeeOperation(
      ctx,
      args({
        operations: [
          { kind: "outerCall", interaction: interaction("claim") },
          { kind: "withdraw" },
        ],
        buildOperationCall: (op: { kind: string }) => interaction(op.kind),
        operationClassWitnesses: [{ leaf: 1 }, undefined],
        teeUnsignedInteractions: [interaction("broadcast_l1_operation_2k")],
      }),
    )
    expect(result.payload).toEqual({ shape: "payload" })
    const assembled = sponsorSpy.mock.calls[0]![0] as unknown as { innerCalls: { name: string }[] }
    expect(assembled.innerCalls.map((c) => c.name)).toEqual([
      "authorize_intents",
      "outerCall",
      "withdraw",
      "broadcast_l1_operation_2k",
    ])
  })

  it("refuses the signup shape against a four-call FPC generation before anything is signed", async () => {
    sponsorSpy.mockClear()
    await expect(
      buildSponsoredTeeOperation(
        ctx,
        args({
          fpcArtifact: fpcArtifact(4),
          operations: [
            { kind: "outerCall", interaction: interaction("claim") },
            { kind: "withdraw" },
          ],
          buildOperationCall: (op: { kind: string }) => interaction(op.kind),
          operationClassWitnesses: [{ leaf: 1 }, undefined],
          teeUnsignedInteractions: [interaction("broadcast_l1_operation_2k")],
        }),
      ),
    ).rejects.toThrow(/5 calls.*dispatches at most 4/)
    expect(sponsorSpy).not.toHaveBeenCalled()
  })

  it("counts riders against the FPC's capacity", async () => {
    await expect(
      buildSponsoredTeeOperation(
        ctx,
        args({
          teeUnsignedInteractions: [interaction("a"), interaction("b"), interaction("c")],
        }),
      ),
    ).rejects.toThrow(/6 calls.*at most 5/)
  })
})
