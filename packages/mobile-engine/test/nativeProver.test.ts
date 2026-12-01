import { createLogger } from "@aztec-labs/foundation/log"
import {
  serializePrivateExecutionSteps,
  type PrivateExecutionStep,
} from "@aztec-labs/stdlib/kernel"
import { ChonkProof } from "@aztec-labs/stdlib/proofs"
import { describe, expect, it, vi } from "vitest"
import {
  NativeChonkProver,
  nativeProve,
  type NativeProof,
  type NativeProve,
} from "../src/platform/nativeProver"

const base64 = (bytes: number[]) => Buffer.from(bytes).toString("base64")
const field = (last: number) => [...new Array<number>(31).fill(0), last]

/** A web view whose app carries the prover of Aztec 6. */
const app = (reply: unknown, sent: string[] = []) => ({
  webkit: {
    messageHandlers: {
      zkmProverV6: { postMessage: (steps: string) => (sent.push(steps), Promise.resolve(reply)) },
    },
  },
})

describe("the app's prover", () => {
  it.each([
    ["a plain browser", {}, "6"],
    ["an app whose prover is of another Aztec version", app({}), "7"],
  ])("is absent in %s", (_, scope, major) => {
    expect(nativeProve(scope, major, () => {})).toBeUndefined()
  })

  it("sends the steps as base64 and reads the proof's two forms back", async () => {
    const sent: string[] = []
    const prove = nativeProve(
      app({ proof: base64([1, 2]), compressed: base64([3]) }, sent),
      "6",
      () => {},
    )!
    // A view into a larger buffer, as a serializer's output can be.
    const made = await prove(Uint8Array.of(0, 9, 8, 7).subarray(1))
    expect(sent).toEqual([base64([9, 8, 7])])
    expect([...made.proof]).toEqual([1, 2])
    expect([...made.compressed]).toEqual([3])
  })

  it.each([
    ["nothing", undefined],
    ["no compressed form", { proof: base64([1]) }],
    ["a proof that is not text", { proof: 1, compressed: base64([1]) }],
  ])("refuses a reply with %s", async (_, reply) => {
    const proved = vi.fn()
    await expect(nativeProve(app(reply), "6", proved)!(Uint8Array.of(1))).rejects.toMatchObject({
      code: "tx.failed",
    })
    expect(proved).not.toHaveBeenCalled()
  })

  it("says when the app replied with a proof, which ends a payment's proving", async () => {
    const proved = vi.fn()
    const prove = nativeProve(app({ proof: base64([1]), compressed: base64([2]) }), "6", proved)!
    const made = prove(Uint8Array.of(1))
    expect(proved).not.toHaveBeenCalled()
    await made
    expect(proved).toHaveBeenCalledTimes(1)
  })
})

describe("the PXE's prover over the app's", () => {
  const steps = [
    {
      functionName: "transfer",
      bytecode: Buffer.from([1, 2]),
      witness: new Map([[0, `0x${"00".repeat(31)}01`]]),
      vk: Buffer.from([3]),
      kind: 0,
      timings: { witgen: 0 },
    },
  ] as unknown as PrivateExecutionStep[]
  const prover = (prove: (steps: Uint8Array) => Promise<NativeProof>) =>
    new NativeChonkProver(prove, createLogger("test"))
  // The least proof the PXE takes, behind two public inputs.
  const least = ChonkProof.random().fields.length
  const whole = Uint8Array.from([
    ...field(5),
    ...field(6),
    ...new Array<number>(least * 32).fill(0),
  ])

  it("hands the Chonk proof to the app, and gives the PXE both forms of it", async () => {
    const asked: Uint8Array[] = []
    const made = { proof: whole, compressed: Uint8Array.of(9) }
    const proof = await prover(
      (steps) => (asked.push(steps), Promise.resolve(made)),
    ).createChonkProof(steps)
    expect(asked.map((bytes) => [...bytes])).toEqual([[...serializePrivateExecutionSteps(steps)]])
    expect(proof.getPublicInputs().map((f) => f.toNumber())).toEqual([5, 6])
    expect(proof.fieldsWithPublicInputs).toHaveLength(least + 2)
    expect([...proof.compressedProof!]).toEqual([9])
  })

  /** A prover whose app takes steps one at a time, and fails the step at `failAt`. */
  const streaming = (failAt?: number) => {
    const oneShot: Uint8Array[] = []
    const streamed: { step: Uint8Array; first: boolean }[] = []
    const prove: NativeProve = (all) => (
      oneShot.push(all), Promise.resolve({ proof: whole, compressed: Uint8Array.of(1) })
    )
    prove.stream = {
      step: (step, first) =>
        streamed.push({ step, first }) - 1 === failAt
          ? Promise.reject(new Error("step failed"))
          : Promise.resolve(),
      finish: () => Promise.resolve({ proof: whole, compressed: Uint8Array.of(2) }),
    }
    return { pxe: new NativeChonkProver(prove, createLogger("test")), oneShot, streamed }
  }
  const two = [steps[0]!, { ...steps[0]!, functionName: "private_kernel_init", kind: 1 }]

  it("streams each step as the PXE pushes it, and proves with what it streamed", async () => {
    const { pxe, oneShot, streamed } = streaming()
    const list = pxe.startChonkProof()!
    for (const step of two) {
      list.push(step)
    }
    expect(streamed.map(({ step, first }) => [[...step], first])).toEqual(
      two.map((step, i) => [[...serializePrivateExecutionSteps([step])], i === 0]),
    )
    const proof = await pxe.createChonkProof(list)
    expect([...proof.compressedProof!]).toEqual([2])
    expect(oneShot).toEqual([])
  })

  it("proves every step in one go when a streamed step failed", async () => {
    const { pxe, oneShot } = streaming(1)
    const list = pxe.startChonkProof()!
    list.push(...two)
    const proof = await pxe.createChonkProof(list)
    expect([...proof.compressedProof!]).toEqual([1])
    expect(oneShot.map((bytes) => [...bytes])).toEqual([[...serializePrivateExecutionSteps(two)]])
  })

  it.each([
    ["no proof", { proof: new Uint8Array(0), compressed: Uint8Array.of(9) }],
    ["part of a field", { proof: new Uint8Array(33), compressed: Uint8Array.of(9) }],
    ["an empty compressed form", { proof: whole, compressed: new Uint8Array(0) }],
  ])("refuses %s", async (_, made) => {
    await expect(prover(() => Promise.resolve(made)).createChonkProof(steps)).rejects.toMatchObject(
      { code: "tx.failed" },
    )
  })
})
