/**
 * Activate's re-sign of a lapsed quote: the Registry decides first, so a name this account now holds
 * stays its own and one someone else holds closes the record. A tick that saves no fresh terms
 * fails the renewal, so Home never opens the deposit sheet on a lapsed quote.
 */
import { describe, expect, it } from "vitest"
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
  memoryBackend,
  openDatabase,
  registrationAt,
  registrationId,
  loadedRegistrations,
  type OnboardingKeys,
  type PendingRegistrationRecord,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import type { ObsidionWallet } from "@obsidion/sdk"
import { renewRegistrationQuote } from "../../../src/flows/onboarding/renewQuote"
import type { SignupFront, SignupSession } from "../../../src/flows/onboarding/signupFlow"
import type { DetectionDeps } from "../../../src/flows/registration/registrationDetection"

const DEADLINE = 1_800_000_000
const NOW = DEADLINE * 1000 + 60_000
const ZERO = "0x0000000000000000000000000000000000000000"
const SOMEONE = "0x00000000000000000000000000000000000000ff"
const record = {
  account: "0x00000000000000000000000000000000000000aa",
  sipaAddress: "0x00000000000000000000000000000000000000c3",
  nameHash: `0x${"77".repeat(32)}`,
  l2Address: `0x${"cd".repeat(32)}`,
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

/**
 * A page whose Registry names `owner` for the tag, over real registration and identity Stores. The
 * claim server's config can't be read, so a forced tick that has to re-sign stays pending.
 */
async function world(owner: string) {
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
  const own: WalletIdentity = { handle: record.tag, address: record.l2Address, claimedAt: 1 }
  await db.write(async (w) => {
    w.put(`acct/registrations/${registrationId(record.sipaAddress)}`, encodeRecord(record))
    w.put("acct/identity/current", encodeRecord(own))
  })
  const unread = async () => {
    throw new Error("the claim server's config is unavailable")
  }
  const signup = { grantToken: () => undefined, clearGrant: () => {} }
  const page = {
    now,
    chain: {
      oxideEnv: { read: unread },
      resolveTag: async () => ({ status: owner === ZERO ? "notFound" : "resolved" }),
    },
  }
  const session = {
    page,
    registrations,
    sipaDeposits,
    identity,
    signup,
    namespace: { prefix },
    database: root,
    accountRecord: { get: () => undefined },
  } as unknown as SignupSession
  const front = {
    askRules: {},
    detectionDeps: async (_, extras) =>
      ({
        ...extras,
        env: { registry: `0x${"10".repeat(20)}`, feeToken: record.depositToken },
        l1: {
          readUserAddress: async () => owner as Address,
          readNameOf: async () => `0x${"00".repeat(32)}`,
        },
        deposits: {
          readBalance: async () => 0n,
          readSweeps: async () => [],
          readFunding: async () => [],
          floor: async () => 6n,
          scheduleFee: async () => 1n,
        },
        registrations,
        turn: createTurn(),
        close: (r, event) => closeRegistration(session, r, event),
        pace: { gateMs: (ms: number) => ms },
        publicClient: {
          readContract: async () => `0x${"00".repeat(32)}`,
        } as unknown as PublicClient,
        nameClaims: createNameClaims({ db }),
        identity,
        signup,
        now,
        front: { rememberTag: async () => {}, tagClaimed: () => {} },
      } as DetectionDeps),
  } as Pick<SignupFront, "askRules" | "detectionDeps">
  const renew = () =>
    renewRegistrationQuote(session, front, record, {
      keys: {} as OnboardingKeys,
      wallet: { networkId: "test" } as ObsidionWallet,
    })
  const phase = () => registrationAt(loadedRegistrations(registrations), record.sipaAddress)?.phase
  return { renew, phase, identity: () => identity.get().value }
}

describe("renewRegistrationQuote", () => {
  it.each([
    ["keeps a name this account now holds", record.account, false, "confirmed"],
    ["closes a name someone else holds", SOMEONE, true, "failed_taken"],
  ])("%s", async (_, owner, taken, phase) => {
    const w = await world(owner)
    expect(await w.renew()).toEqual({ taken })
    expect(w.phase()).toBe(phase)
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
    expect(w.phase()).toBe("awaiting_deposit")
    expect(w.identity()?.handle).toBe(record.tag)
  })
})
