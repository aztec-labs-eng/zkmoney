/**
 * Which stashed link Home claims with the registration burn: only the one whose ticket paid for
 * this account's still-unfunded signup.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { PendingRegistrationStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import type { Hex } from "viem"

// Fake fragments never decode; the binding only needs a stable name for one.
vi.mock("../src/features/paylink/linkIdentity", () => ({
  linkIdentity: (fragment: string) => `id:${fragment}`,
}))
import {
  loadRegistrationTerms,
  saveRegistrationTerms,
} from "../src/features/onboarding/registrationTerms"
import { stashClaimLink, stashTicketSignup } from "../src/features/paylink/claimStash"
import {
  boundTicketSignup,
  ticketSignupCommitted,
  ticketSignupContinuation,
} from "../src/features/paylink/ticketContinuation"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const ONE = 10n ** 18n

const record = (
  over: Partial<PendingRegistrationRecord> = {},
): Omit<PendingRegistrationRecord, "account"> => ({
  tag: "taga",
  nameHash: `0x${"ab".repeat(32)}` as Hex,
  l2Address: L2_ADDRESS,
  l1ChainId: 11155111,
  sipaAddress: "0x00000000000000000000000000000000000000c3",
  depositToken: "0x00000000000000000000000000000000000000d4",
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: Date.now(),
  ...over,
})
const terms = (over: Partial<Parameters<typeof saveRegistrationTerms>[0]> = {}) =>
  saveRegistrationTerms({
    account: ACCOUNT,
    tag: "taga",
    deadline: Math.floor(Date.now() / 1000) + 7200,
    fee: (ONE / 2n).toString(),
    minDeposit: "0",
    feeWaived: true,
    paylinkFunded: true,
    paylinkId: "id:paylink-frag",
    ...over,
  })
const stash = (fragment = "paylink-frag") =>
  stashTicketSignup({
    fragment,
    threshold: (2n * ONE).toString(),
    schedule: { fee: (ONE / 2n).toString(), minDeposit: "0" },
    amount: (20n * ONE).toString(),
  })

describe("ticketSignupContinuation", () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  })

  it("names the signup the stashed link paid for and still has to fund", async () => {
    stash()
    await PendingRegistrationStore.get(webStorage).upsert(ACCOUNT, {}, record())
    terms()
    const found = ticketSignupContinuation("paylink-frag", L2_ADDRESS)
    expect(found?.stash.fragment).toBe("paylink-frag")
    expect(found?.record.tag).toBe("taga")
    expect(found).toMatchObject({ blocked: false, amounts: { minimum: 0n, fee: ONE / 2n } })
  })

  it("a signup whose renewed quote the link cannot pay is blocked, never an ordinary claim", async () => {
    stash()
    await PendingRegistrationStore.get(webStorage).upsert(ACCOUNT, {}, record())
    terms({
      fee: (5n * ONE).toString(),
      minDeposit: (10n * ONE).toString(),
      feeWaived: false,
      paylinkBlocked: true,
    })
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toMatchObject({ blocked: true })
    expect(boundTicketSignup(loadRegistrationTerms(ACCOUNT, "taga"))?.fragment).toBe("paylink-frag")
    expect(ticketSignupCommitted("paylink-frag")).toBe(true)
  })

  it("is nothing for an ordinary stashed link, or a marker for another link", async () => {
    await PendingRegistrationStore.get(webStorage).upsert(ACCOUNT, {}, record())
    terms()
    stashClaimLink("paylink-frag")
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()
    stash("other-frag")
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()
  })

  it("is nothing for another account, a funded or settled registration, or terms a paylink cannot fund", async () => {
    stash()
    const store = PendingRegistrationStore.get(webStorage)
    terms()
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()

    await store.upsert(ACCOUNT, {}, record())
    expect(ticketSignupContinuation("paylink-frag", `0x${"ef".repeat(32)}`)).toBeNull()
    expect(ticketSignupContinuation("paylink-frag", undefined)).toBeNull()

    await store.upsert(ACCOUNT, { fundedAt: Date.now() }, record())
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()
    await store.upsert(ACCOUNT, { fundedAt: undefined, phase: "confirmed" }, record())
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()

    await store.upsert(ACCOUNT, { phase: "awaiting_deposit" }, record())
    terms({ paylinkFunded: false })
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()
    terms({ fee: "0", minDeposit: "0" })
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()
    terms({ tag: "other" })
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()
  })

  it("a later link cannot attach to the signup an earlier link paid for", async () => {
    await PendingRegistrationStore.get(webStorage).upsert(ACCOUNT, {}, record())
    terms()
    stash()
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).not.toBeNull()
    // Another visitor picked link B on this tab and walked away; A's terms are still the last signed.
    stash("link-b")
    expect(ticketSignupContinuation("link-b", L2_ADDRESS)).toBeNull()
    terms({ paylinkId: undefined })
    stash()
    expect(ticketSignupContinuation("paylink-frag", L2_ADDRESS)).toBeNull()
  })
})

describe("boundTicketSignup / ticketSignupCommitted", () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  })

  it("only the marker for the link the terms name is the registration's own", () => {
    const bound = {
      account: ACCOUNT,
      tag: "taga",
      deadline: 1,
      feeWaived: true,
      paylinkFunded: true,
      paylinkId: "id:paylink-frag",
    }
    expect(boundTicketSignup(bound)).toBeNull()
    stash()
    expect(boundTicketSignup(bound)?.fragment).toBe("paylink-frag")
    expect(boundTicketSignup({ ...bound, paylinkId: "id:other" })).toBeNull()
    expect(boundTicketSignup({ ...bound, paylinkId: undefined })).toBeNull()
    expect(boundTicketSignup(null)).toBeNull()
  })

  it("a signup is committed once its registration's terms name the link", async () => {
    expect(ticketSignupCommitted("paylink-frag")).toBe(false)
    await PendingRegistrationStore.get(webStorage).upsert(ACCOUNT, {}, record())
    terms()
    expect(ticketSignupCommitted("paylink-frag")).toBe(true)
    expect(ticketSignupCommitted("link-b")).toBe(false)
  })
})
