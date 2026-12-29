// The sign-in flow on /enter: its arrival, the tag field, the completion writes and the reload guard.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { service } from "@obsidion/front-core"
import { SLOW_READ_MS } from "@obsidion/wallet-features/flows/onboarding/signInFlow"
import { savedIdentity } from "../../support/identity"
import { committed, seedDeviceKeys, closeTestSession } from "../../support/page"
import {
  ceremonyRequired,
  confirmResult,
  flush,
  FOUND,
  named,
  openSignIn,
  remember,
  resolved,
  typeTag,
} from "../../support/signIn"

let opened: Awaited<ReturnType<typeof openSignIn>>[] = []
const open = async (...args: Parameters<typeof openSignIn>) => {
  const flow = await openSignIn(...args)
  opened.push(flow)
  return flow
}

beforeEach(() => sessionStorage.clear())
afterEach(() => {
  for (const { ended } of opened) ended.abort()
  opened = []
  closeTestSession()
})

describe("the arrival", () => {
  it("probes the ceremony-free sources first; with none the screen shows, prepared, with no prompt", async () => {
    const { flow, io, lastEntry } = await open()
    expect(io.enterWithPasskey).toHaveBeenCalledTimes(1)
    expect(lastEntry()).toMatchObject({ cacheOnly: true })
    expect(lastEntry().restoreCache).toBeUndefined()
    expect(flow.state.get()).toMatchObject({ shown: true, prepared: "ready", refusal: undefined })
    // The probe fetched the manifest and made the one cache proof: nothing more to prepare.
    expect(io.warm).not.toHaveBeenCalled()
    expect(io.landing).toHaveBeenCalledWith("login")
  })

  it("a cached key enters with no screen, and the strict reload's tag is never read", async () => {
    const { flow, io, lastEntry, navigate } = await open("handle=bob&strict=1", { start: false })
    io.enterWithPasskey.mockResolvedValueOnce(named("bob"))
    flow.start(new AbortController().signal)
    await flush()
    expect(lastEntry()).toMatchObject({ tag: "bob", strictTag: true, cacheOnly: true })
    expect(io.lookup).not.toHaveBeenCalled()
    expect(flow.state.get().shown).toBe(false)
    expect(navigate).toHaveBeenCalledWith("/", { replace: true })
  })

  it("the arrival handle seeds the field with no read; Login reads it and pins its keys", async () => {
    const { flow, io, lastEntry, entered } = await open("handle=Alice", { start: false })
    io.lookup.mockResolvedValueOnce(resolved())
    await opened[0]!.start()
    expect(flow.state.get().typed).toBe("alice")
    expect(io.lookup).not.toHaveBeenCalled()
    io.enterWithPasskey.mockResolvedValueOnce(named())
    flow.login()
    await flush()
    expect(io.lookup).toHaveBeenCalledTimes(1)
    expect(lastEntry()).toMatchObject({ tag: "alice", hints: FOUND, restoreCache: false })
    expect(io.fire).toHaveBeenCalledWith("passkey_by_tag_lookup_resolved", { more_keys: false })
    expect(entered()).toBe(true)
  })

  it("a read that failed before anything was asked or written shows the screen, which prepares itself", async () => {
    const { flow, io, session, failures, navigate } = await open("", { start: false })
    io.enterWithPasskey.mockRejectedValueOnce(new Error("rpc down"))
    await opened[0]!.start()
    expect(flow.state.get()).toMatchObject({ shown: true, prepared: "ready" })
    expect(io.warm).toHaveBeenCalledTimes(1)
    expect(session.auth.recoverFromCache).toHaveBeenCalledTimes(1)
    expect(io.report).not.toHaveBeenCalled()
    expect(failures()).toEqual([["enter", "unknown"]])
    expect(navigate).not.toHaveBeenCalled()
  })

  it("a write that failed after the probe committed shows its card: Retry re-probes", async () => {
    const { flow, io, lastEntry } = await open("", { start: false })
    const disk = Object.assign(new Error("disk full"), { committed: true })
    io.enterWithPasskey.mockRejectedValueOnce(disk)
    await opened[0]!.start()
    const { refusal } = flow.state.get()
    expect(refusal).toMatchObject({ name: "error", probeCommitted: true })
    expect(flow.retryable(refusal!)).toBe(true)
    expect(io.report).toHaveBeenCalledTimes(1)
    flow.rerun()
    await flush()
    expect(io.enterWithPasskey).toHaveBeenCalledTimes(2)
    expect(lastEntry().cacheOnly).toBe(true)
    expect(flow.state.get().shown).toBe(true)
  })

  it("a probe whose session moved after its commit is reported, and counts no failed entry", async () => {
    const { WalletError } = await import("@obsidion/front-core")
    const { io, failures } = await open("", { start: false })
    const moved = Object.assign(new WalletError("account.sessionChanged"), { committed: true })
    io.enterWithPasskey.mockRejectedValueOnce(moved)
    await opened[0]!.start()
    expect(io.report).toHaveBeenCalledWith(moved, "enter")
    expect(failures()).toEqual([])
    expect(io.fireOnboarding).not.toHaveBeenCalledWith("login_failed", expect.anything())
  })

  it("?choose=1 skips the probe and prepares the screen; nothing opens once it is ready", async () => {
    let warm!: (value: object) => void
    const { flow, io, session } = await open("choose=1", { start: false })
    io.warm.mockReturnValueOnce(new Promise<object>((r) => (warm = r)))
    await opened[0]!.start()
    expect(io.enterWithPasskey).not.toHaveBeenCalled()
    expect(flow.state.get()).toMatchObject({ shown: true, prepared: "pending" })
    warm({})
    await flush()
    expect(flow.state.get().prepared).toBe("ready")
    expect(session.auth.recoverFromCache).toHaveBeenCalledTimes(1)
    expect(io.enterWithPasskey).not.toHaveBeenCalled()
  })

  it("waits for a held cache proof, and a failed preparation prepares again", async () => {
    let proved!: (value: undefined) => void
    const { flow, io, session } = await open("choose=1", { start: false })
    vi.mocked(session.auth.recoverFromCache).mockReturnValueOnce(
      new Promise<undefined>((r) => (proved = r)),
    )
    io.warm.mockRejectedValueOnce(new Error("offline"))
    await opened[0]!.start()
    expect(flow.state.get().prepared).toBe("failed")
    flow.prepare()
    await flush()
    expect(flow.state.get().prepared).toBe("pending")
    proved(undefined)
    await flush()
    expect(flow.state.get().prepared).toBe("ready")
    expect(io.enterWithPasskey).not.toHaveBeenCalled()
  })

  it("a cancelled probe whose read ends needing a ceremony shows no screen and reads nothing", async () => {
    let release!: (value: unknown) => void
    const { flow, io, navigate } = await open("handle=alice", { start: false })
    io.enterWithPasskey.mockReturnValueOnce(new Promise((r) => (release = r)))
    await opened[0]!.start()
    flow.cancel()
    expect(navigate).toHaveBeenCalledWith("/claim", { replace: true })
    release(ceremonyRequired)
    await flush()
    expect(flow.state.get().shown).toBe(false)
    expect(io.lookup).not.toHaveBeenCalled()
  })
})

describe("the flow's lifecycle", () => {
  it("a start aborted at once, as StrictMode replays it, leaves only the replay to probe and enter", async () => {
    const { flow, io, navigate } = await open("", { start: false })
    io.enterWithPasskey.mockResolvedValue(named())
    const first = new AbortController()
    flow.start(first.signal)
    first.abort()
    await opened[0]!.start()
    expect(io.enterWithPasskey).toHaveBeenCalledTimes(1)
    expect(navigate.mock.calls.filter(([to]) => to === "/")).toHaveLength(1)
  })

  it("the chooser arrival seeds the handle again on the replay, and reads nothing", async () => {
    const { flow, io } = await open("choose=1&handle=alice", { start: false })
    const first = new AbortController()
    flow.start(first.signal)
    await flush()
    first.abort()
    await opened[0]!.start()
    expect(flow.state.get().typed).toBe("alice")
    expect(io.lookup).not.toHaveBeenCalled()
  })

  it("waits for the wallet: nothing runs before it is ready, and leaving first runs nothing", async () => {
    let ready!: (wallet: object) => void
    const wallet = service(
      "wallet",
      { from: [], retry: "manual" },
      () => new Promise<object>((r) => (ready = r)),
    )
    const { io, ended } = await open("", { wallet })
    expect(io.enterWithPasskey).not.toHaveBeenCalled()
    ready({ networkId: "0xnet" })
    await flush()
    expect(io.enterWithPasskey).toHaveBeenCalledTimes(1)

    const late = service(
      "wallet",
      { from: [], retry: "manual" },
      () => new Promise<object>(() => {}),
    )
    const left = await open("", { wallet: late })
    left.ended.abort()
    await flush()
    expect(left.io.enterWithPasskey).not.toHaveBeenCalled()
    expect(left.gate.cancel).toHaveBeenCalled()
    ended.abort()
  })

  it("leaving ends the attempt behind the prompt and its gate", async () => {
    const { flow, io, gate, ended, lastEntry } = await open()
    io.enterWithPasskey.mockReturnValueOnce(new Promise(() => {}))
    flow.showPasskeys()
    ended.abort()
    expect((lastEntry().signal as AbortSignal).aborted).toBe(true)
    expect(gate.cancel).toHaveBeenCalled()
  })
})

describe("the field", () => {
  it("typing reads nothing; Login reads the tag and signs in to its one-key account", async () => {
    const { flow, io, lastEntry, entered } = await open()
    io.lookup.mockResolvedValue(resolved("bob"))
    flow.tagChanged("@Bob")
    await new Promise((r) => setTimeout(r, SLOW_READ_MS + 20))
    expect(io.lookup).not.toHaveBeenCalled()
    io.enterWithPasskey.mockResolvedValueOnce(named("bob"))
    flow.login()
    await flush()
    expect(io.lookup).toHaveBeenCalledWith("bob", expect.anything())
    expect(lastEntry()).toMatchObject({ tag: "bob", hints: { ...FOUND } })
    expect(entered()).toBe(true)
  })

  it("Login is off while its read runs, which turns slow after a while; an edit drops it", async () => {
    const { flow, io } = await open()
    io.lookup.mockReturnValueOnce(new Promise(() => {}))
    flow.tagChanged("bob")
    flow.login()
    await flush()
    expect(flow.state.get()).toMatchObject({ resolving: true, slow: false })
    flow.login()
    expect(io.lookup).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r, SLOW_READ_MS + 20))
    expect(flow.state.get().slow).toBe(true)
    flow.tagChanged("bobb")
    expect(flow.state.get()).toMatchObject({ resolving: false, slow: false })
    await typeTag(flow, "bobb")
    expect(io.lookup).toHaveBeenLastCalledWith("bobb", expect.anything())
  })

  it("a tag the list shows names its row on Login, with no read", async () => {
    await remember({ credentialId: "cred-alice", usertag: "alice" })
    const { flow, io } = await open()
    flow.tagChanged("alice")
    await new Promise((r) => setTimeout(r, SLOW_READ_MS + 20))
    expect(flow.state.get().notice).toBeUndefined()
    flow.login()
    await flush()
    expect(flow.state.get().notice).toEqual({ kind: "listed", tag: "alice" })
    expect(io.lookup).not.toHaveBeenCalled()
  })

  it("an answer for a tag the field has left never shows", async () => {
    const { flow, io } = await open()
    let older!: (value: unknown) => void
    io.lookup.mockReturnValueOnce(new Promise((r) => (older = r)))
    await typeTag(flow, "alice")
    flow.tagChanged("alicex")
    older({ kind: "notFound" })
    await flush()
    expect(flow.state.get()).toMatchObject({ notice: undefined, found: undefined })
  })

  it("after a read says why the tag cannot sign in, Login reads nothing until an edit", async () => {
    const { flow, io } = await open()
    await typeTag(flow, "alice")
    expect(flow.state.get().notice).toEqual({ kind: "notFound", tag: "alice" })
    flow.login()
    await flush()
    expect(io.lookup).toHaveBeenCalledTimes(1)
    await typeTag(flow, "alicia")
    expect(io.lookup).toHaveBeenCalledTimes(2)
  })

  it("a replayed start lands each answer once", async () => {
    const { flow, failures } = await open("", { start: false })
    const first = new AbortController()
    flow.start(first.signal)
    first.abort()
    await opened[0]!.start()
    await typeTag(flow, "alice")
    expect(failures().filter(([action]) => action === "enter:by-tag")).toHaveLength(1)
  })

  it("an edit ends the other-passkey read: the remembered tag typed again names its row", async () => {
    await remember({ credentialId: "cred-alice", usertag: "alice" })
    const { flow, io } = await open()
    await typeTag(flow, "alice")
    let other!: (value: unknown) => void
    io.lookup.mockReturnValueOnce(new Promise((r) => (other = r)))
    flow.differentPasskey()
    await flush()
    await typeTag(flow, "alicex")
    other(resolved())
    await typeTag(flow, "alice")
    expect(flow.state.get().notice).toEqual({ kind: "listed", tag: "alice" })
    expect(io.lookup).toHaveBeenCalledTimes(2)
  })

  it("Login on a malformed tag reads nothing; a read tag pins exactly once", async () => {
    const { flow, io, lastEntry } = await open()
    flow.tagChanged("-bob")
    flow.login()
    await flush()
    expect(io.lookup).not.toHaveBeenCalled()
    io.lookup.mockResolvedValueOnce(resolved("bob"))
    io.enterWithPasskey.mockResolvedValueOnce(named("bob"))
    await typeTag(flow, "bob")
    expect(io.enterWithPasskey).toHaveBeenCalledTimes(2)
    expect(lastEntry().tag).toBe("bob")
  })

  it("a tag the list shows is not read: its notice names the row, and an edit reads again", async () => {
    await remember({ credentialId: "cred-alice", usertag: "alice" })
    const { flow, io, failures } = await open()
    await typeTag(flow, "@Alice")
    expect(io.lookup).not.toHaveBeenCalled()
    expect(flow.state.get().notice).toEqual({ kind: "listed", tag: "alice" })
    expect(flow.submitReady()).toBe(false)
    expect(failures()).toEqual([])
    flow.login()
    expect(io.lookup).not.toHaveBeenCalled()
    io.lookup.mockResolvedValueOnce(resolved("alicia"))
    await typeTag(flow, "alicia")
    expect(flow.state.get().notice).toBeUndefined()
    expect(io.lookup).toHaveBeenCalledWith("alicia", expect.anything())
  })

  it("a listed tag's other passkey reads the tag and pins the account's keys", async () => {
    await remember({ credentialId: "cred-alice", usertag: "alice" })
    const { flow, io, lastEntry, entered } = await open()
    await typeTag(flow, "alice")
    io.lookup.mockResolvedValueOnce(resolved())
    io.enterWithPasskey.mockResolvedValueOnce(named())
    flow.differentPasskey()
    await flush()
    expect(io.lookup).toHaveBeenCalledWith("alice", expect.anything())
    expect(flow.state.get().notice).toBeUndefined()
    expect(lastEntry().hints).toEqual(FOUND)
    expect(entered()).toBe(true)
  })

  it("an invalid tag runs no read", async () => {
    const { flow, io } = await open()
    await typeTag(flow, "a b")
    expect(io.lookup).not.toHaveBeenCalled()
  })

  it.each([
    ["inconclusive", { kind: "inconclusive" }, "inconclusive", "bytag_inconclusive"],
    ["no account", { kind: "notFound" }, "notFound", "bytag_tag_not_found"],
    ["a stale rollup", { kind: "staleRollup" }, "staleRollup", "bytag_stale_rollup"],
  ])("%s stays inline with its own code; an edit clears it", async (_l, read, kind, code) => {
    const { flow, io, failures } = await open()
    io.lookup.mockResolvedValueOnce(read)
    await typeTag(flow, "alice")
    expect(flow.state.get()).toMatchObject({ notice: { kind, tag: "alice" }, resolving: false })
    expect(flow.state.get().refusal).toBeUndefined()
    expect(failures().at(-1)).toEqual(["enter:by-tag", code])
    flow.tagChanged("bob")
    expect(flow.state.get().notice).toBeUndefined()
  })

  it.each(["reserved", "blocked-reserved"])(
    "a tag with no account whose name is %s reads as reserved",
    async (status) => {
      const { flow, io } = await open()
      io.probeName.mockResolvedValueOnce({ status })
      await typeTag(flow, "alice")
      expect(flow.state.get()).toMatchObject({
        notice: { kind: "reserved", tag: "alice" },
        resolving: false,
      })
    },
  )

  it("a read the network refused says so inline, unreported; Login asks again", async () => {
    const { flow, io, failures, entered } = await open()
    io.lookup.mockRejectedValueOnce(new Error("rpc down"))
    await typeTag(flow, "alice")
    expect(flow.state.get().notice).toEqual({ kind: "lookupFailed", tag: "alice" })
    expect(io.report).not.toHaveBeenCalled()
    expect(failures().at(-1)).toEqual(["enter:by-tag", "bytag_lookup_failed"])
    io.lookup.mockResolvedValueOnce(resolved())
    io.enterWithPasskey.mockResolvedValueOnce(named())
    flow.login()
    await flush()
    expect(io.lookup).toHaveBeenCalledTimes(2)
    expect(entered()).toBe(true)
  })

  it("only the current read lands", async () => {
    const { flow, io } = await open()
    let older!: (value: unknown) => void
    io.lookup.mockReturnValueOnce(new Promise((r) => (older = r)))
    await typeTag(flow, "alice")
    expect(flow.state.get().resolving).toBe(true)
    await typeTag(flow, "alicex")
    expect(flow.state.get().notice).toEqual({ kind: "notFound", tag: "alicex" })
    older(resolved())
    await flush()
    expect(flow.state.get()).toMatchObject({ found: undefined, notice: { kind: "notFound" } })
    expect(io.enterWithPasskey).toHaveBeenCalledTimes(1)
  })

  it("a tag no account holds whose credential list names passkeys: Login asks exactly those", async () => {
    const { flow, io, lastEntry, failures } = await open()
    io.lookup.mockResolvedValueOnce({ kind: "notFound", listed: ["cred-root", "cred-backup"] })
    io.enterWithPasskey.mockResolvedValueOnce(named())
    await typeTag(flow, "alice")
    expect(flow.state.get().notice).toBeUndefined()
    expect(failures()).toEqual([])
    expect(lastEntry()).toMatchObject({
      tag: "alice",
      hints: { credentialIds: ["cred-root", "cred-backup"] },
    })
  })

  it("a typed tag, not the URL's, is the one the pinned entry names", async () => {
    const { flow, io, lastEntry } = await open("handle=alice")
    io.lookup.mockResolvedValueOnce(resolved("bob"))
    await typeTag(flow, "bob")
    expect(lastEntry().tag).toBe("bob")
  })
})

describe("the completion writes", () => {
  it("an entry reported after a cancel writes no identity and navigates nowhere", async () => {
    await seedDeviceKeys({ storageId: "storage-a", credentialId: "cred-alice" })
    const { flow, io, navigate, entered } = await open("handle=alice")
    let release!: (value: unknown) => void
    io.enterWithPasskey.mockReturnValueOnce(new Promise((r) => (release = r)))
    flow.showPasskeys()
    flow.cancel()
    expect(navigate).toHaveBeenCalledWith("/claim", { replace: true })
    release(named())
    await flush()
    expect(await savedIdentity()).toBeNull()
    expect(committed().passkeyMap).toBeNull()
    expect(entered()).toBe(false)
  })

  it("an entry whose session was replaced while it was saved installs nothing", async () => {
    await seedDeviceKeys({ storageId: "storage-a" })
    const { flow, io, entered } = await open()
    io.enterWithPasskey.mockResolvedValueOnce(named("alice", () => false))
    flow.showPasskeys()
    await flush()
    expect(await savedIdentity()).toBeNull()
    expect(entered()).toBe(false)
  })
})

describe("the reload guard", () => {
  const switchesTo = (id: string, result: unknown) => async () => {
    await seedDeviceKeys({ storageId: id })
    return result
  }
  beforeEach(() => seedDeviceKeys({ storageId: "storage-a" }))

  it("a pinned entry that switched accounts reloads with the tag and strict=1, keeping next", async () => {
    const { flow, io, navigate } = await open("handle=alice&next=%2Frequest%23gift")
    io.lookup.mockResolvedValueOnce(resolved("bob"))
    io.enterWithPasskey.mockImplementationOnce(switchesTo("storage-b", named("bob")))
    await typeTag(flow, "bob")
    expect(io.leave).toHaveBeenCalledWith("/enter?handle=bob&strict=1&next=%2Frequest%23gift")
    expect(navigate).not.toHaveBeenCalled()
  })

  it("a ?pick entry that switched accounts reloads without pick", async () => {
    await remember({ credentialId: "cred-alice", usertag: "alice" })
    const { flow, io } = await open("pick=cred-alice")
    io.enterWithPasskey.mockImplementationOnce(switchesTo("storage-b", named()))
    flow.chooseAccount(flow.remembered().candidates[0]!)
    await flush()
    expect(io.leave).toHaveBeenCalledWith("/enter?handle=alice&strict=1")
  })

  it("the strict remount probes under a signal, and a wrong remembered tag confirms", async () => {
    const { flow, io, lastEntry, navigate } = await open("handle=bob&strict=1", { start: false })
    io.enterWithPasskey.mockResolvedValueOnce(confirmResult())
    await opened[0]!.start()
    expect(lastEntry()).toMatchObject({ strictTag: true, cacheOnly: true })
    expect(lastEntry().hints).toBeUndefined()
    expect(io.leave).not.toHaveBeenCalled()
    expect(flow.state.get()).toMatchObject({ confirming: true, selectedTag: "bob" })
    expect(navigate).not.toHaveBeenCalled()
  })

  it("a cancel during the remounted probe aborts it; its uncommitted answer shows nothing", async () => {
    let release!: (value: unknown) => void
    const { flow, io, lastEntry, failures } = await open("handle=bob&strict=1", { start: false })
    io.enterWithPasskey.mockReturnValueOnce(new Promise((r) => (release = r)))
    await opened[0]!.start()
    flow.cancel()
    expect((lastEntry().signal as AbortSignal).aborted).toBe(true)
    release({ entered: false, reason: "unknown" })
    await flush()
    expect(flow.state.get()).toMatchObject({ refusal: undefined, shown: false })
    expect(failures()).toEqual([])
  })
})
