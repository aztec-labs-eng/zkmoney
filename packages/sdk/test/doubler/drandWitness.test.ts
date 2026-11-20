import { describe, expect, it } from "vitest"
import {
  DrandBeaconError,
  computeSettleWitness,
  fetchBeacon,
  revealRound,
} from "../../src/services/doubler/drandWitness.js"
import { headsFromSignature } from "../../src/services/doubler/doublerGame.js"
import type { DrandBeacon, SettleWitness } from "../../src/services/doubler/types.js"
import { BEACONS, ROUND_2000000 } from "./drandVectors.js"

function fromLimbs([l0, l1, l2]: [bigint, bigint, bigint]): bigint {
  return l0 + (l1 << 120n) + (l2 << 240n)
}

function signatureOf(w: SettleWitness): Uint8Array {
  const hex = [w.sigX, w.sigY].map((l) => fromLimbs(l).toString(16).padStart(64, "0")).join("")
  return Uint8Array.from(Buffer.from(hex, "hex"))
}

function beaconOf(w: SettleWitness): DrandBeacon {
  return { round: w.round, signature: signatureOf(w) }
}

function relay(round: bigint, signature: Uint8Array): typeof fetch {
  return (async () =>
    new Response(
      JSON.stringify({ round: Number(round), signature: Buffer.from(signature).toString("hex") }),
    )) as typeof fetch
}

describe("computeSettleWitness", () => {
  it.each([...BEACONS, ROUND_2000000].map((w) => [w.round, w] as const))(
    "reproduces the contract's witness for round %s",
    (_, expected) => {
      expect(computeSettleWitness(beaconOf(expected))).toEqual(expected)
    },
  )

  it("rejects a signature that is not on the curve", () => {
    const signature = signatureOf(BEACONS[0]).map((b, i) => (i === 63 ? b ^ 1 : b))
    expect(() => computeSettleWitness({ round: BEACONS[0].round, signature })).toThrow(
      DrandBeaconError,
    )
  })

  it("rejects another round's signature", () => {
    const beacon = { round: BEACONS[0].round, signature: signatureOf(BEACONS[1]) }
    expect(() => computeSettleWitness(beacon)).toThrow(DrandBeaconError)
  })
})

describe("fetchBeacon", () => {
  const [first, second] = BEACONS

  it("returns a round whose signature verifies", async () => {
    const beacon = await fetchBeacon(first.round, relay(first.round, signatureOf(first)))
    expect(beacon).toEqual(beaconOf(first))
  })

  it("rejects a relay that serves another round's signature", async () => {
    await expect(
      fetchBeacon(first.round, relay(first.round, signatureOf(second))),
    ).rejects.toBeInstanceOf(DrandBeaconError)
  })

  it("rejects a relay that answers for another round", async () => {
    await expect(
      fetchBeacon(first.round, relay(second.round, signatureOf(second))),
    ).rejects.toBeInstanceOf(DrandBeaconError)
  })
})

describe("revealRound", () => {
  it.each(BEACONS.map((w) => [w.round, w] as const))(
    "reads round %s's side off its verified beacon, as settle will",
    async (round, witness) => {
      expect(await revealRound(round, relay(round, signatureOf(witness)))).toBe(
        await headsFromSignature(witness.sigX, witness.sigY),
      )
    },
  )

  it("throws while the round is not published", async () => {
    const notYet = (async () => new Response("", { status: 404 })) as typeof fetch
    await expect(revealRound(BEACONS[0].round, notYet)).rejects.toBeInstanceOf(DrandBeaconError)
  })
})
