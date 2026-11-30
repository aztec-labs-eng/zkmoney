// The signup flow over a real session: its passkey attempts, its lifecycle and its exits.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import {
  fixed,
  loadRegistrationTerms,
  peekTicketSignup,
  stashTicketSignup,
} from "@obsidion/front-core"

import {
  createPasskeyTelemetry,
  type PasskeyCeremonyProps,
  type PasskeyRequestScope,
} from "@obsidion/passkey-web"
import {
  openSignupFlow,
  type SignupInputs,
} from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import type { GateResult } from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import type { BrowserPasskey } from "../../../src/platform/browserPlatform"
import { scopeOfStatus } from "../../../src/platform/auth/passkeyAttemptScope"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { signupBackup } from "../../../src/app/signupBackup"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { testCore, closeTestSession } from "../../support/page"
import {
  pageHide,
  passkeyTelemetryHarness,
  type HeldRequest,
} from "../../support/passkeyTelemetryHarness"
import { pendingRecord, seedRegistration } from "../../support/registrationFixtures"
import { tabStash } from "../../../src/platform/storage/tabStash"
import type { PaylinkKit } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { openTestSession } from "../../support/session"
import { setIdentity } from "../../support/identity"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const LAPTOP: GateResult<BrowserPasskey> = {
  choice: "computer",
  route: "this-device",
  reach: "ok",
  creation: { local: false, chromeTip: false },
  signal: new AbortController().signal,
}
/** The account a create builds; collecting its keys fails, which is no part of these tests. */
const built = { getAddress: () => ({ toString: () => `0x${"ab".repeat(32)}` }) }

let events: PasskeyCeremonyProps[]
let harness: Awaited<ReturnType<typeof passkeyTelemetryHarness>>
let ended: AbortController

beforeEach(async () => {
  sessionStorage.clear()
  events = []
})
afterEach(() => {
  ended?.abort()
  pageHide()
  closeTestSession()
})

/** A flow over the test session; every outside call is a spy or the test's own. */
async function open(
  drawTag = vi.fn(async () => ({ tag: "drawn", grantToken: "g" })),
  draftTag?: string,
  over: Partial<SignupInputs> = {},
  /** The build offers a backup at sign-up, so a passkey is held until the claim. */
  backupOffered = false,
) {
  const session = openTestSession({
    wallet: { networkId: "0xnet" },
    contractService: {},
    auth: {
      useLaptopCreation: vi.fn(),
      recoverFromCache: async () => undefined,
      recordsStale: () => false,
      createdFacts: () => ({ securityKey: false }),
      lockOut: vi.fn(),
    },
  })
  await session.registrations.ready
  const telemetry = createPasskeyTelemetry({ send: (props) => void events.push(props) })
  harness = await passkeyTelemetryHarness(telemetry)
  const io = {
    telemetry: () => telemetry,
    fire: vi.fn(),
    fireOnboarding: vi.fn(),
    landing: vi.fn(),
    report: vi.fn(),
    drawTag,
    getClaimStatus: vi.fn(async (): Promise<"reserved" | "claimed"> => "reserved"),
    makePasskey: vi.fn(),
    saveMadeAccount: vi.fn(async () => built),
    claimTag: vi.fn(),
    reuse: vi.fn(),
    viewLink: vi.fn(async () => ({ flavor: "direct" })),
    claimLink: vi.fn(async () => {}),
    ticketActivation: vi.fn(() => ({ state: "ready", stash: { fragment: "frag" } })),
  }
  const gate = { gate: vi.fn(async () => LAPTOP), cancel: vi.fn(), dismiss: vi.fn() }
  const navigate = vi.fn()
  /** The screen's latest render. */
  let inputs: SignupInputs = {
    navigate,
    gate,
    ticketHeld: false,
    embedded: draftTag !== undefined,
    draftTag,
    ticketSignup: false,
    pathname: "/claim",
    params: new URLSearchParams(),
    ...over,
  }
  const front = {
    ...session.page.signupFront(session.page),
    ...(backupOffered && { signupBackup }),
    discardPasskey: vi.fn(),
  }
  const flow = openSignupFlow({ session, front, io: io as never }, () => inputs)
  /** A rerender: a new inputs object, as the screen makes each render. */
  const rerender = (patch: Partial<SignupInputs>) => void (inputs = { ...inputs, ...patch })
  ended = new AbortController()
  flow.start(ended.signal)
  return { flow, io, front, gate, navigate, session, rerender }
}

/** The next create asks the browser once and waits for the test. */
function heldCreate(io: { makePasskey: ReturnType<typeof vi.fn> }) {
  const held: { request?: HeldRequest; signal?: AbortSignal } = {}
  io.makePasskey.mockImplementationOnce(
    async (_a: unknown, status: unknown, _h: unknown, opts: { signal: AbortSignal }) => {
      held.signal = opts.signal
      held.request = harness.request(
        "create",
        undefined,
        scopeOfStatus(status) as PasskeyRequestScope,
      )
      await held.request.settled
      return { credentialId: "made" }
    },
  )
  return held
}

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
    expect(events).toEqual([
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
    expect(events).toEqual([expect.objectContaining({ outcome: "succeeded", phone_reach: "ok" })])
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
    ended.abort()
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
    expect(events).toEqual([])
    flow.closeToInvite()
    pageHide()
    await flush()
    expect(events).toEqual([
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

describe("a passkey made before the claim", () => {
  it("is held with no account saved, and a new tag gives it up", async () => {
    const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    flow.createChosenAccount()
    await flush()
    expect(flow.state.get()).toMatchObject({ step: "ready", rootPasskey: { securityKey: false } })
    expect(session.device.get().storageId).toBeNull()
    expect(io.saveMadeAccount).not.toHaveBeenCalled()
    expect(io.fireOnboarding.mock.calls.map(([name]) => name)).not.toContain(
      "onboarding_account_created",
    )

    await flow.rerollDrawnTag()
    expect(flow.state.get()).toMatchObject({ step: "invite", rootPasskey: undefined })
    expect(session.device.get().storageId).toBeNull()
    expect(front.discardPasskey).toHaveBeenCalledWith("made")
  })

  it("is given up by a pick of the visitor's own tag, even when its manager refuses the delete", async () => {
    const { flow, io, front } = await open(undefined, "drawn", {}, true)
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    flow.createChosenAccount()
    await flush()
    front.discardPasskey.mockImplementation(() => {
      throw new Error("refused")
    })
    await expect(flow.pickOwnTag("mine")).resolves.toBeUndefined()
    expect(flow.state.get()).toMatchObject({ step: "invite", rootPasskey: undefined })
  })

  it("keeps its saved account once a claim ran for it, even one the claim refused", async () => {
    // The device names the passkey the create below makes, as a saved account's does.
    await writeDeviceKeys(testCore().database, { storageId: "a1", credentialId: "made" })
    const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const saved = {
      getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    io.saveMadeAccount.mockResolvedValueOnce(saved)
    io.claimTag.mockRejectedValueOnce(new Error("refused"))
    flow.createChosenAccount()
    await flush()
    flow.activateAccount()
    await vi.waitFor(() => expect(io.claimTag).toHaveBeenCalledOnce())
    await flush()
    await flow.rerollDrawnTag()
    expect(front.discardPasskey).not.toHaveBeenCalled()
    // The next claim runs for the same account under the new tag.
    expect(session.device.get().credentialId).toBe("made")
    expect(flow.state.get().keys).toBeDefined()
  })

  it.each([
    ["commits keeps its account", true],
    ["fails is given up", false],
  ])(
    "waits on a save the busy sheet's close left running: one that %s",
    async (_, commits) => {
      // The device names the passkey the create below makes, as a saved account's does.
      await writeDeviceKeys(testCore().database, { storageId: "a1", credentialId: "made" })
      const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
      const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
      const saved = {
        getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
        getAuthProvider: () => authProvider,
      }
      Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
      io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
      let settle!: () => void
      io.saveMadeAccount.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () => (commits ? resolve(saved) : reject(new Error("save failed")))
          }),
      )
      flow.createChosenAccount()
      await flush()
      flow.activateAccount()
      await vi.waitFor(() => expect(io.saveMadeAccount).toHaveBeenCalledOnce())
      flow.closeBusySheet(false)
      const dropped = flow.rerollDrawnTag()
      await flush()
      expect(front.discardPasskey).not.toHaveBeenCalled()

      settle()
      await dropped
      expect(io.claimTag).not.toHaveBeenCalled()
      if (commits) {
        expect(front.discardPasskey).not.toHaveBeenCalled()
        expect(session.device.get().credentialId).toBe("made")
        expect(flow.state.get().keys).toBeDefined()
      } else {
        expect(front.discardPasskey).toHaveBeenCalledWith("made")
        expect(flow.state.get()).toMatchObject({ step: "invite", keys: undefined })
      }
    },
  )

  it("is never one an earlier visit made, even after this visit adds its backup", async () => {
    await writeDeviceKeys(testCore().database, {
      storageId: "a1",
      credentialId: "earlier",
      msk: "0x01",
    })
    const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
    const address = `0x${"cd".repeat(32)}`
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const account = {
      getAddress: () => ({ toString: () => address }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, {
      sessionKeys: async () => ({ secretKey: {}, authProvider }),
      recoverFromCache: async () => ({ expectedAddress: address, credentialId: "earlier" }),
    })
    io.reuse.mockResolvedValueOnce({ account })
    const add = vi.fn(async ({ session: s }: { session: unknown }) => ({
      account,
      session: s,
      passkey: { securityKey: true },
    }))
    Object.assign(front, {
      signupBackup: {
        ...signupBackup,
        passkeyOf: () => ({ securityKey: false }),
        add,
      },
    })
    flow.backupFromHome()
    await flush()
    flow.addBackup()
    await vi.waitFor(() => expect(flow.state.get().backupPasskey).toBeDefined())
    await flow.rerollDrawnTag()
    expect(front.discardPasskey).not.toHaveBeenCalled()
  })
})

describe("the signup's lifecycle", () => {
  it("takes the tap before boot once, in the start a replay keeps, and reports its landing once", async () => {
    openTestSession().page.preBoot.setCreate(true)
    const { flow, io } = await open()
    // The first start is StrictMode's: aborted before its microtask runs.
    ended.abort()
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
  const account = async (msk: string | null = "0x01") => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", msk })
    const record = pendingRecord({ phase: "awaiting_deposit" })
    await seedRegistration(record)
    return record
  }

  it("wakes the session to name a funded record's tag, then enters once", async () => {
    const record = await account()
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
