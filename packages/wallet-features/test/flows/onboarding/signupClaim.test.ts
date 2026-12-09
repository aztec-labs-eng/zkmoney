import { beforeEach, describe, expect, it } from "vitest"
import type { SignedTermsResponse } from "@obsidion/core/types"
import {
  createRegistrations,
  createSipaDeposits,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  peekClaimStash,
  peekTicketSignup,
  type PendingRegistrationRecord,
  stashClaimLink,
  stashTicketSignup,
} from "@obsidion/front-core/headless"
import {
  claimSignupTag,
  type SignupClaimDeps,
  type SignupClaimInput,
} from "../../../src/flows/onboarding/signupClaim"
import type { ClaimTagOutcome } from "../../../src/flows/onboarding/tagClaim"
import type { PastUserVerified } from "../../../src/registration/pastUser"

const tab = new Map<string, string>()
const tabStash = {
  get: (key: string) => tab.get(key) ?? null,
  set: (key: string, value: string) => void tab.set(key, value),
  remove: (key: string) => void tab.delete(key),
}
beforeEach(() => tab.clear())

const L2 = `0x${"cd".repeat(32)}`
const keys = { account: { getAddress: () => ({ toString: () => L2 }) } } as SignupClaimInput["keys"]
const VERIFIED: PastUserVerified = {
  account: `0x3f${"00".repeat(17)}a91c`,
  proof: "0x01",
  publicInputs: ["0x02", "0x03", "0x04", "0x05"],
}
const CUSTODY: ClaimTagOutcome = { kind: "custody", confirmed: true, oxideAccount: "0xoxide" }
const PRICED: SignedTermsResponse = {
  fee: "1",
  minDeposit: "0",
  nonce: "1",
  deadline: "0",
  signature: "0x01",
  reduced: true,
  ticket: false,
}
const pending = (terms: SignedTermsResponse, ticketUnavailable?: true): ClaimTagOutcome => ({
  kind: "pending",
  oxideAccount: "0xoxide",
  claim: { signature: "0x02", nonce: "2", deadline: "0", hold: { deadline: "0" }, terms },
  ...(ticketUnavailable && { ticketUnavailable }),
})

/**
 * A claim over a session with no registration, whose stub claim logs what it is handed and what
 * the tab holds then. The start logs the ticket's committed tip. A past user's link reads
 * unclaimed, with `vouchers` uses.
 */
async function claiming(outcome: ClaimTagOutcome, vouchers = 1) {
  const log: unknown[] = []
  const now = () => 1_700_000_000_000
  const database = openDatabase(memoryBackend())
  const db = database.scoped("webwallet.ns.")
  const deposits = createSipaDeposits({ db, account: true, now })
  const registrations = createRegistrations({ db, legacy: database, deposits, account: true, now })
  await registrations.ready
  const session = {
    wallet: fixed("wallet", {}),
    registrations,
    database,
    namespace: { prefix: "webwallet.ns." },
    identity: memoryStore({ value: null }).readonly,
    linkStatus: () => ({
      read: async () => ({ link: { status: "unclaimed", baseUnits: 10n, tokenAddress: "0xt" } }),
    }),
    linkVouchers: () => ({ read: async () => vouchers }),
    page: {
      now,
      chain: { oxideTuple: { read: () => (log.push("cache"), new Promise(() => {})) } },
      platform: { storage: { tabStash } },
    },
  } as unknown as SignupClaimDeps["session"]
  const pastUser = memoryStore<{ verified?: PastUserVerified }>({})
  const grants = new Map<string, string>()
  const deps: SignupClaimDeps = {
    session,
    handOff: () => (log.push("handOff"), session),
    front: {
      askRules: {} as never,
      grantPastUser: async () => (log.push("grant"), `granted-${grants.size + 1}`),
    },
    pastUser: { state: pastUser.readonly, setVerified: (verified) => pastUser.set({ verified }) },
    signup: {
      grantToken: (tag) => (tag === undefined ? undefined : grants.get(tag)),
      stashDrawnGrant: (tag, token) => void grants.set(tag, token),
    },
    claimTag: async (...[, , tag, , , , onStage, earned, , , ticket, deposit, route]) => {
      onStage?.("derive")
      const tip = peekTicketSignup(tabStash)?.proverTip
      const link = peekClaimStash(tabStash)
      log.push({ tag, earned, ticket: ticket?.fragment, deposit, route, tip, link })
      return outcome
    },
    fireOnboarding: (name) => log.push(name),
    onStage: (stage) =>
      log.push(stage ? `stage:${stage}` : `start:${peekTicketSignup(tabStash)?.proverTip}`),
    onClaimed: (account) => log.push(`claimed:${account}`),
  }
  return { deps, log, pastUser, grants }
}

const TICKET = {
  ticket: {
    speed: { tip: 9n, speed: "faster" as const, withdrawalFee: 3n, picks: 0 },
    record: () => null,
  },
}

describe("claimSignupTag", () => {
  const STAGES = ["stage:derive", "onboarding_oxide_stage"]
  const CONFIRMED = ["onboarding_tag_claimed", "cache", "claimed:0xoxide"]
  it.each([
    [
      "a ticket signup on the speed its tap committed",
      pending({ ...PRICED, ticket: true }),
      { route: "ticket" as const, ...TICKET },
      {},
      false,
      [...STAGES, { ticket: "f", route: "ticket", tip: "9", link: "f" }, "claimed:0xoxide"],
    ],
    [
      "a ticket signup that tickets paused, whose link Home claims",
      pending(PRICED, true),
      { route: "ticket" as const, ...TICKET },
      {},
      true,
      [...STAGES, { ticket: "f", link: "f" }, "claimed:0xoxide"],
    ],
    [
      "a paid link's signup, whose link pays the deposit on the committed tip",
      CUSTODY,
      TICKET,
      { paid: true as const, amount: "100" },
      false,
      [
        ...STAGES,
        {
          ticket: undefined,
          deposit: expect.objectContaining({ amount: 100n, proverTip: 9n }),
          link: "f",
        },
        ...CONFIRMED,
      ],
    ],
    [
      "a drawn tag the chain confirmed, whose claim it caches",
      CUSTODY,
      { route: "random" as const },
      undefined,
      false,
      [...STAGES, { route: "random", link: null }, ...CONFIRMED],
    ],
    [
      "a refunded record's own tag again, with no progress, ticket or deposit",
      CUSTODY,
      { replacing: { refunded: { tag: "old" } as PendingRegistrationRecord }, ...TICKET },
      {},
      false,
      [
        { tag: "old", earned: true, ticket: undefined, deposit: undefined, link: "f" },
        "claimed:0xoxide",
      ],
    ],
  ])("claims %s, in the flow's order", async (_, outcome, input, marker, paused, after) => {
    if (marker)
      stashTicketSignup(tabStash, {
        fragment: "f",
        schedule: { fee: "1", minDeposit: "0" },
        ...marker,
      })
    const { deps, log } = await claiming(outcome)
    const claimed = await claimSignupTag(deps, {
      keys,
      handle: () => (log.includes("handOff") ? "alice" : "early"),
      earned: () => false,
      ...input,
    })
    expect(claimed).toEqual({ outcome, paused })
    expect(log).toEqual([
      `start:${marker ? "9" : undefined}`,
      "handOff",
      ...after.map((entry) =>
        typeof entry === "string"
          ? entry
          : expect.objectContaining({ tag: "alice", earned: false, ...entry }),
      ),
    ])
  })

  it("names the account before it refuses terms no ticket funds", async () => {
    stashTicketSignup(tabStash, { fragment: "f", schedule: { fee: "1", minDeposit: "0" } })
    const { deps, log } = await claiming(pending(PRICED))
    const claim = claimSignupTag(deps, {
      keys,
      handle: () => "alice",
      earned: () => false,
      ...TICKET,
    })
    await expect(claim).rejects.toMatchObject({ code: "registration.ticketRefused" })
    expect(log.at(-1)).toBe("claimed:0xoxide")
  })

  it.each([
    [
      "pays the deposit with a voucher, and enters the tab once the claim named it",
      1,
      undefined,
      { fragment: "pl", amount: 10n, proverTip: 0n, pastUser: true },
      "pl",
    ],
    [
      "funds nothing without a voucher, and leaves the link for Home to claim",
      0,
      undefined,
      undefined,
      "pl",
    ],
    [
      "funds nothing while another link waits in the tab, which stays",
      1,
      "opened",
      undefined,
      "opened",
    ],
  ])(
    "spends a past user's grant on its tag, and its link %s",
    async (_, uses, waiting, deposit, held) => {
      if (waiting) stashClaimLink(tabStash, waiting)
      const { deps, log, pastUser } = await claiming(CUSTODY, uses)
      pastUser.set({ verified: { ...VERIFIED, fragment: "pl" } })
      await claimSignupTag(deps, {
        keys,
        handle: () => "first",
        route: "past_user",
        earned: () => log.includes("grant"),
      })
      expect(log).toContainEqual(
        expect.objectContaining({ deposit, earned: true, link: waiting ?? null }),
      )
      expect(peekClaimStash(tabStash)).toBe(held)
      expect(pastUser.get().verified).toMatchObject({ tag: "first", spent: true })
    },
  )

  it("draws a past user's grant once per tag, however often it claims", async () => {
    const { deps, pastUser, grants } = await claiming(CUSTODY)
    pastUser.set({ verified: VERIFIED })
    const input = { keys, handle: () => "first", route: "past_user" as const, earned: () => true }
    await claimSignupTag(deps, input)
    const spent = pastUser.get().verified
    await claimSignupTag(deps, input)
    expect(grants).toEqual(new Map([["first", "granted-1"]]))
    expect(pastUser.get().verified).toBe(spent)
  })
})
