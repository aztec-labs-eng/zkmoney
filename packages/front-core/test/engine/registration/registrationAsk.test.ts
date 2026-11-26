// @vitest-environment node
/** The open registration's ask facts: when a lapsed quote drops them, and what reads the schedule. */
import { describe, expect, it } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { createIdentity, type WalletIdentity } from "../../../src/engine/account/identity"
import { createSipaDeposits } from "../../../src/engine/deposits/sipaDeposits"
import { registrationAsk } from "../../../src/engine/registration/registrationAsk"
import {
  registrationId,
  type RegistrationTerms,
} from "../../../src/engine/registration/registrationRecord"
import { createRegistrations } from "../../../src/engine/registration/registrations"
import { queries } from "../../../src/engine/runtime/query"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { encodeRecord } from "../../../src/engine/store/persistentStore"
import { liveStore } from "../../../src/engine/store/liveStore"
import { memoryStore } from "../../../src/engine/store/store"
import { pendingRegistration } from "../../__test-helpers__/registrationFixtures"

const DEADLINE = 1_800_000_000
const SCHEDULE: RegistrationSchedule = { min: 5n * 10n ** 18n, fee: 10n ** 18n }

/** A session's stores over one open registration with `terms`, at a wall clock before its deadline. */
async function world(terms: RegistrationTerms, readsSchedule = () => false) {
  const page = openDatabase(memoryBackend())
  const db = page.scoped("webwallet.ns.")
  const now = () => Date.now()
  const sipaDeposits = createSipaDeposits({ db, now })
  const registrations = createRegistrations({
    db,
    legacy: page,
    deposits: sipaDeposits,
    account: true,
    now,
  })
  const identity = createIdentity({ db, legacy: page, opened: () => undefined })
  await Promise.all([registrations.ready, identity.ready])
  const record = pendingRegistration({ terms })
  const own: WalletIdentity = { handle: record.tag, address: record.l2Address, claimedAt: 1 }
  await db.write(async (w) => {
    w.put(`acct/registrations/${registrationId(record.sipaAddress)}`, encodeRecord(record))
    w.put("acct/identity/current", encodeRecord(own))
  })
  const wallClock = memoryStore(DEADLINE * 1000 - 1_000)
  let scheduleLoads = 0
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now })
  const registrationSchedule = query<[], RegistrationSchedule | null>("registrationSchedule", {
    load: async () => {
      scheduleLoads++
      return SCHEDULE
    },
    stale: 0,
  })()
  let watching = false
  const railWatch = liveStore(0, {
    whileSubscribed() {
      watching = true
      return () => (watching = false)
    },
  })
  const ask = registrationAsk({
    registrations,
    identity,
    sipaDeposits,
    wallClock: wallClock.readonly,
    registrationSchedule,
    readsSchedule,
    railWatch,
  })
  // A subscriber, as a deposit surface holds one: the schedule is followed only while subscribed.
  const off = ask.subscribe(() => {})
  await new Promise((resolve) => setTimeout(resolve, 0))
  return { ask, wallClock, scheduleLoads: () => scheduleLoads, watching: () => watching, off }
}

describe("registrationAsk", () => {
  it("drops a quote's ask the moment the wall clock passes its deadline, and stops watching its address", async () => {
    const { ask, wallClock, watching, off } = await world({
      deadline: DEADLINE,
      fee: "1",
      minDeposit: "5",
    })
    expect(ask.get()?.terms?.deadline).toBe(DEADLINE)
    expect(watching()).toBe(true)
    wallClock.set(DEADLINE * 1000 + 1)
    expect(ask.get()).toBeNull()
    expect(watching()).toBe(false)
    off()
  })

  it("reads the deployment's schedule only while the terms leave it to price the registration", async () => {
    const signed = await world({ deadline: DEADLINE, fee: "1", minDeposit: "5" })
    expect(signed.ask.get()?.chainSchedule).toBeUndefined()
    expect(signed.scheduleLoads()).toBe(0)
    signed.off()

    const unsigned = await world({ deadline: DEADLINE }, () => true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unsigned.ask.get()?.chainSchedule).toEqual(SCHEDULE)
    expect(unsigned.scheduleLoads()).toBe(1)
    unsigned.off()
  })
})
