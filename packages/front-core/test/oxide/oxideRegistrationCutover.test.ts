// @vitest-environment node
/** A sign-up whose address another deployment's relayer sweeps: the session ends registered. */

import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { createIdentity } from "../../src/engine/account/identity"
import { createSipaDeposits } from "../../src/engine/deposits/sipaDeposits"
import {
  closeRegistration,
  isTagPresentationPending,
} from "../../src/engine/registration/registrationReads"
import {
  registrationId,
  type PendingRegistrationRecord,
} from "../../src/engine/registration/registrationRecord"
import { createRegistrations, registrationAt } from "../../src/engine/registration/registrations"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { encodeRecord, loadRecords } from "../../src/engine/store/persistentStore"
import {
  rebuildRegistrationBroadcast,
  resumeOxideRegistration,
  type RegistrationClose,
} from "../../src/oxide/oxideRegistration"
import { OWNER, SIPA, recordAt, resumeDeps, signDeps } from "./oxideRegistrationFakes"

/** The address an earlier deployment minted. The current one derives `SIPA` for its record. */
const MOVED = "0x00000000000000000000000000000000000000b9" as Address
const SWEEP = `0x${"5e".repeat(32)}` as Hex

/** A session's stores, presenting the tag of `record`, and a detection tick over them. */
async function sessionOf(record: PendingRegistrationRecord) {
  const root = openDatabase(memoryBackend())
  const prefix = "webwallet.ns."
  const db = root.scoped(prefix)
  const now = () => Date.now()
  const sipaDeposits = createSipaDeposits({ db, account: true, now })
  const registrations = createRegistrations({
    db,
    legacy: root,
    deposits: sipaDeposits,
    account: true,
    now,
  })
  const identity = createIdentity({ db, legacy: root, opened: () => undefined })
  await Promise.all([registrations.ready, identity.ready, sipaDeposits.ready])
  await db.write(async (w) => {
    w.put(`acct/registrations/${registrationId(record.sipaAddress)}`, encodeRecord(record))
    w.put(
      "acct/identity/current",
      encodeRecord({ handle: record.tag, address: record.l2Address, claimedAt: 1 }),
    )
  })
  const stores = { registrations, identity, namespace: { prefix }, database: root }
  const { deps, deposits, l1 } = resumeDeps(record, {
    registrations,
    close: (closing: PendingRegistrationRecord, event: RegistrationClose) =>
      closeRegistration(stores as never, closing, event),
  })
  deposits.mintedHere.mockResolvedValue(false)
  return {
    deps,
    deposits,
    l1,
    tick: () => resumeOxideRegistration(deps),
    at: async (sipa: string) => registrationAt(await loadRecords(registrations.view), sipa),
    /** What the session shows of its tag: the name, and whether it is still being claimed. */
    presented: () => ({
      handle: identity.get().value?.handle,
      claiming: isTagPresentationPending(registrations, identity.get().value),
    }),
  }
}

describe("a sign-up whose address another deployment's relayer sweeps", () => {
  it("ends registered when the first tick finds the name its own", async () => {
    const s = await sessionOf(recordAt({ sipaAddress: MOVED, phase: "funded", fundedAt: 1 }))
    s.l1.readUserAddress.mockResolvedValue(OWNER)

    expect((await s.tick()).outcome).toBe("confirmed")
    expect((await s.at(MOVED))?.phase).toBe("confirmed")
    expect(await s.at(MOVED)).not.toHaveProperty("retiredAt")
    expect(s.presented()).toEqual({ handle: "alice", claiming: false })
  })

  it.each([
    ["the rail shows the sweep before the Registry names the account", true],
    ["the Registry names the account first", false],
  ])("ends registered after it was retired with its funds seen: %s", async (_, railFirst) => {
    const s = await sessionOf(recordAt({ sipaAddress: MOVED }))
    s.deposits.readBalance.mockResolvedValue(50n)
    await s.tick()
    expect(await s.at(MOVED)).toMatchObject({ phase: "funded", retiredAt: expect.any(Number) })
    expect(s.presented()).toEqual({ handle: "alice", claiming: true })

    if (railFirst) {
      s.deposits.readBalance.mockResolvedValue(0n)
      s.deposits.readSweeps.mockResolvedValue([{ txHash: SWEEP }])
      expect((await s.tick()).outcome).toBe("pending")
      expect(await s.at(MOVED)).toMatchObject({ phase: "funded", sweepTxHash: SWEEP })
      expect(await s.at(MOVED)).not.toHaveProperty("retiredAt")
      // The swept address is not retired again while the Registry lags.
      await s.tick()
      expect(await s.at(MOVED)).not.toHaveProperty("retiredAt")
    }
    s.l1.readUserAddress.mockResolvedValue(OWNER)
    expect((await s.tick()).outcome).toBe("confirmed")
    expect((await s.at(MOVED))?.phase).toBe("confirmed")
    expect(await s.at(MOVED)).not.toHaveProperty("retiredAt")
    expect(s.presented()).toEqual({ handle: "alice", claiming: false })
  })

  it("ends registered when the address was funded after the registration moved off it", async () => {
    const s = await sessionOf(recordAt({ sipaAddress: MOVED }))
    const rebuilt = await rebuildRegistrationBroadcast(s.deps, (await s.at(MOVED))!, signDeps())
    expect(rebuilt.kind).toBe("renewed")
    // The move keeps the name the session presents.
    expect(s.presented()).toEqual({ handle: "alice", claiming: true })

    s.l1.readUserAddress.mockResolvedValue(OWNER)
    expect((await s.tick()).outcome).toBe("confirmed")
    expect((await s.at(SIPA))?.phase).toBe("confirmed")
    expect((await s.at(MOVED))?.phase).toBe("replaced")
    expect(s.presented()).toEqual({ handle: "alice", claiming: false })
  })
})
