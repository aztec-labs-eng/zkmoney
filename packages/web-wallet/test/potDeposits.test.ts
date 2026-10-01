import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { deriveStealthKey, type SIPADepositRecord } from "@obsidion/front-core"
import { deriveSharedSecret, selfSipaNonce } from "@obsidion/sdk"
import {
  PotSaltIndex,
  potDepositTally,
  potMemberStealthSecret,
} from "../src/features/paylink/potDeposits"

const base: SIPADepositRecord = {
  sipaAddress: "0x000000000000000000000000000000000000beef",
  recipientL2Address: `0x${"ab".repeat(32)}`,
  messageSecret: "0x01",
  recipientHash: "0x02",
  recoveryAddress: "",
  l1ChainId: 31337,
  amount: "0",
  tokenSymbol: "USD",
  phase: "claimed",
  startTime: 1,
  intent: "pot",
  potFragment: "frag",
}

describe("potMemberStealthSecret", () => {
  it("gives every member their own family, and the same one on every device", () => {
    const secret = new Fr(7n)
    const a = AztecAddress.fromBigIntUnsafe(0x1234n)
    const b = AztecAddress.fromBigIntUnsafe(0x5678n)
    expect(potMemberStealthSecret(secret, a).equals(potMemberStealthSecret(secret, a))).toBe(true)
    expect(potMemberStealthSecret(secret, a).equals(potMemberStealthSecret(secret, b))).toBe(false)
    expect(potMemberStealthSecret(new Fr(8n), a).equals(potMemberStealthSecret(secret, a))).toBe(
      false,
    )
  })
})

describe("PotSaltIndex", () => {
  const resolver = deriveStealthKey(new Fr(99n)).publicKey
  const keys = [
    deriveStealthKey(new Fr(1n)),
    deriveStealthKey(new Fr(2n)),
    deriveStealthKey(new Fr(3n)),
  ]
  const salt = (member: number, day: number, slot: number) =>
    deriveSharedSecret(resolver, keys[member]!.scalar, day, selfSipaNonce(slot))
      .toString()
      .toLowerCase()

  it("names the member behind each announced salt across days and slots", () => {
    const today = 20_000
    const salts = new Set([
      salt(0, today, 0),
      salt(0, today, 1),
      salt(2, today - 3, 0),
      salt(1, today - 59, 0),
    ])
    const index = new PotSaltIndex(
      resolver,
      keys.map((k) => k.scalar),
    )
    const owners = index.index(salts, today)
    expect(owners.get(salt(0, today, 0))).toBe(0)
    expect(owners.get(salt(0, today, 1))).toBe(0)
    expect(owners.get(salt(2, today - 3, 0))).toBe(2)
    expect(owners.get(salt(1, today - 59, 0))).toBe(1)
    expect(owners.size).toBe(4)
  })

  it("leaves a salt from outside the roster unmatched, and rescans only when something changed", () => {
    const today = 20_000
    const stranger = deriveStealthKey(new Fr(4n)).scalar
    const foreign = deriveSharedSecret(resolver, stranger, today, selfSipaNonce(0))
      .toString()
      .toLowerCase()
    const index = new PotSaltIndex(
      resolver,
      keys.map((k) => k.scalar),
    )
    const salts = new Set([foreign, salt(1, today, 0)])
    const first = index.index(salts, today)
    expect(first.has(foreign)).toBe(false)
    expect(first.get(salt(1, today, 0))).toBe(1)
    expect(index.index(salts, today)).toBe(first)
    salts.add(salt(1, today, 1))
    expect(index.index(salts, today).get(salt(1, today, 1))).toBe(1)
  })
})

describe("potDepositTally", () => {
  it("sums parked deposits per member and keeps what is still on the way apart", () => {
    const records: SIPADepositRecord[] = [
      { ...base, potMember: 0, netAmount: "1000" },
      { ...base, sipaAddress: "0x1", potMember: 0, netAmount: "250" },
      { ...base, sipaAddress: "0x2", potMember: 1, netAmount: "400" },
      { ...base, sipaAddress: "0x3", potMember: 1, phase: "funded", amount: "0.5" },
      { ...base, sipaAddress: "0x4", potMember: 1, phase: "sweeping", netAmount: "70" },
      // Another pot, a plain deposit, and a member outside the roster never count.
      { ...base, sipaAddress: "0x5", potMember: 0, netAmount: "9", potFragment: "other" },
      { ...base, sipaAddress: "0x6", netAmount: "9", intent: undefined, potFragment: undefined },
      { ...base, sipaAddress: "0x7", potMember: 5, netAmount: "9" },
    ]
    expect(potDepositTally(records, "frag", 2, 6)).toEqual({
      byMember: [1250n, 400n],
      inFlight: [0n, 500070n],
    })
  })
})
