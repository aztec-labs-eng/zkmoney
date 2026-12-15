import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { closeTestSession } from "../../../support/page"
import { setIdentity } from "../../../support/identity"
import {
  loadedRegistrations,
  loadRecords,
  registrationForFeed,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"

const IDENTITY = { address: `0x${"cd".repeat(32)}`, handle: "taga", claimedAt: 1 }

const { accountRecords } = await import("../../../support/registrationFixtures")
const { openTestSession } = await import("../../../support/session")
const { seedSipaDeposit, testSipaDeposits } = await import("../../../support/sipaDeposits")

const feedRegistration = () => {
  const session = openTestSession()
  return registrationForFeed({
    registrations: loadedRegistrations(session.registrations),
    sipaDeposits: session.sipaDeposits.view.get(),
    identity: session.identity.get().value,
  })
}

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const SIPA = "0x00000000000000000000000000000000000000c3"

const record = (over: Partial<PendingRegistrationRecord> = {}): PendingRegistrationRecord =>
  ({
    account: ACCOUNT,
    tag: "taga",
    nameHash: `0x${"77".repeat(32)}`,
    l2Address: IDENTITY.address,
    r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
    credentialId: "Y3JlZC1pZC0wMDE",
    l1ChainId: 11155111,
    sipaAddress: SIPA,
    fee: "1",
    beneficiary: ACCOUNT,
    depositToken: "0x00000000000000000000000000000000000000d4",
    broadcast: true,
    phase: "funded",
    retries: 0,
    startTime: Date.now(),
    fundedAt: Date.now(),
    ...over,
  } as PendingRegistrationRecord)

const seedDeposit = async (phase: string, amountAtomic = (15n * 10n ** 18n).toString()) => {
  await seedSipaDeposit({
    sipaAddress: SIPA,
    phase,
    networkId: "0xnet",
    amountAtomic,
    startTime: Date.now(),
  } as never)
  await loadRecords(testSipaDeposits().view)
}

beforeEach(async () => {
  localStorage.clear()
  openTestSession()
  await accountRecords.upsert(ACCOUNT, {}, record())
})
afterEach(closeTestSession)

/**
 * One deposit must produce one row. The registration speaks for it until the rail holds the funds;
 * from there the rail's own row and detail show, as for any deposit. The address watch and the
 * detection tick write the funds and the sweep onto the rail, and a manual sweep stamps its own
 * receipt, because the rail's scan learns of the deposit only from the Sweep log.
 */
beforeEach(() => setIdentity(IDENTITY))

describe("registration deposit hands over to the rail exactly once", () => {
  it("the registration speaks while the rail holds nothing at broadcast", async () => {
    await seedDeposit("broadcast", "0")
    expect(feedRegistration()?.tag).toBe("taga")
  })

  it("falls silent once the rail holds the funds, before any sweep", async () => {
    await seedDeposit("broadcast")
    expect(feedRegistration()).toBeNull()
  })

  it("falls silent once the rail is sweeping, so the feed shows one row", async () => {
    await seedDeposit("sweeping")
    expect(feedRegistration()).toBeNull()
  })

  it("stays silent through every phase past the sweep", async () => {
    for (const phase of ["pendingClaim", "claimed", "recoverable", "recovered", "failed"]) {
      await seedDeposit(phase)
      expect(feedRegistration(), `phase ${phase}`).toBeNull()
    }
  })

  it("speaks again once a recovered deposit leaves it waiting for payment", async () => {
    await accountRecords.upsert(
      ACCOUNT,
      { phase: "awaiting_deposit", fundedAt: undefined } as never,
      record(),
    )
    await seedDeposit("recovered", (2n * 10n ** 16n).toString())
    expect(feedRegistration()?.tag).toBe("taga")
  })

  it("stays silent while the deposit still needs recovery", async () => {
    await accountRecords.upsert(
      ACCOUNT,
      { phase: "awaiting_deposit", fundedAt: undefined } as never,
      record(),
    )
    await seedDeposit("recoverable", (2n * 10n ** 16n).toString())
    expect(feedRegistration()).toBeNull()
  })

  it("speaks when the rail has no record of the deposit at all", async () => {
    expect(feedRegistration()?.tag).toBe("taga")
  })
})
