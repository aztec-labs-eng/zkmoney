import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { encode as cborEncode } from "cbor-x"
import { bytesToBase64Url } from "../../../src/services/paylink/link/linkLocator.js"
import {
  decodePotInvite,
  encodePotInvite,
  type PotInvite,
} from "../../../src/services/pot/potLink.js"
import { potTagField, potTagOf } from "../../../src/services/pot/potRules.js"

const invite: PotInvite = {
  classId: new Fr(1n),
  chainId: 11155111,
  rollupVersion: 1821665230,
  potSecret: new Fr(2n),
  inviteSecret: new Fr(3n),
  name: "Ski trip ⛷️",
}

const packet = (entries: [number, unknown][]) => bytesToBase64Url(cborEncode(new Map(entries)))

describe("pot invite link", () => {
  it("carries the pot, the invite and the name through its fragment", () => {
    expect(decodePotInvite(encodePotInvite(invite))).toEqual(invite)
  })

  it.each([
    ["an empty fragment", ""],
    ["a fragment that is not CBOR", "not-cbor"],
    ["another format", packet([[1, 2]])],
    [
      "a secret of the wrong size",
      packet([
        [1, 1],
        [2, new Uint8Array(32)],
        [3, 1],
        [4, 1],
        [5, new Uint8Array(31)],
        [6, new Uint8Array(32)],
        [7, ""],
      ]),
    ],
    ["an oversized fragment", "A".repeat(400)],
  ])("refuses %s", (_, fragment) => {
    expect(() => decodePotInvite(fragment)).toThrow()
  })

  it("refuses a name longer than a link carries", () => {
    expect(() => encodePotInvite({ ...invite, name: "x".repeat(49) })).toThrow()
  })
})

describe("pot tag", () => {
  it("round-trips a tag through the field `join` takes, and reads no tag from zero", () => {
    expect(potTagOf(potTagField("alice-1"))).toBe("alice-1")
    expect(potTagField(undefined).isZero()).toBe(true)
    expect(potTagOf(Fr.ZERO)).toBeUndefined()
  })
})
