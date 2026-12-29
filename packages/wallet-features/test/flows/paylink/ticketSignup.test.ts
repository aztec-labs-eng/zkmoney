import { beforeEach, describe, expect, it } from "vitest"
import type { SignedTermsResponse } from "@obsidion/core/types"
import {
  createRegistrations,
  createSipaDeposits,
  currentRegistration,
  encodeRecord,
  loadedRegistrations,
  memoryBackend,
  memoryStore,
  openDatabase,
  peekTicketSignup,
  type PendingRegistrationRecord,
  registrationId,
  stashTicketSignup,
  type TicketDevice,
  type TicketDeviceKeys,
  type TicketSignupAttempt,
  type TicketSignupStash,
} from "@obsidion/front-core/headless"
import {
  beginTicketAccount,
  boundTicketAccount,
  retagTicketAccount,
  settleTicketClaim,
  ticketAccountFor,
  ticketSignupAttempt,
  ticketSplitQuote,
} from "../../../src/flows/paylink/ticketSignup"
import { PAYLINK_FRAGMENT } from "../../fixtures/scanPayloads"

const ACCOUNT = { credentialId: "made", l2Address: `0x${"ab".repeat(32)}` }

/** A device whose keys are its database's own entries, so each commit shows in them. */
function ticketDevice(): TicketDevice {
  const backend = memoryBackend()
  const keys = { ticketSignups: backend.entries, ticketSpent: null, loaded: true }
  return { database: openDatabase(backend), device: memoryStore<TicketDeviceKeys>(keys).readonly }
}

describe("a ticket signup's account binding", () => {
  it("binds the account its creation saved, which a retry continues under the tag it claims", async () => {
    const own = ticketDevice()
    const signupUnsaved = expect.objectContaining({ code: "onboarding.signupUnsaved" })
    expect(() => ticketAccountFor(own, "rp", PAYLINK_FRAGMENT, ACCOUNT.l2Address)).toThrow(
      signupUnsaved,
    )
    const { attempt, complete } = await beginTicketAccount(own, "rp", PAYLINK_FRAGMENT, "alice")
    expect(ticketSignupAttempt(own, "rp", PAYLINK_FRAGMENT)).toEqual(attempt)
    expect(() => boundTicketAccount(own, "rp", PAYLINK_FRAGMENT)).toThrow(
      expect.objectContaining({ code: "onboarding.passkeyUnfinished" }),
    )
    await complete(ACCOUNT)
    const bound = ticketAccountFor(own, "rp", PAYLINK_FRAGMENT, `0x${"AB".repeat(32)}`)
    expect(bound).toEqual({ ...ACCOUNT, tag: "alice" })
    expect(() => ticketAccountFor(own, "rp", PAYLINK_FRAGMENT, `0x${"cd".repeat(32)}`)).toThrow(
      signupUnsaved,
    )
    let commits = 0
    own.database.onCommit(() => void commits++)
    await retagTicketAccount(own, "rp", PAYLINK_FRAGMENT, bound, "alice")
    expect(commits).toBe(0)
    await retagTicketAccount(own, "rp", PAYLINK_FRAGMENT, bound, "bob")
    expect(boundTicketAccount(own, "rp", PAYLINK_FRAGMENT)).toEqual({ ...ACCOUNT, tag: "bob" })
  })

  it("clears the attempt a closed prompt left before it begins again, and refuses its late completion", async () => {
    const own = ticketDevice()
    const first = await beginTicketAccount(own, "rp", PAYLINK_FRAGMENT, "alice")
    const seen: (TicketSignupAttempt | null)[] = []
    const second = await beginTicketAccount(own, "rp", PAYLINK_FRAGMENT, "bob", {
      restarting: first.attempt.attemptId,
      onAttempt: (attempt) => seen.push(attempt),
    })
    expect(seen).toEqual([null, second.attempt])
    await expect(first.complete(ACCOUNT)).rejects.toMatchObject({
      code: "onboarding.attemptInactive",
    })
    await second.complete(ACCOUNT)
    expect(boundTicketAccount(own, "rp", PAYLINK_FRAGMENT)).toEqual({ ...ACCOUNT, tag: "bob" })
  })
})

describe("settleTicketClaim", () => {
  const tab = new Map<string, string>()
  const tabStash = {
    get: (key: string) => tab.get(key) ?? null,
    set: (key: string, value: string) => void tab.set(key, value),
    remove: (key: string) => void tab.delete(key),
  }
  beforeEach(() => tab.clear())
  const SIPA = `0x${"0".repeat(38)}c3`
  const open = {
    account: `0x${"0".repeat(38)}aa`,
    sipaAddress: SIPA,
    nameHash: `0x${"77".repeat(32)}`,
    l2Address: ACCOUNT.l2Address,
    tag: "alice",
    l1ChainId: 11155111,
    depositToken: `0x${"bb".repeat(20)}`,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: 1_700_000_000_000,
  } as PendingRegistrationRecord

  /** A session with one open registration, and this tab's marker for the link, if any. */
  async function session(marker?: Partial<TicketSignupStash>) {
    const database = openDatabase(memoryBackend())
    const prefix = "webwallet.ns."
    const db = database.scoped(prefix)
    const now = () => 1_700_000_000_000
    const deposits = createSipaDeposits({ db, account: true, now })
    const registrations = createRegistrations({
      db,
      legacy: database,
      deposits,
      account: true,
      now,
    })
    await registrations.ready
    await db.write(async (w) =>
      w.put(`acct/registrations/${registrationId(SIPA)}`, encodeRecord(open)),
    )
    if (marker)
      stashTicketSignup(tabStash, {
        fragment: PAYLINK_FRAGMENT,
        schedule: { fee: "1", minDeposit: "0" },
        ...marker,
      })
    const own = {
      registrations,
      database,
      namespace: { prefix },
      identity: memoryStore({ value: null }).readonly,
      page: { platform: { storage: { tabStash } } },
    } as unknown as Parameters<typeof settleTicketClaim>[0]
    const openRecord = () => currentRegistration(loadedRegistrations(registrations))
    return { own, openRecord }
  }
  const PRICED: SignedTermsResponse = {
    fee: "1",
    minDeposit: "0",
    nonce: "1",
    deadline: "0",
    signature: "0x01",
    reduced: true,
    ticket: false,
  }
  const DEPOSIT = { fragment: PAYLINK_FRAGMENT, amount: 9n, proverTip: 0n }

  it.each([
    [
      "keeps a paid link whose claim pays the deposit",
      { paid: true as const },
      { claim: { terms: PRICED }, depositLink: DEPOSIT },
      false,
      true,
    ],
    [
      "hands Home a paid link that cannot cover the name",
      { paid: true as const },
      { claim: { terms: PRICED } },
      false,
      false,
    ],
    [
      "keeps a ticket its terms fund",
      {},
      { claim: { terms: { ...PRICED, ticket: true } } },
      false,
      true,
    ],
    [
      "hands Home the link once tickets paused",
      {},
      { claim: { terms: PRICED }, ticketUnavailable: true as const },
      true,
      false,
    ],
    [
      "does nothing with no marker on the tab",
      undefined,
      { claim: { terms: PRICED } },
      false,
      false,
    ],
  ])("%s", async (_, marker, outcome, paused, kept) => {
    const { own, openRecord } = await session(marker)
    expect(await settleTicketClaim(own, outcome)).toBe(paused)
    expect(peekTicketSignup(tabStash) !== null).toBe(kept)
    expect(openRecord()?.sipaAddress).toBe(SIPA)
  })

  it("abandons the registration terms no ticket funds while tickets run, and keeps the link", async () => {
    const { own, openRecord } = await session({})
    await expect(settleTicketClaim(own, { claim: { terms: PRICED } })).rejects.toMatchObject({
      code: "registration.ticketRefused",
    })
    expect(openRecord()).toBeNull()
    expect(peekTicketSignup(tabStash)).not.toBeNull()
  })
})

describe("ticketSplitQuote", () => {
  const DAI = 10n ** 18n
  const read = {
    stash: {
      fragment: PAYLINK_FRAGMENT,
      schedule: { fee: "1", minDeposit: "0" },
      amount: (20n * DAI).toString(),
    },
    schedule: { fee: 2n * DAI, min: 3n * DAI },
    sweepFee: DAI,
    proverTip: DAI / 2n,
    withdrawalFee: DAI / 4n,
    beforePasskey: false,
    waived: false,
  }

  it("splits the whole note into the tag's price, the fees and what the person receives", () => {
    const quote = ticketSplitQuote(read)
    expect(quote).toMatchObject({ covers: true, tagFee: DAI, provingFee: DAI / 2n })
    const { youReceive, returned, tagFee, networkFee, provingFee } = quote!
    expect(youReceive! + returned + tagFee! + networkFee + provingFee).toBe(20n * DAI)
  })

  it("quotes nothing while a figure is missing", () => {
    expect(ticketSplitQuote({ ...read, withdrawalFee: undefined })).toBeUndefined()
  })
})
