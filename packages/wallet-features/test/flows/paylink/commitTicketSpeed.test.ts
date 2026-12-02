import { beforeEach, describe, expect, it } from "vitest"
import {
  createRegistrations,
  createSipaDeposits,
  encodeRecord,
  loadedRegistrations,
  memoryBackend,
  openDatabase,
  peekTicketSignup,
  type PendingRegistrationRecord,
  registrationId,
  stashTicketSignup,
} from "@obsidion/front-core/headless"
import { commitTicketSpeed } from "../../../src/flows/paylink/ticketContinuation"
import type { SpeedDecision } from "../../../src/paylink/registrationSpeed"
import { PAYLINK_FRAGMENT } from "../../fixtures/scanPayloads"

const SIPA = "0x00000000000000000000000000000000000000c3"
const seeded = {
  account: "0x00000000000000000000000000000000000000aa",
  sipaAddress: SIPA,
  nameHash: `0x${"77".repeat(32)}`,
  l2Address: `0x${"cd".repeat(32)}`,
  r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
  credentialId: "Y3JlZC1pZC0wMDE",
  tag: "alice",
  l1ChainId: 11155111,
  depositToken: `0x${"bb".repeat(20)}`,
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 1_700_000_000_000,
  terms: { deadline: 1_800_000_000, fee: "1", minDeposit: "5", proverTip: "1", speed: "standard" },
} as PendingRegistrationRecord
const decided: SpeedDecision = { tip: 9n, speed: "faster", withdrawalFee: 3n, picks: 1 }

const tab = new Map<string, string>()
const tabStash = {
  get: (key: string) => tab.get(key) ?? null,
  set: (key: string, value: string) => void tab.set(key, value),
  remove: (key: string) => void tab.delete(key),
}

/** One open registration, and this tab's marker for the link that pays it. */
async function world() {
  const root = openDatabase(memoryBackend())
  const db = root.scoped("webwallet.ns.")
  const now = () => 1_700_000_000_000
  const sipaDeposits = createSipaDeposits({ db, account: true, now })
  const registrations = createRegistrations({
    db,
    legacy: root,
    deposits: sipaDeposits,
    account: true,
    now,
  })
  await registrations.ready
  await db.write(async (w) => {
    w.put(`acct/registrations/${registrationId(SIPA)}`, encodeRecord(seeded))
  })
  stashTicketSignup(tabStash, {
    fragment: PAYLINK_FRAGMENT,
    schedule: { fee: "1", minDeposit: "5" },
  })
  const record = () => loadedRegistrations(registrations).find((r) => r.sipaAddress === SIPA)
  return { registrations, record }
}

beforeEach(() => tab.clear())

describe("commitTicketSpeed", () => {
  it("leaves the marker and the terms alone without a decision", async () => {
    const { registrations, record } = await world()
    await commitTicketSpeed(tabStash, registrations, record() ?? null, undefined)
    expect(peekTicketSignup(tabStash)).not.toHaveProperty("proverTip")
    expect(record()?.terms).toStrictEqual(seeded.terms)
  })

  it("commits the tap's tip, speed and fee to the marker and the registration's terms", async () => {
    const { registrations, record } = await world()
    await commitTicketSpeed(tabStash, registrations, record() ?? null, decided)
    expect(peekTicketSignup(tabStash)).toMatchObject({
      proverTip: "9",
      speed: "faster",
      withdrawalFee: "3",
    })
    expect(record()?.terms).toMatchObject({ proverTip: "9", speed: "faster", withdrawalFee: "3" })
  })

  it("keeps the tap on the marker alone when the caller has no record yet", async () => {
    const { registrations, record } = await world()
    await commitTicketSpeed(tabStash, registrations, null, decided)
    expect(peekTicketSignup(tabStash)).toMatchObject({ proverTip: "9", speed: "faster" })
    expect(record()?.terms).toStrictEqual(seeded.terms)
  })
})
