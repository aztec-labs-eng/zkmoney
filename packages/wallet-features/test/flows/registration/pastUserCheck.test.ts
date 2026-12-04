// @vitest-environment node
/** The page's past-user check over a tab stash, a signer and a prover standing in for the front's. */
import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import type { TabStash } from "@obsidion/front-core/headless"
import { createPastUser, type PastUserProver } from "../../../src/flows/registration/pastUserCheck"
import type { PastUserProof } from "../../../src/flows/registration/pastUserClaim"

const OLD = `0x3f${"00".repeat(17)}a91c` as const
const OWNER = "0xowner"
const PROOF: PastUserProof = {
  proof: "0xaa",
  publicInputs: ["0x01", "0x02", "0x03", "0x04", "0x05"],
}

/** A tab's stash over `saved`. */
const stashOf = (saved: Map<string, string>): TabStash => ({
  get: (key) => saved.get(key) ?? null,
  set: (key, value) => void saved.set(key, value),
  remove: (key) => void saved.delete(key),
})

/** The check over the tab's `saved` keys; by default no wallet signs and no proof is made. */
function pastUserOf(
  saved = new Map<string, string>(),
  {
    sign = async (): Promise<Hex> => {
      throw new Error("no wallet connected")
    },
    proveForGrant = async () => ({ listed: false }),
  }: {
    sign?: (account: Hex) => Promise<Hex>
    proveForGrant?: PastUserProver["proveForGrant"]
  } = {},
) {
  return createPastUser(
    stashOf(saved),
    sign,
    { prove: async () => ({ listed: false }), proveForGrant },
    { sessionKeys: async () => undefined },
    { accountServiceUrl: "", accountServiceTestMode: false },
    () => Date.now(),
    { isRejection: () => false },
  )
}

describe("past-user check", () => {
  it("reopens its closed modal when it ends, its error a code", async () => {
    const pastUser = pastUserOf()
    pastUser.setOpen(false)
    await pastUser.check(OLD, undefined)
    expect(pastUser.state.get()).toMatchObject({ running: false, open: true })
    expect(pastUser.current(undefined)).toEqual({
      step: "sign",
      account: OLD,
      error: "pastUser.unchecked",
    })
  })

  it("keeps a listed wallet's owner-less proof for the tab", async () => {
    const saved = new Map<string, string>()
    const pastUser = pastUserOf(saved, {
      sign: async () => "0x5151",
      proveForGrant: async () => ({ listed: true, ...PROOF }),
    })
    await pastUser.check(OLD, undefined)
    expect(pastUser.current(undefined)).toEqual({ step: "confirmed", account: OLD })
    expect(JSON.parse(saved.get("zkm.pastUserVerified") ?? "null")).toEqual({
      account: OLD,
      ...PROOF,
    })
  })

  it("drops a kept proof that lacks the address nullifier, so the check runs again", () => {
    const saved = new Map([
      [
        "zkm.pastUserVerified",
        JSON.stringify({ account: OLD, ...PROOF, publicInputs: PROOF.publicInputs.slice(0, 4) }),
      ],
    ])
    expect(pastUserOf(saved).state.get().verified).toBeUndefined()
    expect(pastUserOf(saved).current(undefined)).toEqual({ step: "connect" })
  })

  it("ends as not found when the wallet is off the list", async () => {
    const saved = new Map<string, string>()
    const pastUser = pastUserOf(saved, { sign: async () => "0x5151" })
    await pastUser.check(OLD, undefined)
    expect(pastUser.current(undefined)).toEqual({ step: "not_found", account: OLD })
    expect(pastUser.state.get()).toMatchObject({ verified: undefined, open: true })
    expect(saved.size).toBe(0)
  })

  it("ends as claimed when a grant refuses the proof as spent", () => {
    const saved = new Map([["zkm.pastUserVerified", JSON.stringify({ account: OLD, ...PROOF })]])
    const pastUser = pastUserOf(saved)
    expect(pastUser.current(undefined).step).toBe("confirmed")
    pastUser.claimedAtGrant()
    expect(pastUser.state.get()).toMatchObject({ verified: undefined, open: true })
    expect(pastUser.current(undefined).step).toBe("claimed")
    expect(pastUserOf(saved).current(undefined).step).toBe("connect")
  })

  it("recalls an account's passed check only", () => {
    const saved = new Map([[`zkm.pastUserCheck.${OWNER}`, JSON.stringify({ step: "check" })]])
    expect(pastUserOf(saved).recall(OWNER)).toEqual({
      step: "connect",
    })
    const passed = { step: "confirmed", account: OLD }
    saved.set(`zkm.pastUserCheck.${OWNER}`, JSON.stringify(passed))
    expect(pastUserOf(saved).recall(OWNER)).toEqual(passed)
  })
})
