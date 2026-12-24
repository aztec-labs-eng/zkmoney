/**
 * Activate's re-sign of a lapsed quote: the Registry decides first, so a name this account now holds
 * stays its own and one someone else holds closes the record. The renewal resolves only once a
 * re-issued claim's fresh terms are saved, so Home never opens the deposit sheet on a lapsed quote.
 */
import { describe, expect, it, vi } from "vitest"
import type { Address, PublicClient } from "viem"
import { WalletError } from "@obsidion/core/errors"
import {
  closeRegistration,
  createIdentity,
  createNameClaims,
  createRegistrations,
  createSipaDeposits,
  createTurn,
  encodeRecord,
  loadedRegistrations,
  memoryBackend,
  openDatabase,
  registrationAt,
  registrationId,
  type OxideSignDeps,
  type PendingRegistrationRecord,
  type Session,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import { renewRegistrationQuote } from "../../../src/flows/onboarding/renewQuote"
import type { SignupFront, SignupSession } from "../../../src/flows/onboarding/signupFlow"
import type { DetectionDeps } from "../../../src/flows/registration/registrationDetection"
import {
  AMR,
  CLAIM,
  CREDENTIAL_ID,
  ENV,
  R1KEY,
  SIPA,
  signDeps,
} from "../../../../front-core/test/oxide/oxideRegistrationFakes"

const DEADLINE = 1_800_000_000
const RENEWED = DEADLINE + 3_600
const NOW = DEADLINE * 1000 + 60_000
const ZERO = "0x0000000000000000000000000000000000000000"
const SOMEONE = "0x00000000000000000000000000000000000000ff"
const record = {
  account: "0x00000000000000000000000000000000000000aa",
  sipaAddress: "0x00000000000000000000000000000000000000c3",
  nameHash: `0x${"77".repeat(32)}`,
  l2Address: `0x${"0d".repeat(32)}`,
  tag: "alice",
  l1ChainId: 11155111,
  depositToken: `0x${"bb".repeat(20)}`,
  fee: "1",
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 1_700_000_000_000,
  terms: { deadline: DEADLINE, fee: "1", minDeposit: "5" },
} as unknown as PendingRegistrationRecord

/** A record whose predecessor spent the account's broadcast rail: a re-sign only renews its claim. */
const spent = {
  ...record,
  replaced: { sipaAddress: `0x${"c4".repeat(20)}`, refunded: false, broadcastSpent: true },
} as PendingRegistrationRecord

/** What the account's keys sign with, over a claim server that re-issues the claim until RENEWED. */
const reissuing = async () =>
  ({
    masterSecret: { toString: () => `0x${"ab".repeat(32)}` },
    accountService: { signDomain: async () => ({ hold: { deadline: String(RENEWED) } }) },
    deriveRegistrationSipa: async () => ({ sipaAddress: record.sipaAddress }),
  } as unknown as OxideSignDeps)

const unread = async (): Promise<OxideSignDeps> => {
  throw new Error("the claim server's config is unavailable")
}

/**
 * A page whose Registry names `owner` for the tag, over real registration and identity Stores. The
 * renewal's own writes land a macrotask late, as a database write may.
 */
async function world(owner: string, rec = record, signDeps: () => Promise<OxideSignDeps> = unread) {
  const root = openDatabase(memoryBackend())
  const prefix = "webwallet.ns."
  const db = root.scoped(prefix)
  const now = () => NOW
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
  const own: WalletIdentity = { handle: rec.tag, address: rec.l2Address, claimedAt: 1 }
  await db.write(async (w) => {
    w.put(`acct/registrations/${registrationId(rec.sipaAddress)}`, encodeRecord(rec))
    w.put("acct/identity/current", encodeRecord(own))
  })
  const signup = { grantToken: () => undefined, clearGrant: () => {} }
  const stores = {
    registrations,
    identity,
    namespace: { prefix } as Session["namespace"],
    database: root,
  }
  const close: DetectionDeps["close"] = (r, event) => closeRegistration(stores, r, event)
  const session = {
    ...stores,
    page: { now },
    signup,
    sipaDeposits,
    registrations: {
      ...registrations,
      apply: async (...args: Parameters<typeof registrations.apply>) => {
        await new Promise((r) => setTimeout(r, 0))
        return registrations.apply(...args)
      },
    },
  } as unknown as SignupSession
  const front = {
    askRules: {},
    detectionDeps: async (_, extras) =>
      ({
        ...extras,
        env: ENV,
        l1: {
          readUserAddress: async () => owner as Address,
          readNameOf: async () => `0x${"00".repeat(32)}`,
          predictAccountAddress: async () => rec.account as Address,
          readAccountMetadataRegistry: async () => AMR,
          getCode: async () => "0x",
        },
        deposits: {
          readBalance: async () => 0n,
          readSweeps: async () => [],
          readFunding: async () => [],
          floor: async () => 6n,
          scheduleFee: async () => 1n,
          mintedHere: async () => true,
        },
        registrations,
        turn: createTurn(),
        close,
        pace: { gateMs: (ms: number) => ms },
        publicClient: {
          readContract: async () => `0x${"00".repeat(32)}`,
        } as unknown as PublicClient,
        nameClaims: createNameClaims({ db }),
        identity,
        signup,
        now,
        front: { rememberTag: async () => {}, tagClaimed: () => {} },
      } as unknown as DetectionDeps),
  } as Pick<SignupFront, "askRules" | "detectionDeps">
  const stored = (sipa: string = rec.sipaAddress) =>
    registrationAt(loadedRegistrations(registrations), sipa)
  return {
    renew: () => renewRegistrationQuote(session, front, rec, signDeps),
    stored,
    identity: () => identity.get().value,
  }
}

describe("renewRegistrationQuote", () => {
  it.each([
    ["keeps a name this account now holds", record.account, false, "confirmed"],
    ["closes a name someone else holds", SOMEONE, true, "failed_taken"],
  ])("%s", async (_, owner, taken, phase) => {
    const w = await world(owner)
    expect(await w.renew()).toEqual({ taken })
    expect(w.stored()?.phase).toBe(phase)
    expect(w.identity()?.handle ?? null).toBe(taken ? null : record.tag)
  })

  it("fails while a transient failure leaves the quote lapsed", async () => {
    const w = await world(ZERO)
    const failed = await w.renew().then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(failed).toBeInstanceOf(WalletError)
    expect((failed as WalletError).code).toBe("registration.quoteUnrenewed")
    expect(w.stored()?.phase).toBe("awaiting_deposit")
    expect(w.identity()?.handle).toBe(record.tag)
  })

  it("resolves renewed once the re-issued claim's terms are saved", async () => {
    const w = await world(ZERO, spent, reissuing)
    expect(await w.renew()).toEqual({ taken: false })
    expect(w.stored()).toMatchObject({ phase: "awaiting_deposit", terms: { deadline: RENEWED } })
  })

  it("renews the quote of a retired address at the one the deployment derives", async () => {
    const retired = { ...record, r1Key: R1KEY, credentialId: CREDENTIAL_ID, retiredAt: 1 }
    const reissued = async (): Promise<unknown> => ({
      ...CLAIM,
      hold: { deadline: String(RENEWED) },
    })
    const w = await world(ZERO, retired, async () => signDeps(vi.fn(reissued)))

    expect(await w.renew()).toEqual({ taken: false })
    expect(w.stored()).toMatchObject({ phase: "replaced", terms: { deadline: DEADLINE } })
    expect(w.stored(SIPA)).toMatchObject({
      phase: "awaiting_deposit",
      terms: { deadline: RENEWED },
    })
  })
})
