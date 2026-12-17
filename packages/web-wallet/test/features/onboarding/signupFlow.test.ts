// The signup flow over a real session: its passkey attempts, its lifecycle and its exits.
import { describe, expect, it, onTestFinished, vi } from "vitest"
import {
  fixed,
  loadRegistrationTerms,
  peekTicketSignup,
  stashTicketSignup,
} from "@obsidion/front-core"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { testCore } from "../../support/page"
import { pageHide } from "../../support/passkeyTelemetryHarness"
import { pendingRecord, seedRegistration } from "../../support/registrationFixtures"
import { tabStash } from "../../../src/platform/storage/tabStash"
import { deviceStash } from "../../../src/platform/storage/rollupStorage"
import type { PaylinkKit } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { setIdentity } from "../../support/identity"
import { openTestSession } from "../../support/session"
import {
  ceremonyEvents,
  endFlow,
  flush,
  heldCreate,
  openSignup as open,
  signupFlowHooks,
} from "../../support/signupFlowHarness"

signupFlowHooks()

describe("the signup's passkey attempts", () => {
  it("keep a create cancelled mid-request the user's cancel when the next one finishes first", async () => {
    const { flow, io } = await open()
    const first = heldCreate(io)
    flow.leaveTerms(true)
    await flush()
    flow.closeToInvite()
    expect(first.signal?.aborted).toBe(true)
    const second = heldCreate(io)
    flow.leaveTerms(true)
    await flush()
    second.request!.answer()
    await flush()
    first.request!.reject(new DOMException("closed", "NotAllowedError"))
    await flush()
    expect(ceremonyEvents()).toEqual([
      expect.objectContaining({ ceremony: "create", outcome: "succeeded", attempt: "2" }),
      expect.objectContaining({ outcome: "cancelled", reason: "in_app_cancel", attempt: "1" }),
    ])
  })

  it("carry the phone check a laptop create's gate made", async () => {
    const { flow, io } = await open()
    const held = heldCreate(io)
    flow.leaveTerms(true)
    await flush()
    held.request!.answer()
    await flush()
    expect(ceremonyEvents()).toEqual([
      expect.objectContaining({ outcome: "succeeded", phone_reach: "ok", choice: "computer" }),
    ])
  })

  it("end with the screen, which reports no failed create whatever the request then throws", async () => {
    const { flow, io } = await open()
    io.makePasskey.mockImplementationOnce(
      (_a: unknown, _s: unknown, _h: unknown, opts: { signal: AbortSignal }) =>
        new Promise((_, reject) =>
          opts.signal.addEventListener("abort", () => reject(new Error("unreadable answer"))),
        ),
    )
    flow.leaveTerms(true)
    await flush()
    endFlow()
    await flush()
    expect(io.fire.mock.calls.filter(([name]) => name === "action_failed")).toEqual([])
  })

  it("replace one waiting at the gate quietly, and the user's cancel still lands", async () => {
    const { flow, gate } = await open()
    gate.gate.mockImplementation(() => new Promise(() => {}))
    flow.leaveTerms(true)
    await flush()
    flow.leaveTerms(true)
    await flush()
    expect(ceremonyEvents()).toEqual([])
    flow.closeToInvite()
    pageHide()
    await flush()
    expect(ceremonyEvents()).toEqual([
      expect.objectContaining({ outcome: "cancelled", reason: "in_app_cancel", prompts: "0" }),
    ])
  })

  it("keep the warning of a pick the sheet took, and start any other run clean", async () => {
    const { flow, gate } = await open()
    gate.gate.mockImplementation(() => new Promise(() => {}))
    const warning = "w"
    flow.chooseOnSheet("computer", ["gpm"], warning)
    expect(flow.state.get()).toMatchObject({ creationWarning: warning, modalBusy: true })
    await flush()
    flow.leaveTerms(true)
    expect(flow.state.get().creationWarning).toBeUndefined()
  })
})

describe("the signup's failure counts", () => {
  it("count a create that failed under its label", async () => {
    const { flow, io } = await open()
    io.makePasskey.mockRejectedValueOnce(new Error("unreadable answer"))
    flow.leaveTerms(true)
    await flush()
    expect(io.fire).toHaveBeenCalledWith("action_failed", {
      action: "create_account",
      code: "unknown",
    })
    expect(io.fireOnboarding).toHaveBeenCalledWith("onboarding_failed", {
      step: "account",
      code: "unknown",
    })
  })

  it("count nothing for a create the session moved under", async () => {
    const { WalletError } = await import("@obsidion/front-core")
    const { flow, io } = await open()
    io.makePasskey.mockRejectedValueOnce(new WalletError("account.sessionChanged"))
    flow.leaveTerms(true)
    await flush()
    expect(io.fire.mock.calls.filter(([name]) => name === "action_failed")).toEqual([])
    expect(io.fireOnboarding.mock.calls.filter(([name]) => name === "onboarding_failed")).toEqual(
      [],
    )
  })

  it("count nothing for a claim the session moved under", async () => {
    const { WalletError } = await import("@obsidion/front-core")
    const { flow, io, session } = await open()
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const made = {
      getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    io.saveMadeAccount.mockResolvedValueOnce(made)
    io.claimTag.mockRejectedValueOnce(new WalletError("account.sessionChanged"))
    flow.leaveTerms(true)
    await vi.waitFor(() => expect(flow.state.get().modalError).toMatchObject({ kind: "claim" }))
    expect(io.fire.mock.calls.filter(([name]) => name === "action_failed")).toEqual([])
    expect(io.fireOnboarding.mock.calls.filter(([name]) => name === "onboarding_failed")).toEqual(
      [],
    )
  })

  it("count nothing for a draw the session moved under", async () => {
    const { WalletError } = await import("@obsidion/front-core")
    const { flow, io } = await open(
      vi.fn(async () => {
        throw new WalletError("account.sessionChanged")
      }),
    )
    void flow.createDrawnWallet()
    await vi.waitFor(() => expect(flow.state.get().inviteNote).toEqual({ kind: "drawFailed" }))
    expect(io.fire.mock.calls.filter(([name]) => name === "action_failed")).toEqual([])
    expect(io.fireOnboarding.mock.calls.filter(([name]) => name === "onboarding_failed")).toEqual(
      [],
    )
  })
})

describe("the signup's lifecycle", () => {
  it("takes the tap before boot once, in the start a replay keeps, and reports its landing once", async () => {
    openTestSession().page.preBoot.setCreate(true)
    const { flow, io } = await open()
    // The first start is StrictMode's: aborted before its microtask runs.
    endFlow()
    const replay = new AbortController()
    flow.start(replay.signal)
    await flush()
    const attempted = io.fireOnboarding.mock.calls.filter(
      ([e]) => e === "onboarding_create_attempted",
    )
    expect(attempted).toHaveLength(1)
    expect(io.landing).toHaveBeenCalledTimes(1)
    replay.abort()
  })

  it("opens the own-tag sheet a link asked for once, not again on a replayed start", async () => {
    const take = vi
      .spyOn(openTestSession().page.preBoot, "takeOwnTag")
      .mockReturnValueOnce({ tag: undefined })
    onTestFinished(() => take.mockRestore())
    const { flow, session } = await open()
    await flush()
    expect(flow.state.get().pickingName).toBe(true)
    expect(session.signup.state.get().tagDraft).toBe("")
    flow.picking(false)
    endFlow()
    const replay = new AbortController()
    flow.start(replay.signal)
    await flush()
    expect(flow.state.get().pickingName).toBe(false)
    replay.abort()
  })

  it.each([
    ["@Alice.zk.money", "alice"],
    ["bob_smith", ""],
    ["-dash", ""],
  ])(
    "opens the own-tag sheet on a link's tag %j as the field would take it",
    async (raw, draft) => {
      const take = vi
        .spyOn(openTestSession().page.preBoot, "takeOwnTag")
        .mockReturnValueOnce({ tag: raw })
      onTestFinished(() => take.mockRestore())
      const { flow, session } = await open()
      await flush()
      expect(flow.state.get().pickingName).toBe(true)
      expect(session.signup.state.get().tagDraft).toBe(draft)
    },
  )

  it("opens the drawn tag's passkey sheet a create link asked for, under the kept tag", async () => {
    const take = vi.spyOn(openTestSession().page.preBoot, "takePasskey").mockReturnValueOnce(true)
    onTestFinished(() => take.mockRestore())
    const { flow } = await open(undefined, "drawn")
    await flush()
    expect(flow.state.get()).toMatchObject({ step: "create", chosenTag: "drawn" })
  })

  it("leaves a phone on the drawn tag's Home a create link reaches, for the visitor's own tap", async () => {
    const page = openTestSession().page
    const take = vi.spyOn(page.preBoot, "takePasskey").mockReturnValueOnce(true)
    const phone = vi.spyOn(page.platform.passkey, "onPhone").mockReturnValue(true)
    onTestFinished(() => {
      take.mockRestore()
      phone.mockRestore()
    })
    const { flow, io } = await open(undefined, "drawn")
    await flush()
    expect(flow.state.get().step).not.toBe("create")
    expect(io.makePasskey).not.toHaveBeenCalled()
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("holds the endpoints while a draw runs, and lets go when it lands or is cancelled", async () => {
    let drawn!: (v: { tag: string; grantToken: string }) => void
    const { flow, navigate } = await open(
      vi.fn(() => new Promise<{ tag: string; grantToken: string }>((r) => (drawn = r))),
    )
    void flow.createDrawnWallet()
    await flush()
    expect(flow.state.get().inviteBusy).toBe(true)
    drawn({ tag: "drawn", grantToken: "g" })
    await flush()
    expect(flow.state.get().inviteBusy).toBe(false)
    expect(navigate).toHaveBeenCalledWith("/")
    void flow.createDrawnWallet()
    flow.cancelUnlock()
    expect(flow.state.get().inviteBusy).toBe(false)
  })

  it("reads the kept invite once when it opens, and keeps its code and time", async () => {
    localStorage.setItem("webwallet.inbound-invite", JSON.stringify({ code: "abcd1234", at: 5 }))
    const get = vi.spyOn(deviceStash, "get")
    onTestFinished(() => {
      get.mockRestore()
      localStorage.removeItem("webwallet.inbound-invite")
    })
    const { flow, rerender } = await open()
    rerender({ params: new URLSearchParams() })
    await flush()
    expect(get.mock.calls.filter(([key]) => key === "webwallet.inbound-invite")).toHaveLength(1)
    expect(flow.state.get().invite).toEqual({ code: "abcd1234", at: 5 })
  })

  it("keeps the tag Home shows now, not the one it opened on", async () => {
    const { flow, rerender } = await open(
      vi.fn(async () => ({ tag: "shuffled", grantToken: "g2" })),
      "drawn",
    )
    await flow.rerollDrawnTag()
    rerender({ draftTag: "shuffled" })
    flow.keepDrawnTag()
    expect(flow.state.get()).toMatchObject({ handle: "shuffled", chosenTag: "shuffled" })
  })

  it("opens the passkey step under an own tag once the sheet's Continue picks it", async () => {
    const { flow, io } = await open(undefined, "drawn", {}, true)
    await flow.chooseOwnTag("mine")
    expect(flow.state.get()).toMatchObject({ step: "create", handle: "mine", chosenTag: "mine" })
    await flush()
    expect(io.makePasskey).toHaveBeenCalledOnce()
  })

  it("says it couldn't pick a tag when a shuffle's draw fails", async () => {
    const drawTag = vi
      .fn<() => Promise<{ tag: string; grantToken: string }>>()
      .mockResolvedValueOnce({ tag: "drawn", grantToken: "g" })
      .mockRejectedValueOnce(new Error("offline"))
    const { flow, rerender } = await open(drawTag)
    await flow.createDrawnWallet()
    rerender({ draftTag: "drawn" })
    expect(flow.state.get().inviteNote).toBeUndefined()
    await flow.rerollDrawnTag()
    expect(flow.state.get().inviteNote).toEqual({ kind: "drawFailed" })
  })

  it("drops a failed shuffle's note once a later shuffle settles a tag", async () => {
    const drawTag = vi
      .fn<() => Promise<{ tag: string; grantToken: string }>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ tag: "shuffled", grantToken: "g2" })
    const { flow } = await open(drawTag, "drawn")
    await flow.rerollDrawnTag()
    expect(flow.state.get().inviteNote).toEqual({ kind: "drawFailed" })
    await flow.rerollDrawnTag()
    expect(drawTag).toHaveBeenCalledTimes(2)
    expect(flow.state.get().inviteNote).toBeUndefined()
  })

  it("says nothing of a failed shuffle that a newer one replaced", async () => {
    let fail!: (error: Error) => void
    const drawTag = vi
      .fn<() => Promise<{ tag: string; grantToken: string }>>()
      .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
      .mockResolvedValueOnce({ tag: "shuffled", grantToken: "g2" })
    const { flow } = await open(drawTag, "drawn")
    const replaced = flow.rerollDrawnTag()
    await flow.rerollDrawnTag()
    fail(new Error("offline"))
    await replaced
    expect(flow.state.get().inviteNote).toBeUndefined()
  })

  it("says a checked tag is taken, and goes on to the terms for a free one", async () => {
    const { flow, io } = await open()
    io.getClaimStatus.mockResolvedValueOnce("claimed")
    await flow.unlockAccess("Alice")
    expect(flow.state.get()).toMatchObject({ inviteNote: { kind: "taken", handle: "alice" } })
    await flow.unlockAccess("bob")
    expect(flow.state.get()).toMatchObject({ step: "terms", handle: "bob", inviteBusy: false })
    expect(io.fireOnboarding).toHaveBeenCalledWith("onboarding_handle_checked", {
      status: "available",
    })
  })
})

describe("the pending step's exits", () => {
  const account = async (
    msk: string | null = "0x01",
    terms?: PendingRegistrationRecord["terms"],
  ) => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk })
    const record = pendingRecord({ phase: "awaiting_deposit", terms })
    await seedRegistration(record)
    return record
  }

  it("wakes the session to name a funded record's tag, then enters once", async () => {
    // A ticket sign-up waits on the pending step while its link's claim funds it.
    const record = await account("0x01", {
      deadline: 9_999_999_999,
      proverTip: "0",
      paylinkFunded: true,
      paylinkId: "link-1",
    })
    const { flow, navigate, session } = await open()
    const wake = vi.spyOn(session, "wake")
    expect(flow.state.get().step).toBe("pending")
    await seedRegistration({ ...record, phase: "funded", fundedAt: 1 })
    await flush()
    expect(wake).toHaveBeenCalledWith(session.tasks.registrationIdentity)
    await vi.waitFor(() => expect(session.identity.get().value?.handle).toBe(record.tag))
    await setIdentity({ handle: record.tag, address: record.l2Address, claimedAt: 2 })
    await flush()
    // No passkey record opened it here: the account is recovered on /enter.
    expect(navigate.mock.calls).toEqual([[`/enter?handle=${record.tag}`, { replace: true }]])
  })

  it("sends a signed-out tab's settled record to sign-in, where its key comes back", async () => {
    const record = await account(null)
    const { navigate } = await open()
    await seedRegistration({ ...record, phase: "funded", fundedAt: 1 })
    await flush()
    expect(navigate).toHaveBeenCalledWith(`/enter?handle=${record.tag}`, { replace: true })
  })

  it("claims a stashed link with the kit that arrived after it opened", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    await seedRegistration(pendingRecord())
    const { flow, io, rerender, session } = await open()
    Object.defineProperty(session, "account", {
      value: fixed("account", { getAddress: () => "0xa" }),
    })
    rerender({ paylinkKit: { kit: true } as unknown as PaylinkKit })
    await flow.settlePendingPaylink()
    expect(io.report).not.toHaveBeenCalled()
    expect(io.viewLink).toHaveBeenCalledWith(expect.objectContaining({ kit: true }), "frag")
  })

  it("holds the stashed link's claim from its first read, so Home's own claim waits", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    await seedRegistration(pendingRecord())
    const { flow, io, rerender, session } = await open()
    Object.defineProperty(session, "account", {
      value: fixed("account", { getAddress: () => "0xa" }),
    })
    rerender({ paylinkKit: { kit: true } as unknown as PaylinkKit })
    let held = false
    io.viewLink.mockImplementationOnce(async () => {
      held = session.claims.state.get().running.has("frag")
      return { flavor: "direct" }
    })
    await flow.settlePendingPaylink()
    expect(held).toBe(true)
    expect(session.claims.state.get().running.has("frag")).toBe(false)
  })

  it("follows Home's running claim of the stashed link and claims nothing of its own", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    await seedRegistration(pendingRecord())
    const { flow, io, rerender, session } = await open()
    Object.defineProperty(session, "account", {
      value: fixed("account", { getAddress: () => "0xa" }),
    })
    rerender({ paylinkKit: { kit: true } as unknown as PaylinkKit })
    session.claims.start("frag")
    const tap = flow.settlePendingPaylink()
    await flush()
    expect(flow.state.get().busyStage).toBe("claiming")
    io.ticketActivation.mockReturnValue({ state: "submitted" } as never)
    session.claims.end("frag")
    await tap
    expect(io.claimLink).not.toHaveBeenCalled()
    expect(io.report).not.toHaveBeenCalled()
    expect(flow.state.get().claimLeft).toBe(true)
  })

  it("claims nothing once Home's own claim sent the burn while the tap waited", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    await seedRegistration(pendingRecord())
    const { flow, io, rerender, session } = await open()
    Object.defineProperty(session, "account", {
      value: fixed("account", { getAddress: () => "0xa" }),
    })
    rerender({ paylinkKit: { kit: true } as unknown as PaylinkKit })
    const tap = flow.settlePendingPaylink()
    io.ticketActivation.mockReturnValue({ state: "submitted" } as never)
    await tap
    expect(io.claimLink).not.toHaveBeenCalled()
    expect(flow.state.get().claimLeft).toBe(true)
  })

  it("claims on the next tap once the followed claim ends without sending", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    await seedRegistration(pendingRecord())
    const { flow, io, rerender, session } = await open()
    Object.defineProperty(session, "account", {
      value: fixed("account", { getAddress: () => "0xa" }),
    })
    rerender({ paylinkKit: { kit: true } as unknown as PaylinkKit })
    session.claims.start("frag")
    const tap = flow.settlePendingPaylink()
    await flush()
    session.claims.end("frag")
    await tap
    expect(io.claimLink).not.toHaveBeenCalled()
    expect(io.report).not.toHaveBeenCalled()
    expect(flow.state.get().claimLeft).toBe(false)
    await flow.settlePendingPaylink()
    expect(io.claimLink).toHaveBeenCalledTimes(1)
  })

  it("commits the speed a ticket signup's create tap goes ahead on, and none before it", async () => {
    // The tag step warms the claim's prover and deployment: no service answers here.
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }))
    onTestFinished(() => void vi.unstubAllGlobals())
    stashTicketSignup(tabStash, { fragment: "frag", schedule: { fee: "1", minDeposit: "2" } })
    const decided = { tip: 40n, speed: "faster" as const, withdrawalFee: 7n, picks: 0 }
    const { flow, rerender } = await open(undefined, undefined, {
      ticketSignup: true,
      ticketSpeed: { decision: decided, settle: () => decided },
    })
    expect(peekTicketSignup(tabStash)?.proverTip).toBeUndefined()
    flow.leaveTerms(false)
    expect(peekTicketSignup(tabStash)).toMatchObject({
      proverTip: "40",
      speed: "faster",
      withdrawalFee: "7",
    })

    // A tap ahead of the quote settles on Standard.
    const standard = { tip: 0n, speed: "standard" as const, withdrawalFee: 7n, picks: 0 }
    const settle = vi.fn(() => standard)
    rerender({ ticketSpeed: { decision: undefined, settle } })
    flow.leaveTerms(false)
    expect(settle).toHaveBeenCalledOnce()
    expect(peekTicketSignup(tabStash)).toMatchObject({ proverTip: "0", speed: "standard" })
  })

  it("saves the shown speed to the terms before the tapped claim burns", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    const record = pendingRecord({ terms: { deadline: 9_999_999_999, proverTip: "0" } })
    await seedRegistration(record)
    const { flow, io, rerender, session } = await open()
    Object.defineProperty(session, "account", {
      value: fixed("account", { getAddress: () => "0xa" }),
    })
    const decision = { tip: 40n, speed: "faster" as const, withdrawalFee: 7n, picks: 0 }
    rerender({
      paylinkKit: { kit: true } as unknown as PaylinkKit,
      ticketSpeed: { decision, settle: () => decision },
    })
    let burned: unknown
    io.claimLink.mockImplementationOnce(async () => {
      burned = loadRegistrationTerms(session.registrations, record.account, record.tag)
    })
    await flow.settlePendingPaylink()
    expect(burned).toMatchObject({ proverTip: "40", speed: "faster", withdrawalFee: "7" })
  })

  it("burns the speed the claim tap saw, not a quote that refreshed while the passkey ran", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    const record = pendingRecord({ terms: { deadline: 9_999_999_999, proverTip: "0" } })
    await seedRegistration(record)
    const { flow, io, rerender, session } = await open()
    const seen = { tip: 40n, speed: "faster" as const, withdrawalFee: 7n, picks: 0 }
    const later = { tip: 90n, speed: "faster" as const, withdrawalFee: 7n, picks: 0 }
    // No account in the session: the claim tap recovers the keys with a passkey first.
    const kit = { kit: true } as unknown as PaylinkKit
    rerender({ paylinkKit: kit, ticketSpeed: { decision: seen, settle: () => seen } })
    const account = { getAddress: () => ({ toString: () => record.l2Address }) }
    io.reuse.mockImplementationOnce(async () => {
      rerender({ paylinkKit: kit, ticketSpeed: { decision: later, settle: () => later } })
      return { account }
    })
    let burned: unknown
    io.claimLink.mockImplementationOnce(async () => {
      burned = loadRegistrationTerms(session.registrations, record.account, record.tag)
    })
    await flow.settlePendingPaylink()
    expect(io.reuse).toHaveBeenCalledOnce()
    expect(burned).toMatchObject({ proverTip: "40" })
  })

  it("claims nothing when the tapped speed cannot be saved", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    await seedRegistration(pendingRecord({ terms: { deadline: 9_999_999_999, proverTip: "0" } }))
    const { flow, io, rerender, session } = await open()
    Object.defineProperty(session, "account", {
      value: fixed("account", { getAddress: () => "0xa" }),
    })
    const decision = { tip: 40n, speed: "faster" as const, withdrawalFee: 7n, picks: 0 }
    rerender({
      paylinkKit: { kit: true } as unknown as PaylinkKit,
      ticketSpeed: { decision, settle: () => decision },
    })
    testWalletDbs().onApply = () => {
      throw new Error("disk full")
    }
    await flow.settlePendingPaylink()
    testWalletDbs().onApply = undefined
    expect(io.claimLink).not.toHaveBeenCalled()
  })

  it("steers a failed record back to the invitation", async () => {
    const record = await account()
    const { flow, navigate } = await open()
    await seedRegistration({ ...record, phase: "failed_terminal" })
    await flush()
    expect(flow.state.get()).toMatchObject({ step: "invite", inviteNote: { kind: "failed" } })
    expect(navigate).toHaveBeenCalledWith("/claim", { replace: true })
  })

  it.each([true, false])(
    "past the pending step, expects the earned fee as the tag's saved terms say (%s)",
    async (earnedExpected) => {
      const record = pendingRecord({ terms: { deadline: 9_999_999_999, earnedExpected } })
      await seedRegistration(record)
      const { flow } = await open()
      await seedRegistration({ ...record, phase: "failed_terminal" })
      await flush()
      expect(flow.state.get().step).toBe("invite")
      expect(flow.expectedEarned()).toBe(earnedExpected)
    },
  )

  it("reports a signup's completion once, before a save that fails, and enters on the retry", async () => {
    await account()
    const { flow, io, navigate } = await open()
    testWalletDbs().onApply = () => {
      throw new Error("disk full")
    }
    await flow.enterPastClaim("taga")
    testWalletDbs().onApply = undefined
    expect(flow.state.get().entryFailed).toBe(true)
    expect(navigate).not.toHaveBeenCalled()
    flow.retryEntry()
    await vi.waitFor(() => expect(flow.state.get().entryFailed).toBe(false))
    const completed = io.fireOnboarding.mock.calls.filter(([e]) => e === "onboarding_completed")
    expect(completed).toHaveLength(1)
    expect(navigate).toHaveBeenCalled()
  })
})

describe("an activated signup's deposit sheet", () => {
  const LINK_FUNDED = {
    deadline: 9_999_999_999,
    proverTip: "0",
    paylinkFunded: true,
    paylinkId: "l",
  }
  it.each([
    ["asked for when the entry lands on Home", undefined, false, true],
    ["not asked for when the entry lands on the page the visit came for", "/pay/abc", false, false],
    ["not asked for when the link the signup claimed pays its deposit", undefined, true, false],
  ])("is %s", async (_, next, linkFunded, asked) => {
    const { flow, io, session, navigate } = await open(undefined, "drawn", { next })
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const made = {
      getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    io.saveMadeAccount.mockResolvedValueOnce(made)
    io.claimTag.mockImplementationOnce(async () => {
      // The claim files the account's record, which a link-funded signup's terms mark.
      if (linkFunded) await seedRegistration(pendingRecord({ terms: LINK_FUNDED }))
      return { kind: "custody", oxideAccount: `0x${"0".repeat(38)}f1` }
    })
    flow.activateAccount()
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled())
    expect(session.page.depositSheet.get()).toBe(asked)
  })

  it("is asked for on Home when a signup from another page files its pending record", async () => {
    const { flow, io, session, navigate } = await open(undefined, "drawn", { next: "/request" })
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const made = {
      getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    io.saveMadeAccount.mockResolvedValueOnce(made)
    io.claimTag.mockImplementationOnce(async () => {
      await seedRegistration(pendingRecord())
      return { kind: "custody", oxideAccount: `0x${"0".repeat(38)}f1` }
    })
    flow.activateAccount()
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled())
    expect(session.page.depositSheet.get()).toBe(true)
    expect(navigate).toHaveBeenLastCalledWith("/", expect.anything())
  })
})

describe("a completed signup's resumed flag", () => {
  const completions = (io: { fireOnboarding: ReturnType<typeof vi.fn> }) =>
    io.fireOnboarding.mock.calls.filter(([e]) => e === "onboarding_completed").map(([, p]) => p)

  it("is false for the account this screen's own passkey created", async () => {
    const { flow, io, session } = await open()
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const made = {
      getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    io.saveMadeAccount.mockResolvedValueOnce(made)
    io.claimTag.mockResolvedValueOnce({ kind: "custody", oxideAccount: `0x${"0".repeat(38)}f1` })
    flow.leaveTerms(true)
    await vi.waitFor(() => expect(completions(io)).toHaveLength(1))
    expect(completions(io)[0]).toMatchObject({ resumed: false })
  })

  it("is true for a pending record an earlier visit left, entered with its passkey", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    const record = pendingRecord({ terms: { deadline: 9_999_999_999, proverTip: "0" } })
    await seedRegistration(record)
    const { flow, io, rerender } = await open()
    expect(flow.state.get().step).toBe("pending")
    rerender({ paylinkKit: { kit: true } as unknown as PaylinkKit })
    const account = { getAddress: () => ({ toString: () => record.l2Address }) }
    io.reuse.mockResolvedValueOnce({ account })
    await flow.settlePendingPaylink()
    expect(io.reuse).toHaveBeenCalledOnce()
    expect(completions(io)).toEqual([expect.objectContaining({ resumed: true })])
  })
})

describe("an open record that owes its deposit", () => {
  const LIVE = { deadline: 9_999_999_999, proverTip: "0" }

  it("leaves the pending step for the deposit sheet's way in", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    await seedRegistration(pendingRecord({ terms: LIVE }))
    const { flow, navigate } = await open()
    // No passkey opened it here: sign-in brings its key back and lands on the sheet.
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/enter?handle=taga", { replace: true }),
    )
    expect(navigate.mock.calls.flat().join()).not.toContain("/claim")
    expect(flow.state.get().step).not.toBe("invite")
  })

  it("keeps a ticket sign-up's record on the pending step, whose claim funds it", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
    await seedRegistration(
      pendingRecord({ terms: { ...LIVE, paylinkFunded: true, paylinkId: "link-1" } }),
    )
    const { flow, navigate, session } = await open()
    await flush()
    expect(flow.state.get().step).toBe("pending")
    expect(session.page.depositSheet.get()).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
  })
})
