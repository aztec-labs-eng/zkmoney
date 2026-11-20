import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  decodeFlip,
  decodeTerms,
  flipRequestSecret,
  flipRequestTerms,
  flipTermsHash,
  sameTerms,
} from "../../../src/services/flipRequest/flipRequestTerms.js"
import { DRAND_EVMNET_GENESIS, SETTLE_DELAY } from "../../../src/services/doubler/doublerGame.js"

const REQUESTER = AztecAddress.fromBigIntUnsafe(1n)
const TOKEN = AztecAddress.fromBigIntUnsafe(2n)
const PAYER = AztecAddress.fromBigIntUnsafe(3n)

describe("flipRequestTerms", () => {
  it("opts a request in on drand evmnet's clock with the production settle delay", () => {
    expect(flipRequestTerms({ requester: REQUESTER, token: TOKEN, amount: 20_000_000n })).toEqual({
      requester: REQUESTER,
      token: TOKEN,
      amount: 20_000_000n,
      drandGenesis: DRAND_EVMNET_GENESIS,
      settleDelay: SETTLE_DELAY,
    })
  })

  it("refuses an any-amount request, which has nothing to double", () => {
    expect(() => flipRequestTerms({ requester: REQUESTER, token: TOKEN, amount: 0n })).toThrow(
      expect.objectContaining({ code: "flipRequest.invalid" }),
    )
  })

  // flip_request/src/test/flips.nr `terms_hash_vector` asserts the same value: the address a request derives here is
  // the contract's.
  it("hashes the terms as the contract does", async () => {
    const terms = flipRequestTerms({ requester: REQUESTER, token: TOKEN, amount: 20_000_000n })
    expect((await flipTermsHash(terms)).toString()).toBe(
      "0x1ecf6e57925df12872add66ae249219d22771584667659cd502470c524b9085d",
    )
  })

  it("moves the hash with every term", async () => {
    const base = flipRequestTerms({ requester: REQUESTER, token: TOKEN, amount: 20_000_000n })
    const hash = (await flipTermsHash(base)).toString()
    for (const changed of [
      { ...base, requester: PAYER },
      { ...base, token: PAYER },
      { ...base, amount: 20_000_001n },
      { ...base, drandGenesis: base.drandGenesis + 1n },
      { ...base, settleDelay: base.settleDelay + 1n },
    ])
      expect((await flipTermsHash(changed)).toString()).not.toBe(hash)
  })
})

describe("flipRequestSecret", () => {
  it("derives a request's keys from its id alone, under the FLRQ separator", async () => {
    expect((await flipRequestSecret(new Fr(0x1234n))).toString()).toBe(
      "0x1c40d9e619ea486e4bec76c3cb329e670a73df63e36e4725361429ec0bdaca1e",
    )
    expect((await flipRequestSecret(new Fr(0x1235n))).toString()).not.toBe(
      (await flipRequestSecret(new Fr(0x1234n))).toString(),
    )
  })
})

describe("decodeFlip", () => {
  it("reads the contract's outcomes", () => {
    const flip = (outcome: number) => decodeFlip({ stake: 40n, payer: PAYER, outcome }).status
    expect([0, 1, 2, 3].map(flip)).toEqual(["open", "pending", "heads", "tails"])
  })

  it("refuses an outcome the contract never writes", () => {
    expect(() => decodeFlip({ stake: 0n, payer: PAYER, outcome: 4 })).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
  })
})

describe("sameTerms", () => {
  it("tells the request's own terms from any other", () => {
    const terms = flipRequestTerms({ requester: REQUESTER, token: TOKEN, amount: 5n })
    const held = decodeTerms({
      requester: REQUESTER,
      token: TOKEN,
      amount: 5n,
      drand_genesis: DRAND_EVMNET_GENESIS,
      settle_delay: SETTLE_DELAY,
    })
    expect(sameTerms(terms, held)).toBe(true)
    expect(sameTerms(terms, { ...held, amount: 6n })).toBe(false)
  })
})
