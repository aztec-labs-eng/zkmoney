// @vitest-environment node
/** The page's past-user check over a tab stash, a signer and a prover standing in for the front's. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  CLAIM_STASH_KEY,
  createClaims,
  passThroughScreener,
  pastUserClaimLink,
  type AddressScreener,
  type TabStash,
} from "@obsidion/front-core/headless"
import { createPastUser, type PastUserProver } from "../../../src/flows/registration/pastUserCheck"
import type { PastUserProof } from "../../../src/flows/registration/pastUserClaim"
import type { PastUserLinkStatus } from "../../../src/registration/pastUser"

const LINK = "c2VjcmV0LWxpbms"
const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
/** A signed-in account whose keys the session holds. */
const ACCOUNT = {
  getAddress: () => ({ toString: () => OWNER }),
  getAuthProvider: () => authProvider,
} as never
const OLD = `0x3f${"00".repeat(17)}a91c` as const
const OWNER = "0xowner"
const PROOF: PastUserProof = { proof: "0xaa", publicInputs: ["0x01", "0x02", "0x03", "0x04"] }

/** The **Session**'s link reads, each finding the link `status`. */
const linkStatusOf = (status: string) =>
  (() => ({
    read: async () => ({ link: { status }, missed: false }),
  })) as unknown as PastUserLinkStatus
const OPEN = linkStatusOf("unclaimed")
/** Link reads that fail. */
const UNREAD = (() => ({
  read: async () => {
    throw new Error("node down")
  },
})) as unknown as PastUserLinkStatus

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
    prove = async () => ({ listed: true, ...PROOF }),
    proveForGrant = async () => ({ listed: false }),
    claims = createClaims(),
    screener = passThroughScreener,
    reports = [],
  }: {
    sign?: (account: Hex) => Promise<Hex>
    prove?: PastUserProver["prove"]
    proveForGrant?: PastUserProver["proveForGrant"]
    claims?: ReturnType<typeof createClaims>
    screener?: AddressScreener
    /** Each onboarding event the check sends. */
    reports?: [string, unknown][]
  } = {},
) {
  return createPastUser(
    stashOf(saved),
    sign,
    { prove, proveForGrant },
    { sessionKeys: async () => ({ secretKey: new Fr(1n), authProvider } as never) },
    { accountServiceUrl: "https://account.test", accountServiceTestMode: true },
    () => Date.now(),
    { isRejection: () => false },
    claims,
    screener,
    { onboardingEvent: (name, props) => void reports.push([name, props]) },
  )
}

/**
 * The account service answers a claim with `status` and `body`, and a link request with `link`, or
 * fails it when `link` is null. Returns the URLs it was asked.
 */
const accountAnswers = (status: number, body: object, link: object | null = {}) => {
  const asked: string[] = []
  vi.stubGlobal("fetch", async (url: string | URL) => {
    asked.push(String(url))
    return String(url).endsWith("/eligibility/link")
      ? new Response(JSON.stringify(link ?? {}), { status: link ? 200 : 503 })
      : new Response(JSON.stringify(body), { status })
  })
  return asked
}

afterEach(() => vi.unstubAllGlobals())

describe("past-user check", () => {
  it("reopens its closed modal when it ends, its error a code", async () => {
    const pastUser = pastUserOf()
    pastUser.setOpen(false)
    await pastUser.check(OLD, undefined, OPEN)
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

  it("hands another browser a link that opens the check again, only from a tab that passed it", () => {
    const pastUser = pastUserOf()
    const home = "https://wallet.zk.money/?invite=abcd"
    expect(pastUser.handOff(home, undefined)).toBe(home)
    const handed = pastUser.handOff(home, { account: OLD, ...PROOF })
    const next = pastUserOf()
    expect(next.openFromUrl(new URL(handed))?.href).toBe(home)
    expect(next.state.get().open).toBe(true)
  })

  it.each([
    [
      "keeps a listed wallet's owner-less proof, and stashes its paylink for the link's signup",
      { link: `https://wallet.zk.money/link#${LINK}` },
      "confirmed",
      { account: OLD, ...PROOF, fragment: LINK },
      true,
    ],
    [
      "keeps only the paylink, and recalls only it, for a proof spent before",
      { link: `https://wallet.zk.money/link#${LINK}`, spent: true },
      "linked",
      { account: OLD, ...PROOF, fragment: LINK, spent: true },
      false,
    ],
    [
      "ends as claimed, keeping nothing, for a proof spent before with no paylink",
      { spent: true },
      "claimed",
      null,
      false,
    ],
  ] as const)("%s", async (_, answer, step, kept, stashed) => {
    accountAnswers(200, {}, answer)
    const saved = new Map<string, string>()
    const pastUser = pastUserOf(saved, {
      sign: async () => "0x5151",
      proveForGrant: async () => ({ listed: true, ...PROOF }),
    })
    await pastUser.check(OLD, undefined, OPEN)
    expect(pastUser.current(undefined)).toEqual({ step, account: OLD })
    expect(JSON.parse(saved.get("zkm.pastUserVerified.v2") ?? "null")).toEqual(kept)
    expect(pastUserOf(saved).current(undefined).step).toBe(kept ? step : "connect")
    expect(pastUserClaimLink(stashOf(saved), LINK)).toBe(stashed)
  })

  it("ends as not found when the wallet is off the list", async () => {
    const saved = new Map<string, string>()
    const reports: [string, unknown][] = []
    const pastUser = pastUserOf(saved, { sign: async () => "0x5151", reports })
    await pastUser.check(OLD, undefined, OPEN)
    expect(pastUser.current(undefined)).toEqual({ step: "not_found", account: OLD })
    expect(reports).toEqual([["past_user_check", { outcome: "not_found", link: false }]])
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
    const saved = new Map([["zkm.pastUserVerified.v2", JSON.stringify(verified)]])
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
    await pastUser.check(OLD, undefined, OPEN)
    expect(pastUser.current(undefined)).toEqual({ step: "not_found", account: OLD })
  })

  it.each([
    ["a signed-out visitor", undefined, false, 200],
    ["an unfinished account", ACCOUNT, false, 409],
    ["a registered account", ACCOUNT, true, 200],
  ] as const)(
    "ends the spent check of %s as claimed, offering nothing, when its paylink was claimed",
    async (_, account, registered, status) => {
      accountAnswers(
        status,
        status === 409 ? { error: "past_user_claimed" } : { status: "repeat" },
        { link: `https://wallet.zk.money/link#${LINK}`, spent: true },
      )
      const saved = new Map<string, string>()
      const claims = createClaims()
      const pastUser = pastUserOf(saved, {
        sign: async () => "0x5151",
        proveForGrant: async () => ({ listed: true, ...PROOF }),
        claims,
      })
      await pastUser.check(OLD, account, linkStatusOf("claimed"), registered)
      expect(pastUser.current(account && OWNER)).toMatchObject({ step: "claimed", account: OLD })
      expect(pastUser.state.get()).toMatchObject({ verified: undefined, open: true })
      expect(saved.get(CLAIM_STASH_KEY)).toBeUndefined()
      expect(claims.state.get().requested).toBeNull()
    },
  )

  it.each([
    ["no paylink is left", {}, undefined],
    ["another link waits in the tab", { link: `https://wallet.zk.money/link#${LINK}` }, "other"],
  ] as const)(
    "closes a registered account's check, showing nothing, when %s",
    async (_, link, waiting) => {
      accountAnswers(200, { status: "created" }, link)
      const saved = new Map<string, string>(waiting ? [[CLAIM_STASH_KEY, waiting]] : [])
      const pastUser = pastUserOf(saved, { sign: async () => "0x5151" })
      pastUser.setOpen(true)
      await pastUser.check(OLD, ACCOUNT, OPEN, true)
      expect(pastUser.state.get()).toMatchObject({ running: false, open: false })
      expect(pastUser.current(OWNER)).toMatchObject({ step: "connect" })
      expect(saved.get(CLAIM_STASH_KEY)).toBe(waiting)
    },
  )

  it("ends an unfinished account's spent check as claimed when its paylink cannot enter the tab", async () => {
    accountAnswers(
      409,
      { error: "past_user_claimed" },
      { link: `https://wallet.zk.money/link#${LINK}` },
    )
    const saved = new Map([[CLAIM_STASH_KEY, "other"]])
    const pastUser = pastUserOf(saved, { sign: async () => "0x5151" })
    await pastUser.check(OLD, ACCOUNT, OPEN)
    expect(pastUser.state.get()).toMatchObject({ running: false, open: true })
    expect(pastUser.current(OWNER)).toEqual({ step: "claimed", account: OLD, owner: OWNER })
    expect(saved.get(CLAIM_STASH_KEY)).toBe("other")
  })

  it.each([
    ["a registered account", ACCOUNT, true, "linked"],
    ["an unfinished account", ACCOUNT, false, "linked"],
    ["a signed-out visitor", undefined, false, "confirmed"],
  ] as const)(
    "fails the check of %s when its paylink is unread, and a retry reads it",
    async (_, account, registered, step) => {
      accountAnswers(200, { status: "created" }, null)
      const saved = new Map<string, string>()
      const pastUser = pastUserOf(saved, {
        sign: async () => "0x5151",
        proveForGrant: async () => ({ listed: true, ...PROOF }),
      })
      await pastUser.check(OLD, account, OPEN, registered)
      const owner = account && OWNER
      expect(pastUser.state.get()).toMatchObject({
        running: false,
        open: true,
        verified: undefined,
      })
      expect(pastUser.current(owner)).toMatchObject({ error: "pastUser.unchecked" })
      expect(pastUserOf(saved).current(owner)).toEqual({ step: "connect" })
      pastUser.reset(owner)
      expect(pastUser.current(owner)).toMatchObject({ step: "connect" })
      // The first attempt spent the proof, so the retry's claim is refused as spent.
      accountAnswers(
        409,
        { error: "past_user_claimed" },
        { link: `https://wallet.zk.money/link#${LINK}` },
      )
      await pastUser.check(OLD, account, OPEN, registered)
      expect(pastUser.current(owner)).toEqual({ step, account: OLD, ...(owner ? { owner } : {}) })
      // An account's check stashes the paylink; a visitor's keeps it for signup.
      const offered = owner ? saved.get(CLAIM_STASH_KEY) : pastUser.state.get().verified?.fragment
      expect(offered).toBe(LINK)
    },
  )

  it.each([
    ["a read finds unclaimed", OPEN, true],
    ["a failed read leaves unknown", UNREAD, false],
  ] as const)(
    "ends a registered account's check on its paylink, which %s, stashed and offered to Home, spending nothing",
    async (_, linkStatus, link) => {
      const asked = accountAnswers(
        200,
        { status: "repeat" },
        { link: `https://wallet.zk.money/link#${LINK}` },
      )
      const saved = new Map<string, string>()
      const claims = createClaims()
      const reports: [string, unknown][] = []
      const pastUser = pastUserOf(saved, { sign: async () => "0x5151", claims, reports })
      await pastUser.check(OLD, ACCOUNT, linkStatus, true)
      expect(pastUser.current(OWNER)).toMatchObject({ step: "linked", account: OLD })
      expect(reports).toEqual([["past_user_check", { outcome: "linked", link }]])
      expect(pastUser.state.get().open).toBe(true)
      expect(saved.get(CLAIM_STASH_KEY)).toBe(LINK)
      expect(pastUserClaimLink(stashOf(saved), LINK)).toBe(true)
      expect(claims.state.get().requested).toBe(LINK)
      expect(asked.some((url) => url.endsWith("/eligibility/claim"))).toBe(false)
    },
  )

  describe("screening the old wallet's address", () => {
    const checks = [
      ["a signed-out visitor", undefined, false],
      ["an unfinished account", ACCOUNT, false],
      ["a registered account", ACCOUNT, true],
    ] as const

    const SIGNED = "sign"
    const SCREENED = "screen"
    /** The check's signer, provers and account service, each recording whether it ran. */
    const recorded = (screener: AddressScreener) => {
      const ran: string[] = []
      const asked = accountAnswers(
        200,
        { status: "created" },
        { link: `https://wallet.zk.money/link#${LINK}` },
      )
      const saved = new Map<string, string>()
      const claims = createClaims()
      const pastUser = pastUserOf(saved, {
        sign: async () => (ran.push(SIGNED), "0x5151"),
        prove: async () => (ran.push("prove"), { listed: true, ...PROOF }),
        proveForGrant: async () => (ran.push("proveForGrant"), { listed: true, ...PROOF }),
        claims,
        screener,
      })
      return { ran, asked, saved, claims, pastUser }
    }

    it.each(checks)(
      "ends %s's check as blocked before the wallet signs, earning no tag and no paylink",
      async (_, account, registered) => {
        const screen = vi.fn(async () => ({ compliant: false as const }))
        const { ran, asked, saved, claims, pastUser } = recorded({ screen })
        await pastUser.check(OLD, account, OPEN, registered)
        const owner = account && OWNER
        expect(screen).toHaveBeenCalledWith(OLD)
        expect(pastUser.current(owner)).toEqual({
          step: "blocked",
          account: OLD,
          ...(owner ? { owner } : {}),
        })
        expect(pastUser.state.get()).toMatchObject({
          running: false,
          open: true,
          verified: undefined,
        })
        expect(ran).toEqual([])
        expect(asked).toEqual([])
        expect(saved.size).toBe(0)
        expect(claims.state.get().requested).toBeNull()
        expect(pastUserOf(saved).current(owner)).toEqual({ step: "connect" })
      },
    )

    it.each(checks)(
      "fails %s's check closed when the screener does not answer, and a retry goes on",
      async (_, account, registered) => {
        const screen = vi
          .fn<AddressScreener["screen"]>()
          .mockRejectedValueOnce(new Error("predicate unreachable"))
          .mockResolvedValue({ compliant: true })
        const { ran, asked, pastUser } = recorded({ screen })
        await pastUser.check(OLD, account, OPEN, registered)
        const owner = account && OWNER
        expect(pastUser.current(owner)).toMatchObject({
          step: "sign",
          account: OLD,
          error: "pastUser.unscreened",
        })
        expect(pastUser.state.get()).toMatchObject({ running: false, open: true })
        expect(ran).toEqual([])
        expect(asked).toEqual([])
        await pastUser.check(OLD, account, OPEN, registered)
        expect(screen).toHaveBeenCalledTimes(2)
        expect(pastUser.current(owner).error).toBeUndefined()
        expect(ran[0]).toBe(SIGNED)
        expect(asked.some((url) => url.endsWith("/eligibility/link"))).toBe(true)
      },
    )

    it.each([
      ["a signed-out visitor", undefined, false, "confirmed"],
      ["an unfinished account", ACCOUNT, false, "confirmed"],
      ["a registered account", ACCOUNT, true, "linked"],
    ] as const)(
      "screens %s's address once before it signs, and a compliant one goes on",
      async (_, account, registered, step) => {
        const screen = vi.fn(async () => (ran.push(SCREENED), { compliant: true as const }))
        const { ran, pastUser } = recorded({ screen })
        await pastUser.check(OLD, account, OPEN, registered)
        expect(screen).toHaveBeenCalledExactlyOnceWith(OLD)
        expect(ran.slice(0, 2)).toEqual([SCREENED, SIGNED])
        expect(pastUser.current(account && OWNER).step).toBe(step)
      },
    )
  })

  it("recalls an account's passed check only", () => {
    const saved = new Map([[`zkm.pastUserCheck.v2.${OWNER}`, JSON.stringify({ step: "check" })]])
    expect(pastUserOf(saved).recall(OWNER)).toEqual({
      step: "connect",
    })
    const passed = { step: "confirmed", account: OLD }
    saved.set(`zkm.pastUserCheck.v2.${OWNER}`, JSON.stringify(passed))
    expect(pastUserOf(saved).recall(OWNER)).toEqual(passed)
  })

  it("opens a fresh check over an account's kept pass, which a reload no longer recalls", () => {
    const passed = { step: "confirmed", account: OLD }
    const saved = new Map([[`zkm.pastUserCheck.v2.${OWNER}`, JSON.stringify(passed)]])
    const pastUser = pastUserOf(saved)
    pastUser.recheck(OWNER)
    expect(pastUser.state.get().open).toBe(true)
    expect(pastUser.current(OWNER)).toMatchObject({ step: "connect" })
    expect(pastUserOf(saved).recall(OWNER)).toEqual({ step: "connect" })
  })
})
