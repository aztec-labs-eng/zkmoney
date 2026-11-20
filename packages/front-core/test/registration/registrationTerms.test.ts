// @vitest-environment node
/** The terms a registration's record carries, and the writes that change them. */
import { beforeEach, describe, expect, it } from "vitest"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import type { SignedTermsResponse } from "@obsidion/core/types"
import { registrationOffer } from "../../src/core/registration/registrationAsk"
import {
  commitRegistrationProverTip,
  loadRegistrationTerms,
  rememberReissuedClaim,
} from "../../src/core/registration/registrationTerms"
import { openDatabase, type Database } from "../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../src/engine/store/memoryBackend"
import { encodeRecord, loadRecords } from "../../src/engine/store/persistentStore"
import {
  registrationId,
  type PendingRegistrationRecord,
  type RegistrationTerms,
} from "../../src/engine/registration/registrationRecord"
import {
  createRegistrations,
  registrationAt,
  type RegistrationStore,
} from "../../src/engine/registration/registrations"
import { createSipaDeposits } from "../../src/engine/deposits/sipaDeposits"
import { pendingRegistration, REG } from "../__test-helpers__/registrationFixtures"

const { account: ACCOUNT, sipaAddress: SIPA } = REG
const OTHER_SIPA = "0x00000000000000000000000000000000000000c9"
const RANDOM = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag
/** Where a signed schedule a claim brings goes: nothing here reports one. */
const unreported = () => {}

/** The earned schedule as the claim server signs it, valid past any test. */
const earnedTerms = (over: Partial<SignedTermsResponse> = {}): SignedTermsResponse => ({
  fee: String(RANDOM.fee),
  minDeposit: String(RANDOM.min),
  nonce: "1",
  deadline: "4102444800",
  signature: "0x00",
  reduced: true,
  ticket: false,
  ...over,
})

/** One account's registrations, over a fresh in-memory database each test. */
let backend: MemoryBackend
let db: Database
let registrations: RegistrationStore
beforeEach(async () => {
  backend = memoryBackend()
  const page = openDatabase(backend)
  db = page.scoped("obsidion.ns.")
  const deposits = createSipaDeposits({ db, account: true, now: () => Date.now() })
  registrations = createRegistrations({
    db,
    legacy: page,
    deposits,
    account: true,
    now: () => Date.now(),
  })
  await registrations.ready
})

/** Saves `record` as is, past every fence the transition keeps: a fixture's state. */
const seedRegistration = (record: PendingRegistrationRecord) =>
  db.write(async (w) =>
    w.put(`acct/registrations/${registrationId(record.sipaAddress)}`, encodeRecord(record)),
  )

/** The record at `sipa`, once the records load. */
const storedRegistration = async (sipa: string) =>
  registrationAt(await loadRecords(registrations.view), sipa)

/** Seeds a record with `terms`, and reads back what the store holds after `write`. */
async function after(
  terms: RegistrationTerms,
  write: (record: PendingRegistrationRecord) => unknown,
  over: Partial<PendingRegistrationRecord> = {},
) {
  const record = pendingRegistration({ fee: "1", terms, ...over })
  await seedRegistration(record)
  await write(record)
  // The terms writes commit on their own; the next read follows the last one.
  await new Promise((r) => setTimeout(r, 0))
  return (await storedRegistration(SIPA))?.terms
}

describe("a re-issued claim against the stored quote", () => {
  const stored = { deadline: 100, fee: "1", minDeposit: "10", feeWaived: true, proverTip: "7" }

  it("replaces the schedule when the claim prices the committed fee", async () => {
    const claim = {
      hold: { deadline: "500" },
      terms: earnedTerms({ fee: "1", minDeposit: "9", reduced: false }),
    }
    expect(
      await after(stored, (r) => rememberReissuedClaim(registrations, r, claim, unreported)),
    ).toEqual({
      ...stored,
      deadline: 500,
      minDeposit: "9",
      feeWaived: false,
    })
  })

  it("refreshes only the deadline when the claim carries no schedule", async () => {
    // Silence is not evidence the signed schedule was wrong.
    expect(
      await after(stored, (r) =>
        rememberReissuedClaim(registrations, r, { hold: { deadline: "500" } }, unreported),
      ),
    ).toEqual({
      ...stored,
      deadline: 500,
    })
  })

  it("keeps the stored quote when the claim prices another fee", async () => {
    const claim = { hold: { deadline: "500" }, terms: earnedTerms({ fee: "2" }) }
    expect(
      await after(stored, (r) => rememberReissuedClaim(registrations, r, claim, unreported)),
    ).toEqual(stored)
  })

  it("keeps the campaign expectation through a renewal", async () => {
    const claim = { hold: { deadline: "500" }, terms: earnedTerms({ fee: "1", reduced: false }) }
    expect(
      await after({ deadline: 0, earnedExpected: true }, (r) =>
        rememberReissuedClaim(registrations, r, claim, unreported),
      ),
    ).toMatchObject({ earnedExpected: true, deadline: 500 })
  })
})

describe("a link-funded registration's binding", () => {
  const bound = {
    deadline: 1_000,
    fee: "1",
    minDeposit: "0",
    feeWaived: true,
    paylinkFunded: true,
    paylinkId: "id:link",
  }

  it("blocks on a renewal the link cannot pay, holds through one with no schedule, lifts on a ticket", async () => {
    const record = pendingRegistration({ fee: "1", terms: bound })
    await seedRegistration(record)
    const read = async () => (await storedRegistration(SIPA))!
    const settle = () => new Promise((r) => setTimeout(r, 0))
    const refused = rememberReissuedClaim(
      registrations,
      record,
      { hold: { deadline: "1300" }, terms: earnedTerms({ fee: "1", minDeposit: "0" }) },
      unreported,
    )
    await settle()
    expect(refused.ticketRefused).toBe(true)
    expect(registrationOffer((await read()).terms)).toMatchObject({
      funding: "paylink",
      blocked: true,
    })
    expect(
      rememberReissuedClaim(registrations, await read(), { hold: { deadline: "1400" } }, unreported)
        .ticketRefused,
    ).toBe(false)
    await settle()
    expect((await read()).terms).toMatchObject({ deadline: 1400, paylinkBlocked: true })
    const renewed = rememberReissuedClaim(
      registrations,
      await read(),
      {
        hold: { deadline: "1500" },
        terms: earnedTerms({ fee: "1", minDeposit: "0", ticket: true }),
      },
      unreported,
    )
    await settle()
    expect(renewed.ticketRefused).toBe(false)
    expect((await read()).terms?.paylinkBlocked).toBe(false)
    expect(registrationOffer((await read()).terms)).toMatchObject({
      funding: "paylink",
      blocked: false,
    })
  })

  it("blocks on a renewal pricing another fee, keeping the stored quote", async () => {
    const claim = { hold: { deadline: "1300" }, terms: earnedTerms({ fee: "2", ticket: true }) }
    expect(
      await after(bound, (r) => rememberReissuedClaim(registrations, r, claim, unreported)),
    ).toEqual({
      ...bound,
      paylinkBlocked: true,
    })
  })
})

describe("the terms actions", () => {
  it("commit a review's tip and speed with the withdrawal fee that priced them", async () => {
    const terms = { deadline: 1 }
    expect(
      await after(terms, (r) => commitRegistrationProverTip(registrations, r, 4n, "faster", 7n)),
    ).toEqual({
      deadline: 1,
      proverTip: "4",
      speed: "faster",
      withdrawalFee: "7",
    })
  })

  it("resolve a tip's commit once it is saved, and reject when the save fails", async () => {
    const record = pendingRegistration({ terms: { deadline: 1 } })
    await seedRegistration(record)
    await commitRegistrationProverTip(registrations, record, 4n, "faster", 7n)
    expect(loadRegistrationTerms(registrations, ACCOUNT)).toMatchObject({ proverTip: "4" })
    backend.failing.commits = true
    await expect(
      commitRegistrationProverTip(registrations, record, 5n, "faster", 7n),
    ).rejects.toThrow()
  })

  it("are read by both halves of what the quote priced, never by the account alone", async () => {
    await seedRegistration(pendingRegistration({ tag: "taga", terms: { deadline: 1 } }))
    await seedRegistration(
      pendingRegistration({
        tag: "tagb",
        sipaAddress: OTHER_SIPA,
        startTime: 1,
        terms: { deadline: 2 },
      }),
    )
    expect(loadRegistrationTerms(registrations, ACCOUNT, "taga")).toEqual({ deadline: 1 })
    expect(loadRegistrationTerms(registrations, ACCOUNT, "tagb")).toEqual({ deadline: 2 })
    expect(loadRegistrationTerms(registrations, undefined, "taga")).toBeNull()
  })
})
