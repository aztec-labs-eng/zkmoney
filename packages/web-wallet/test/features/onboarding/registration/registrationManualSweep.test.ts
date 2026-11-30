import { beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import {
  canManualRegistrationSweep,
  type PendingRegistrationRecord,
  registrationRecordForSipa,
  registrationSweepManualOnly,
} from "@obsidion/front-core"
import { assertScreened } from "@obsidion/wallet-features/flows/registration/registrationSweep"
import { openTestSession } from "../../../support/session"
import { accountRecords, seedRegistration } from "../../../support/registrationFixtures"

describe("canManualRegistrationSweep", () => {
  const base = { phase: "awaiting_deposit", sweptAt: undefined, sweepTxHash: undefined } as const

  it("offers on a pending record, funded or not", () => {
    expect(canManualRegistrationSweep({ ...base })).toBe(true)
    expect(canManualRegistrationSweep({ ...base, phase: "funded" })).toBe(true)
  })

  it("never offers once a sweep is submitted, observed, or the record is settled", () => {
    expect(canManualRegistrationSweep({ ...base, sweepTxHash: "0x1" })).toBe(false)
    expect(canManualRegistrationSweep({ ...base, sweptAt: 1 })).toBe(false)
    expect(canManualRegistrationSweep({ ...base, phase: "confirmed" })).toBe(false)
    expect(canManualRegistrationSweep({ ...base, phase: "failed_taken" })).toBe(false)
  })
})

describe("registrationSweepManualOnly", () => {
  const base = { phase: "funded", sweptAt: undefined, sweepTxHash: undefined } as const
  const spent = { sipaAddress: "0x1", refunded: false, broadcastSpent: true }

  it("holds when the replaced address spent the broadcast and a manual sweep is still open", () => {
    expect(registrationSweepManualOnly({ ...base, replaced: spent })).toBe(true)
    expect(
      registrationSweepManualOnly({ ...base, phase: "awaiting_deposit", replaced: spent }),
    ).toBe(true)
  })

  it("leaves a broadcastable record, and one already swept, to the relayer's wording", () => {
    expect(registrationSweepManualOnly({ ...base })).toBe(false)
    expect(
      registrationSweepManualOnly({ ...base, replaced: { ...spent, broadcastSpent: false } }),
    ).toBe(false)
    expect(registrationSweepManualOnly({ ...base, replaced: spent, sweepTxHash: "0x2" })).toBe(
      false,
    )
  })
})

describe("assertScreened", () => {
  const ADDR = "0x00000000000000000000000000000000000000aa" as Address

  it("passes silently with no screener or a compliant verdict", async () => {
    await assertScreened(undefined, ADDR)
    await assertScreened(async () => ({ compliant: true }), ADDR)
  })

  it("throws Predicate's reason on a blocked verdict", async () => {
    await expect(
      assertScreened(
        async () => ({ compliant: false, reason: { code: "blocked", message: "Address blocked" } }),
        ADDR,
      ),
    ).rejects.toMatchObject({ code: "sweep.addressRefused", data: { reason: "Address blocked" } })
    await expect(assertScreened(async () => ({ compliant: false }), ADDR)).rejects.toMatchObject({
      code: "sweep.addressBlocked",
    })
  })
})

describe("registrationRecordForSipa", () => {
  const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
  const SIPA = "0x00000000000000000000000000000000000000c3" as Address

  function record(): Omit<PendingRegistrationRecord, "account"> {
    return {
      tag: "alice",
      nameHash: `0x${"77".repeat(32)}` as Hex,
      l2Address: `0x${"cd".repeat(32)}` as Hex,
      l1ChainId: 11155111,
      sipaAddress: SIPA,
      fee: "1",
      beneficiary: "0x00000000000000000000000000000000000000b5",
      depositToken: "0x00000000000000000000000000000000000000d4" as Address,
      broadcast: true,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
    }
  }

  beforeEach(() => {
    localStorage.clear()
    openTestSession()
  })

  it("finds the pending registration behind a rail-tracked SIPA, case-insensitively", async () => {
    await accountRecords.upsert(ACCOUNT, {}, record())
    expect(registrationRecordForSipa(openTestSession().registrations, SIPA)?.tag).toBe("alice")
    expect(
      registrationRecordForSipa(openTestSession().registrations, SIPA.toUpperCase() as Address)
        ?.tag,
    ).toBe("alice")
  })

  it("finds a registration the earned quote replaced, closed to any sweep; a live record wins", async () => {
    await seedRegistration({ ...record(), account: ACCOUNT, phase: "failed_terminal", endTime: 1 })
    const archived = registrationRecordForSipa(openTestSession().registrations, SIPA)!
    expect(archived).toMatchObject({ tag: "alice", fee: "1", phase: "failed_terminal" })
    expect(canManualRegistrationSweep(archived)).toBe(false)
    await seedRegistration({ ...record(), account: ACCOUNT, tag: "alice-live" })
    expect(registrationRecordForSipa(openTestSession().registrations, SIPA)?.tag).toBe("alice-live")
  })
})
