// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  createIdentity,
  stageIdentity,
  type WalletIdentity,
} from "../../../src/engine/account/identity"
import { createSipaDeposits } from "../../../src/engine/deposits/sipaDeposits"
import { startMovingIdentity } from "../../../src/engine/registration/registrationReads"
import {
  createRegistrations,
  type PendingRegistrationRecord,
  type RegistrationEvent,
} from "../../../src/engine/registration/registrations"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"

const NS = "obsidion.ns."
const ACCOUNT = "0x00000000000000000000000000000000000000C3"
const ONE_KEY = `0x${"22".repeat(32)}`
const TWO_KEY = `0x${"33".repeat(32)}`
const OLD_SIPA = "0x00000000000000000000000000000000000000A1"
const NEW_SIPA = "0x00000000000000000000000000000000000000B2"
const IDENTITY: WalletIdentity = { handle: "alice", address: ONE_KEY, claimedAt: 1, pending: true }

const started = (
  sipaAddress: string,
  l2Address: string,
): Extract<RegistrationEvent, { type: "started" }> => ({
  type: "started",
  record: {
    account: ACCOUNT,
    tag: "alice",
    nameHash: `0x${"11".repeat(32)}`,
    l2Address: l2Address as PendingRegistrationRecord["l2Address"],
    l1ChainId: 1,
    sipaAddress,
    fee: "10",
    depositToken: "0x00000000000000000000000000000000000000e5",
  },
})

async function openSession() {
  const page = openDatabase(memoryBackend())
  const db = page.scoped(NS)
  const deposits = createSipaDeposits({ db, account: true, now: () => 1 })
  const registrations = createRegistrations({
    db,
    legacy: page,
    deposits,
    account: true,
    now: () => 1,
  })
  const identity = createIdentity({ db, legacy: page, opened: () => undefined })
  await registrations.ready
  await registrations.start(started(OLD_SIPA, ONE_KEY))
  const session = { namespace: { prefix: NS }, database: page }
  await page.write(async (w) => stageIdentity(w, NS, IDENTITY))
  await identity.ready
  const phases = async () =>
    Object.fromEntries((await loadRecords(registrations.view)).map((r) => [r.sipaAddress, r.phase]))
  return { registrations, identity, session, phases }
}

describe("startMovingIdentity", () => {
  it("commits the new record and the identity's new address in one write", async () => {
    const { registrations, identity, session, phases } = await openSession()

    const record = await startMovingIdentity(
      session,
      IDENTITY,
    )((w) => registrations.start(started(NEW_SIPA, TWO_KEY), w))

    expect(record.sipaAddress).toBe(NEW_SIPA)
    expect(await phases()).toEqual({ [OLD_SIPA]: "replaced", [NEW_SIPA]: "awaiting_deposit" })
    expect(identity.get().value).toEqual({ ...IDENTITY, address: TWO_KEY })
  })

  it("commits neither when the write fails after the start", async () => {
    const { registrations, identity, session, phases } = await openSession()

    await expect(
      startMovingIdentity(
        session,
        IDENTITY,
      )(async (w) => {
        await registrations.start(started(NEW_SIPA, TWO_KEY), w)
        throw new Error("crash")
      }),
    ).rejects.toThrow("crash")

    expect(await phases()).toEqual({ [OLD_SIPA]: "awaiting_deposit" })
    expect(identity.get().value).toEqual(IDENTITY)
  })
})
