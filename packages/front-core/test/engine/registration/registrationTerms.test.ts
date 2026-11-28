// @vitest-environment node
/** A registration's terms: what a claim states, the stored quote, and the writes that change it. */
import { describe, expect, it } from "vitest"
import type { NameClaimResponse, OxideEnvTuple } from "@obsidion/core/types"
import type { RegistrationFacts } from "../../../src/engine/registration/registrationFacts"
import { createSipaDeposits } from "../../../src/engine/deposits/sipaDeposits"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { encodeRecord, loadRecords } from "../../../src/engine/store/persistentStore"
import { registrationId } from "../../../src/engine/registration/registrationRecord"
import {
  createRegistrations,
  type PendingRegistrationRecord,
} from "../../../src/engine/registration/registrations"
import {
  claimTerms,
  commitRegistrationProverTip,
  loadRegistrationTerms,
  quoteExpired,
  registrationDepositCredit,
  registrationDepositGross,
  reservedUntil,
  resolveBeneficiary,
} from "../../../src/engine/registration/registrationTerms"
import type { RegistrationTerms } from "../../../src/engine/registration/registrationRecord"

const ACCOUNT = "0x00000000000000000000000000000000000000C3"
const SIPA = "0x00000000000000000000000000000000000000a1"
const OTHER_SIPA = "0x00000000000000000000000000000000000000c9"
const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n

const pendingRecord = (
  over: Partial<PendingRegistrationRecord> = {},
): PendingRegistrationRecord => ({
  account: ACCOUNT,
  tag: "taga",
  nameHash: `0x${"11".repeat(32)}`,
  l2Address: `0x${"22".repeat(32)}`,
  l1ChainId: 11155111,
  sipaAddress: SIPA,
  fee: "1",
  beneficiary: "0x00000000000000000000000000000000000000b5",
  depositToken: "0x00000000000000000000000000000000000000e5",
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 0,
  ...over,
})

/** An account's registrations over memory, and a seed that writes a record as a past build left it. */
async function open() {
  const backend = memoryBackend()
  const page = openDatabase(backend)
  const db = page.scoped("obsidion.ns.")
  const deposits = createSipaDeposits({ db, account: true, now: () => Date.now() })
  const registrations = createRegistrations({
    db,
    legacy: page,
    deposits,
    account: true,
    now: () => Date.now(),
  })
  await registrations.ready
  const seed = (record: PendingRegistrationRecord) =>
    db.write(async (w) =>
      w.put(`acct/registrations/${registrationId(record.sipaAddress)}`, encodeRecord(record)),
    )
  const stored = async (sipa: string) =>
    (await loadRecords(registrations.view)).find(
      (r) => r.sipaAddress.toLowerCase() === sipa.toLowerCase(),
    )
  return { backend, registrations, seed, stored }
}

describe("the reservation's deadline", () => {
  const NOW = 1_000_000_000_000

  it("keeps the claim server's hold as the reservation's one deadline", () => {
    const hold = NOW / 1000 + 7 * 86_400
    const claim: NameClaimResponse = {
      signature: "0x",
      nonce: "1",
      deadline: String(NOW / 1000 + 14 * 86_400),
      hold: { deadline: String(hold) },
      terms: {
        fee: "1",
        minDeposit: "9",
        nonce: "1",
        deadline: String(NOW / 1000 + 86_400),
        signature: "0x",
        reduced: false,
        ticket: false,
      },
    }
    expect(claimTerms(claim).deadline).toBe(hold)
    expect(reservedUntil(claimTerms(claim), NOW)).toBe(hold * 1000)
  })

  it("names the reservation's end only while it holds", () => {
    const live = NOW / 1000 + 60
    expect(reservedUntil({ deadline: live }, NOW)).toBe(live * 1000)
    expect(reservedUntil({ deadline: NOW / 1000 - 60 }, NOW)).toBeUndefined()
    expect(reservedUntil({ deadline: 0 }, NOW)).toBeUndefined()
    expect(reservedUntil(null, NOW)).toBeUndefined()
  })

  it("an unknown claim deadline never reads as expired", () => {
    expect(quoteExpired({ deadline: NOW / 1000 - 60 }, NOW)).toBe(true)
    expect(quoteExpired({ deadline: NOW / 1000 + 60 }, NOW)).toBe(false)
    expect(quoteExpired({ deadline: 0 }, NOW)).toBe(false)
    expect(quoteExpired(null, NOW)).toBe(false)
  })
})

describe("what a registration deposit is worth", () => {
  it.each([
    ["nothing while the funding read is out", 0n, undefined, 0n, undefined],
    ["the live balance while the address holds it", 7n, undefined, 0n, 7n],
    ["the stamped amount before the funding read lands", 0n, undefined, 3n, 3n],
    ["nothing for a landed read of no transfers", 0n, 0n, 0n, 0n],
    ["the summed funding of a topped-up deposit, not its first tranche", 0n, 11n, 5n, 11n],
    ["the stamped amount over a landed read that missed it", 0n, 0n, 5n, 5n],
  ])("the gross is %s", (_, live, fundedTotal, stamped, gross) => {
    expect(registrationDepositGross(live, fundedTotal, stamped)).toBe(gross)
  })
})

describe("registrationDepositCredit", () => {
  const base = { floor: 11n, feeOwed: 1n }

  it("calls a deposit short of the floor short, and names no credit for it", () => {
    // A settled verdict, not a read in flight: the row shows what was deposited.
    expect(registrationDepositCredit({ ...base, gross: 10n })).toEqual({ short: true })
  })

  it.each(["gross", "floor", "feeOwed"] as const)(
    "withholds both figures while the %s is unread",
    (unread) => {
      expect(registrationDepositCredit({ ...base, gross: 11n, [unread]: undefined })).toEqual({
        short: false,
      })
    },
  )

  it.each([
    ["no fee", { ...base, gross: 15n, feeOwed: 0n }, 15n],
    // 14.7 sent against a 14.5 floor: the chain takes it, so the row projects a credit rather
    // than reporting the whole gross as still-short.
    [
      "a deposit over the floor but under the asked total",
      { gross: dai(14.7), floor: dai(14.5), feeOwed: dai(5) },
      dai(9.7),
    ],
  ])("nets %s", (_, input, credit) => {
    expect(registrationDepositCredit(input)).toEqual({ credit, short: false })
  })
})

describe("the terms actions", () => {
  it("commit a review's tip and speed with the withdrawal fee that priced them", async () => {
    const { registrations, seed, stored } = await open()
    const terms: RegistrationTerms = { deadline: 1 }
    const record = pendingRecord({ terms })
    await seed(record)
    await commitRegistrationProverTip(registrations, record, 4n, "faster", 7n)
    expect((await stored(SIPA))?.terms).toEqual({
      deadline: 1,
      proverTip: "4",
      speed: "faster",
      withdrawalFee: "7",
    })
  })

  it("resolve a tip's commit once it is saved, and reject when the save fails", async () => {
    const { backend, registrations, seed } = await open()
    const record = pendingRecord({ terms: { deadline: 1 } })
    await seed(record)
    await commitRegistrationProverTip(registrations, record, 4n, "faster", 7n)
    expect(loadRegistrationTerms(registrations, ACCOUNT)).toMatchObject({ proverTip: "4" })
    backend.failing.commits = true
    await expect(
      commitRegistrationProverTip(registrations, record, 5n, "faster", 7n),
    ).rejects.toThrow()
  })

  it("are read by both halves of what the quote priced, never by the account alone", async () => {
    const { registrations, seed } = await open()
    await seed(pendingRecord({ tag: "taga", terms: { deadline: 1 } }))
    await seed(
      pendingRecord({ tag: "tagb", sipaAddress: OTHER_SIPA, startTime: 1, terms: { deadline: 2 } }),
    )
    expect(loadRegistrationTerms(registrations, ACCOUNT, "taga")).toEqual({ deadline: 1 })
    expect(loadRegistrationTerms(registrations, ACCOUNT, "tagb")).toEqual({ deadline: 2 })
    expect(loadRegistrationTerms(registrations, undefined, "taga")).toBeNull()
  })
})

describe("resolveBeneficiary", () => {
  it("reads the fee beneficiary off the deployment's forwarding table", async () => {
    const table = "0x00000000000000000000000000000000000000f7"
    const beneficiary = "0x00000000000000000000000000000000000000b6"
    const tuple = { forwardingTable: table } as OxideEnvTuple
    const readContract = async (call: { address: string; functionName: string }) => {
      if (call.address !== table || call.functionName !== "$beneficiary") throw new Error("revert")
      return beneficiary
    }
    const page = {
      chain: { oxideTuple: { read: async () => tuple }, l1Client: () => ({ readContract }) },
    } as unknown as RegistrationFacts
    await expect(resolveBeneficiary(page)).resolves.toBe(beneficiary)
  })
})
