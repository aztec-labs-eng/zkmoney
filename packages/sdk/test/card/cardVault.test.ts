import { SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { describe, expect, it } from "vitest"
import { cosignatureLimbs } from "../../src/card/cosignature"
import { MAX_TOKEN_CALLS, splitAmount } from "../../src/card/splitAmount"
import { NEVER, toVaultView } from "../../src/card/vaultView"

describe("splitAmount", () => {
  it("keeps an amount within one note in one part", () => {
    expect(splitAmount(5n, 10n)).toEqual([5n])
    expect(splitAmount(10n, 10n)).toEqual([10n])
  })

  it("splits an amount above one note into notes and a remainder", () => {
    expect(splitAmount(25n, 10n)).toEqual([10n, 10n, 5n])
  })

  it("refuses zero and negative amounts", () => {
    expect(() => splitAmount(0n, 10n)).toThrow("above zero")
    expect(() => splitAmount(-1n, 10n)).toThrow("above zero")
  })

  it("refuses an amount that needs more calls than a transaction holds", () => {
    expect(splitAmount(BigInt(MAX_TOKEN_CALLS) * 10n, 10n)).toHaveLength(MAX_TOKEN_CALLS)
    expect(() => splitAmount(BigInt(MAX_TOKEN_CALLS) * 10n + 1n, 10n)).toThrow(
      "several transactions",
    )
  })
})

describe("cosignatureLimbs", () => {
  const s = "0bf7e3cff3fd03ef822e1715b2fa2cfd6bd19db4c9fbe6d7712da39395679e5b"
  const e = "0286bbda6d7cdf3eed5fdeee6d4f77357287711fe14389705dd28553c1fc5c53"

  it("turns the API's s and e into the four limb fields of the contract", () => {
    const limbs = cosignatureLimbs({ s, e })
    expect(limbs).toHaveLength(4)
    const expected = new SchnorrSignature(
      Buffer.concat([Buffer.from(s, "hex"), Buffer.from(e, "hex")]),
    ).toLimbFields()
    expect(limbs.map((l) => l.toString())).toEqual(expected.map((l) => l.toString()))
  })

  it("refuses a value that is not 32 bytes of hex", () => {
    expect(() => cosignatureLimbs({ s: "0x" + s, e })).toThrow("32-byte hex")
    expect(() => cosignatureLimbs({ s, e: "abcd" })).toThrow("32-byte hex")
  })
})

describe("toVaultView", () => {
  it("maps the Vault's utility reads to plain values", () => {
    const view = toVaultView({
      ledger: [100n, 7n, 3n],
      depositCount: 2n,
      caps: {
        storage: [{ from: 0n, until: NEVER, per_tx: 5n, per_day: 20n }],
        len: 1n,
      },
      cards: {
        storage: [
          { commitment: 9n, removed_at: NEVER },
          { commitment: 0n, removed_at: 0n },
        ],
        len: 1n,
      },
      images: { storage: [], len: 0n },
      requests: { storage: [{ amount: 4n, due: 1234n }], len: 1n },
      controller: { current: "a", next: "b", next_from: 0n },
    })
    expect(view.deposits).toBe(100n)
    expect(view.credit).toBe(7n)
    expect(view.repaid).toBe(3n)
    expect(view.depositNotes).toBe(2)
    expect(view.caps).toEqual([{ from: 0n, until: NEVER, perTx: 5n, perDay: 20n }])
    expect(view.cards).toHaveLength(1)
    expect(view.cards[0]!.commitment.equals(new Fr(9n))).toBe(true)
    expect(view.requests).toEqual([{ amount: 4n, due: 1234n }])
  })
})
