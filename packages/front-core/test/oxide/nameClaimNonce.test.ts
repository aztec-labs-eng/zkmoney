// @vitest-environment node
/** The NameClaim's nonce names the L2 account, and a wallet finds its `r` again from the nonce alone. */
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { nameClaimNonce } from "@obsidion/sdk"
import type { NameClaimResponse } from "@obsidion/core/types"
import { toHex, type Hex } from "viem"
import { WalletError } from "../../src/engine/errors"
import { NAME_CLAIM_ATTEMPTS, nameClaimR, signNameClaim } from "../../src/oxide/nameClaimNonce"

const SECRET = { toString: () => `0x${"ab".repeat(32)}` }
const OTHER_SECRET = { toString: () => `0x${"ac".repeat(32)}` }
const USER = `0x${"1d".repeat(32)}` as Hex
const OTHER_USER = `0x${"1e".repeat(32)}` as Hex
const CLAIM = {
  nameHash: `0x${"11".repeat(32)}` as Hex,
  userAddress: `0x${"a1".repeat(20)}` as Hex,
}
const OTHER_NAME = `0x${"12".repeat(32)}` as Hex

const refusal = (reason: string) =>
  new WalletError("accountService.refused", "refused", {
    data: { status: "409", error: "refused", reason },
  })

/** An account service that refuses its first `taken` nonces, and signs over the next one. */
function accountService(taken: number, reason = "claim_nonce_taken") {
  const asked: Hex[] = []
  return {
    asked,
    signDomain: async (req: { nonce: Hex }) => {
      asked.push(req.nonce)
      if (asked.length <= taken) throw refusal(reason)
      return { nonce: BigInt(req.nonce).toString() } as NameClaimResponse
    },
  }
}

const user = (address: Hex) => AztecAddress.fromStringUnsafe(address)

/** What the Registry's log gives a restored wallet of `claim`. */
const found = (claim: NameClaimResponse) => ({
  nameHash: CLAIM.nameHash,
  nonce: BigInt(claim.nonce),
})

describe("signNameClaim", () => {
  it("signs over a nonce whose r the wallet finds again from its secret and the account", async () => {
    const service = accountService(0)
    const claim = await signNameClaim(service, SECRET, USER, CLAIM)
    const r = await nameClaimR(SECRET, user(USER), found(claim))
    expect(r).toBeDefined()
    expect(toHex(await nameClaimNonce(user(USER), r!))).toBe(service.asked[0])
  })

  it("asks over another nonce for another name, so a nonce one name spent never blocks the next", async () => {
    const service = accountService(0)
    await signNameClaim(service, SECRET, USER, CLAIM)
    await signNameClaim(service, SECRET, USER, { ...CLAIM, nameHash: OTHER_NAME })
    expect(service.asked[1]).not.toBe(service.asked[0])
  })

  it("asks over the same nonce whatever the case of the name hash", async () => {
    const service = accountService(0)
    const mixed = `0x${"aB".repeat(32)}` as Hex
    await signNameClaim(service, SECRET, USER, { ...CLAIM, nameHash: mixed })
    await signNameClaim(service, SECRET, USER, {
      ...CLAIM,
      nameHash: mixed.toLowerCase() as Hex,
    })
    expect(service.asked[1]).toBe(service.asked[0])
  })

  it("asks over the next attempt's nonce while a live claim holds the one it asked", async () => {
    const service = accountService(2)
    const claim = await signNameClaim(service, SECRET, USER, CLAIM)
    expect(new Set(service.asked).size).toBe(3)
    expect(BigInt(claim.nonce)).toBe(BigInt(service.asked[2]!))
    expect(await nameClaimR(SECRET, user(USER), found(claim))).toBeDefined()
  })

  it("gives up with the refusal once every attempt's nonce is held", async () => {
    const service = accountService(NAME_CLAIM_ATTEMPTS)
    await expect(signNameClaim(service, SECRET, USER, CLAIM)).rejects.toMatchObject({
      data: { reason: "claim_nonce_taken" },
    })
    expect(service.asked).toHaveLength(NAME_CLAIM_ATTEMPTS)
  })

  it("passes any other refusal on at once", async () => {
    const service = accountService(1, "claim_conflict")
    await expect(signNameClaim(service, SECRET, USER, CLAIM)).rejects.toMatchObject({
      data: { reason: "claim_conflict" },
    })
    expect(service.asked).toHaveLength(1)
  })
})

describe("nameClaimR", () => {
  it.each([
    ["another account", SECRET, OTHER_USER, CLAIM.nameHash],
    ["another wallet", OTHER_SECRET, USER, CLAIM.nameHash],
    ["another name", SECRET, USER, OTHER_NAME],
  ])("finds no r for a nonce made for %s", async (_, secret, address, nameHash) => {
    const service = accountService(0)
    const claim = await signNameClaim(service, SECRET, USER, CLAIM)
    const logged = { nameHash, nonce: BigInt(claim.nonce) }
    expect(await nameClaimR(secret, user(address), logged)).toBeUndefined()
  })
})
