// @vitest-environment node
/** The page's past-user check over a tab stash, a signer and a prover standing in for the front's. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { createClaims, type TabStash } from "@obsidion/front-core/headless"
import { createPastUser, type PastUserProver } from "../../../src/flows/registration/pastUserCheck"
import type { PastUserProof } from "../../../src/flows/registration/pastUserClaim"

const LINK = "c2VjcmV0LWxpbms"

const OLD = `0x3f${"00".repeat(17)}a91c` as const
const OWNER = "0xowner"
const PROOF: PastUserProof = { proof: "0xaa", publicInputs: ["0x01", "0x02", "0x03", "0x04"] }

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
    { accountServiceUrl: "https://account.test", accountServiceTestMode: true },
    () => Date.now(),
    { isRejection: () => false },
    createClaims(),
  )
}

/** The account service answers a claim with `status` and `body`, and a link request with `link`. */
const accountAnswers = (status: number, body: object, link: object = {}) =>
  vi.stubGlobal("fetch", async (url: string | URL) =>
    String(url).endsWith("/eligibility/link")
      ? new Response(JSON.stringify(link), { status: 200 })
      : new Response(JSON.stringify(body), { status }),
  )

afterEach(() => vi.unstubAllGlobals())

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

  it("opens from a link that asks for it, and hands back the link without the ask", () => {
    const pastUser = pastUserOf()
    expect(pastUser.openFromUrl(new URL("https://wallet.zk.money/?invite=abcd"))).toBeUndefined()
    expect(pastUser.state.get().open).toBe(false)
    const bare = pastUser.openFromUrl(new URL("https://wallet.zk.money/?welcome-back&invite=abcd"))
    expect(bare?.href).toBe("https://wallet.zk.money/?invite=abcd")
    expect(pastUser.state.get().open).toBe(true)
  })

  it.each([
    [
      "keeps a listed wallet's owner-less proof, with its address's paylink",
      { link: `https://wallet.zk.money/link#${LINK}` },
      "confirmed",
      { account: OLD, ...PROOF, fragment: LINK },
    ],
    [
      "keeps only the paylink, and recalls only it, for a proof spent before",
      { link: `https://wallet.zk.money/link#${LINK}`, spent: true },
      "linked",
      { account: OLD, ...PROOF, fragment: LINK, spent: true },
    ],
    [
      "ends as claimed, keeping nothing, for a proof spent before with no paylink",
      { spent: true },
      "claimed",
      null,
    ],
  ] as const)("%s", async (_, answer, step, kept) => {
    accountAnswers(200, {}, answer)
    const saved = new Map<string, string>()
    const pastUser = pastUserOf(saved, {
      sign: async () => "0x5151",
      proveForGrant: async () => ({ listed: true, ...PROOF }),
    })
    await pastUser.check(OLD, undefined)
    expect(pastUser.current(undefined)).toEqual({ step, account: OLD })
    expect(JSON.parse(saved.get("zkm.pastUserVerified") ?? "null")).toEqual(kept)
    expect(pastUserOf(saved).current(undefined).step).toBe(kept ? step : "connect")
  })

  it("ends as not found when the wallet is off the list", async () => {
    const saved = new Map<string, string>()
    const pastUser = pastUserOf(saved, { sign: async () => "0x5151" })
    await pastUser.check(OLD, undefined)
    expect(pastUser.current(undefined)).toEqual({ step: "not_found", account: OLD })
    expect(pastUser.state.get()).toMatchObject({ verified: undefined, open: true })
    expect(saved.size).toBe(0)
  })

  it.each([
    ["as claimed, keeping nothing, without a paylink", { account: OLD }, "claimed", undefined],
    [
      "on its paylink, kept for the signup's deposit, with one",
      { account: OLD, ...PROOF, fragment: LINK, tag: "first", spent: true },
      "linked",
      { account: OLD, ...PROOF, fragment: LINK, spent: true },
    ],
  ] as const)("ends %s when a grant refuses the proof as spent", (_, verified, step, kept) => {
    const saved = new Map([["zkm.pastUserVerified", JSON.stringify(verified)]])
    const pastUser = pastUserOf(saved)
    pastUser.claimedAtGrant()
    expect(pastUser.state.get()).toMatchObject({ verified: kept, open: true })
    expect(pastUser.current(undefined).step).toBe(step)
    expect(pastUserOf(saved).current(undefined).step).toBe(kept ? step : "connect")
  })

  it("ends as not found when the wallet is off the list and its proof fails", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ error: "past_user_not_listed" }), { status: 404 }),
    )
    const pastUser = pastUserOf(new Map(), {
      sign: async () => "0x5151",
      proveForGrant: async () => {
        throw new Error("prover crashed")
      },
    })
    await pastUser.check(OLD, undefined)
    expect(pastUser.current(undefined)).toEqual({ step: "not_found", account: OLD })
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
