/**
 * A sponsored batch is encoded against the artifact of the FPC it targets, and every fixed-width
 * array in `sponsor` / `subscribe` is that generation's `MAX_SPONSORED_CALLS`: the current artifact
 * takes five, a retired four-call deployment still takes four, and a batch wider than the target is
 * refused before encoding. The width is read off the artifact, never assumed.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  FunctionCall,
  FunctionSelector,
  FunctionType,
  type ContractArtifact,
} from "@aztec/stdlib/abi"
import {
  KIND_BY_ANY,
  MAX_SPONSORED_CALLS,
  buildClaimFpcPolicy,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcBatchCapacity,
} from "../../src/feePaymentMethod/index.js"
import { getClaimFPCArtifact } from "../utils/claimFpcFixture.js"

const FPC = AztecAddress.fromBigIntUnsafe(0xf0cn)
const USER = AztecAddress.fromBigIntUnsafe(0x11n)
const BATCH_ARRAYS = new Set([
  "calls",
  "class_witnesses",
  "policy_witnesses",
  "public_calldata",
  "public_calldata_lens",
])

/** The same contract compiled with `MAX_SPONSORED_CALLS = width`, as far as its ABI goes. */
function generation(artifact: ContractArtifact, width: number): ContractArtifact {
  return {
    ...artifact,
    functions: artifact.functions.map((fn) =>
      fn.name === "sponsor" || fn.name === "subscribe"
        ? {
            ...fn,
            parameters: fn.parameters.map((p) =>
              BATCH_ARRAYS.has(p.name) && p.type.kind === "array"
                ? { ...p, type: { ...p.type, length: width } }
                : p,
            ),
          }
        : fn,
    ),
  }
}

function call(n: number): FunctionCall {
  return FunctionCall.from({
    name: `call${n}`,
    to: AztecAddress.fromBigIntUnsafe(BigInt(0x100 + n)),
    selector: FunctionSelector.fromField(new Fr(0x200 + n)),
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args: [new Fr(n)],
    returnTypes: [],
  })
}

const calls = (n: number) => Array.from({ length: n }, (_, i) => call(i + 1))

describe("ClaimFPC batch capacity follows the target artifact", () => {
  it("reads the current generation's width off the artifact", async () => {
    const artifact = await getClaimFPCArtifact()
    expect(claimFpcBatchCapacity(artifact)).toBe(MAX_SPONSORED_CALLS)
    expect(claimFpcBatchCapacity(generation(artifact, 4))).toBe(4)
    expect(() => claimFpcBatchCapacity({ functions: [] })).toThrow("no sponsor or subscribe")
    expect(() => claimFpcBatchCapacity(generation(artifact, 6))).toThrow("dispatches 6 calls")
  })

  it.each([
    { width: MAX_SPONSORED_CALLS, label: "current" },
    { width: 4, label: "retired four-call" },
  ])("encodes sponsor and subscribe against the $label generation", async ({ width }) => {
    const artifact = generation(await getClaimFPCArtifact(), width)
    const policy = await buildClaimFpcPolicy([
      { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n },
    ])
    const common = { fpcAddress: FPC, fpcArtifact: artifact, railId: 1, policy, user: USER }
    for (const n of [1, width]) {
      const sponsor = await buildClaimSponsorPayload({ ...common, innerCalls: calls(n) })
      expect(sponsor.calls).toHaveLength(1)
      // The preimage of every real call rides the tx, and nothing for the padding.
      expect(sponsor.extraHashedArgs).toHaveLength(n)
      const subscribe = await buildClaimSubscribePayload({
        ...common,
        innerCalls: calls(n),
        gate: { kind: "none" } as never,
      })
      expect(subscribe.calls).toHaveLength(1)
    }
    // One call more than this generation dispatches never reaches the encoder.
    await expect(
      buildClaimSponsorPayload({ ...common, innerCalls: calls(width + 1) }),
    ).rejects.toThrow(`1..${width} calls`)
  })
})
