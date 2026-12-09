// @vitest-environment node
// A nameless account account-service holds a claim for: its signup continues as the claim's tag.
import { beforeEach, describe, expect, it } from "vitest"
import { namehash } from "viem/ens"
import { WalletError } from "@obsidion/front-core"
import { savedIdentity } from "../../support/identity"
import { pendingRecord } from "../../support/registrationFixtures"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { seedDeviceKeys } from "../../support/page"
import { confirmResult, flush, L2, nameless } from "../../support/signIn"
import { deferred, signInSuite } from "../../support/signInFlow"

const open = signInSuite()
const hashes = (...tags: string[]) => tags.map((tag) => namehash(`${tag}.zk.money`))
const BOOTSTRAP = "0xE0A0000000000000000000000000000000000001"

beforeEach(() => seedDeviceKeys({ storageId: "storage-a" }))

/**
 * The arrival probe recovers a nameless account whose claims hash to `held`; `extra` adds to its
 * result, and `beforeStart` sees the flow before it starts.
 */
async function arrive(
  search = "",
  held: Promise<string[]> | string[] = hashes("cris"),
  accountServiceTestMode = false,
  extra: object = {},
  beforeStart?: (opened: Awaited<ReturnType<typeof open>>) => void,
) {
  const opened = await open(search, { start: false, accountServiceTestMode })
  beforeStart?.(opened)
  const { io, session } = opened
  io.enterWithPasskey.mockResolvedValueOnce(nameless(session, extra))
  if (held instanceof Promise) io.reservedNameHashes.mockReturnValueOnce(held)
  else io.reservedNameHashes.mockResolvedValueOnce(held)
  // The claim cannot be replayed here, so a matched tag ends on the card that resumes its signup.
  io.claimTag.mockRejectedValue(new Error("claim ledger unavailable"))
  await opened.start()
  return opened
}

describe("the reservation step", () => {
  it("a typed tag that matches restarts that signup after its passkey, claiming nothing", async () => {
    const { flow, io, navigate } = await arrive()
    expect(io.reservedNameHashes).toHaveBeenCalledWith(
      expect.objectContaining({ address: BOOTSTRAP }),
      expect.anything(),
      expect.any(Function),
    )
    expect(flow.state.get()).toMatchObject({ confirming: true, reserved: { tag: "" } })
    flow.confirm("cris")
    await flush()
    expect(io.claimTag).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith("/claim/cris?resume=1&restart=1", { replace: true })
    expect(await savedIdentity()).toBeNull()
  })

  it("a tag that names none of the claims is refused on the step; a decorated form still matches", async () => {
    const { flow, io, navigate } = await arrive()
    flow.confirm("bob")
    expect(flow.state.get().confirmError).toEqual({ kind: "notReserved", tag: "bob" })
    expect(io.claimTag).not.toHaveBeenCalled()
    flow.confirm("cris.zk.money")
    await flush()
    expect(navigate).toHaveBeenCalledWith("/claim/cris?resume=1&restart=1", { replace: true })
  })

  it("the link's tag that names the claim skips the step, into the restarted signup", async () => {
    const { flow, io, navigate, session } = await arrive("handle=cris")
    expect(flow.state.get()).toMatchObject({ confirming: false, refusal: undefined })
    expect(io.claimTag).not.toHaveBeenCalled()
    expect(navigate.mock.calls).toEqual([["/claim/cris?resume=1&restart=1", { replace: true }]])
    expect(session.page.depositSheet.get()).toBe(false)
    expect(await savedIdentity()).toBeNull()
  })

  it("reports the sign-in that restarts the signup once, by the entry it came through", async () => {
    const { io } = await arrive("handle=cris")
    const logins = io.fireOnboarding.mock.calls.filter(([event]) => event === "login_succeeded")
    expect(logins).toEqual([["login_succeeded", { method: "chooser" }]])
  })

  it("the link's tag that names no claim is only the step's seed", async () => {
    const { flow, io, navigate } = await arrive("handle=alice")
    expect(flow.state.get()).toMatchObject({ confirming: true, reserved: { tag: "alice" } })
    expect(io.claimTag).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it("account-service test mode never confirms: a lookup it cannot answer leaves the signup card", async () => {
    const { flow, io } = await arrive("", Promise.reject(new Error("unreachable")), true)
    expect(io.reservedNameHashes).toHaveBeenCalledTimes(1)
    expect(flow.state.get().refusal).toMatchObject({ name: "GrantedRegistrationError" })
  })
})

describe("the tag the account record names", () => {
  it("names a held claim over the confirm step", async () => {
    const { flow, io } = await arrive("", hashes("cris", "dana"), false, { recordTag: "dana" })
    expect(flow.state.get().confirming).toBe(false)
    expect(io.claimTag.mock.calls[0]![2]).toBe("dana")
  })

  it("is claimed again once account-service's claim records hold nothing for the key", async () => {
    const { flow, io } = await arrive("", [], false, { recordTag: "dana" })
    expect(io.claimTag.mock.calls[0]![2]).toBe("dana")
    expect(flow.state.get().refusal?.resumeTag).toBe("dana")
  })

  it("yields to the confirm step when account-service's claim records hold other claims", async () => {
    const { flow, io } = await arrive("", hashes("cris"), false, { recordTag: "dana" })
    expect(flow.state.get()).toMatchObject({ confirming: true })
    expect(io.claimTag).not.toHaveBeenCalled()
  })
})

describe("a registration the sign-in restored from the account record", () => {
  it("enters the wallet as its signup does, on Home's deposit, and claims nothing", async () => {
    const { flow, io, navigate, session } = await arrive("", hashes("dana"), false, {
      recordTag: "dana",
      restored: pendingRecord({ tag: "dana" }),
    })
    expect(await savedIdentity()).toMatchObject({ handle: "dana", address: L2, pending: true })
    expect(session.page.depositSheet.get()).toBe(true)
    expect(navigate.mock.calls).toEqual([["/", { replace: true }]])
    expect(io.reservedNameHashes).not.toHaveBeenCalled()
    expect(io.claimTag).not.toHaveBeenCalled()
    expect(flow.state.get()).toMatchObject({ confirming: false, refusal: undefined })
  })

  /** The identity write's sheet, as the save lands; `refuse` fails that save. */
  const atIdentitySave = (opened: Awaited<ReturnType<typeof open>>, refuse = false) => {
    const seen: boolean[] = []
    testWalletDbs().onApply = (_version, ops) => {
      if (!ops.some(([, value]) => value?.includes('"handle":"dana"'))) return
      seen.push(opened.session.page.depositSheet.get())
      if (refuse) throw new Error("disk full")
    }
    return seen
  }

  it("asks for Home's deposit before the identity swaps Home in", async () => {
    let seen: boolean[] = []
    const extra = { recordTag: "dana", restored: pendingRecord({ tag: "dana" }) }
    await arrive("", hashes("dana"), false, extra, (opened) => (seen = atIdentitySave(opened)))
    expect(seen).toEqual([true])
    expect(await savedIdentity()).toMatchObject({ handle: "dana", pending: true })
  })

  it("drops the deposit it asked for when the identity's save fails", async () => {
    let seen: boolean[] = []
    const extra = { recordTag: "dana", restored: pendingRecord({ tag: "dana" }) }
    const { navigate, session } = await arrive("", hashes("dana"), false, extra, (opened) => {
      seen = atIdentitySave(opened, true)
    })
    expect(seen).toEqual([true])
    expect(await savedIdentity()).toBeNull()
    expect(session.page.depositSheet.get()).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
  })

  it("to another destination, enters there and asks for no deposit sheet", async () => {
    const { navigate, session } = await arrive("next=%2Fsettings", hashes("dana"), false, {
      recordTag: "dana",
      restored: pendingRecord({ tag: "dana" }),
    })
    expect(await savedIdentity()).toMatchObject({ handle: "dana", pending: true })
    expect(session.page.depositSheet.get()).toBe(false)
    expect(navigate).toHaveBeenCalledWith("/settings", { replace: true })
  })

  it("a ticket signup enters Home as its signup does, with no deposit sheet: its link pays", async () => {
    const ticket = { deadline: 1, paylinkFunded: true, paylinkId: "link-1" }
    const { navigate, session } = await arrive("", hashes("dana"), false, {
      recordTag: "dana",
      restored: pendingRecord({ tag: "dana", terms: ticket }),
    })
    expect(await savedIdentity()).toMatchObject({ handle: "dana", address: L2, pending: true })
    expect(session.page.depositSheet.get()).toBe(false)
    expect(navigate.mock.calls).toEqual([["/", { replace: true }]])
  })
})

describe("between attempts", () => {
  it("the reserved card's Back forgets the reservation: the next confirm step is the claim's", async () => {
    const { flow, io, navigate } = await arrive("", hashes("cris"), false, { recordTag: "cris" })
    expect(flow.state.get().refusal).toMatchObject({ name: "ReservedRegistrationError" })
    flow.back()
    expect(flow.state.get()).toMatchObject({ refusal: undefined, shown: true, reserved: undefined })
    io.enterWithPasskey.mockResolvedValueOnce(confirmResult())
    flow.showPasskeys()
    await flush()
    expect(flow.state.get()).toMatchObject({ confirming: true, reserved: undefined })
    io.confirmTag.mockReturnValueOnce({ handle: "alice", address: L2 })
    flow.confirm("alice")
    await flush()
    expect(io.confirmTag).toHaveBeenCalledTimes(1)
    expect(io.claimTag).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith("/", { replace: true })
  })

  it("from a reservation to a registered passkey: the registered tag enters the wallet", async () => {
    const { flow, io, navigate } = await arrive()
    flow.confirm("bob")
    expect(flow.state.get().confirmError).toBeDefined()
    flow.back()
    io.enterWithPasskey.mockResolvedValueOnce(confirmResult())
    flow.showPasskeys()
    await flush()
    expect(flow.state.get()).toMatchObject({ confirming: true, reserved: undefined })
    expect(flow.state.get().confirmError).toBeUndefined()
    io.confirmTag.mockReturnValueOnce({ handle: "alice", address: L2 })
    flow.confirm("alice")
    await flush()
    expect(io.confirmTag).toHaveBeenCalledTimes(1)
    expect(await savedIdentity()).toMatchObject({ handle: "alice", address: L2 })
    expect(navigate).toHaveBeenCalledWith("/", { replace: true })
    expect(navigate).not.toHaveBeenCalledWith("/claim", expect.anything())
  })

  it("from a registered passkey to a reservation: the reserved tag resumes, saving no identity", async () => {
    const { flow, io, session, navigate, start } = await open("", { start: false })
    io.enterWithPasskey.mockResolvedValueOnce(confirmResult())
    await start()
    expect(flow.state.get()).toMatchObject({ confirming: true, reserved: undefined })
    flow.back()
    io.enterWithPasskey.mockResolvedValueOnce(nameless(session))
    io.reservedNameHashes.mockResolvedValueOnce(hashes("cris"))
    io.claimTag.mockRejectedValueOnce(new Error("claim ledger unavailable"))
    flow.showPasskeys()
    await flush()
    expect(flow.state.get()).toMatchObject({ confirming: true, reserved: { tag: "" } })
    flow.confirm("cris")
    await flush()
    expect(io.confirmTag).not.toHaveBeenCalled()
    expect(io.claimTag).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith("/claim/cris?resume=1&restart=1", { replace: true })
    expect(await savedIdentity()).toBeNull()
  })
})

describe("the retry", () => {
  it("a lookup that fails after the commit is the committed card; retry asks again, not the passkey", async () => {
    const { flow, io, session, navigate, failures } = await open("choose=1")
    io.enterWithPasskey.mockResolvedValueOnce(nameless(session))
    io.reservedNameHashes.mockRejectedValueOnce(new WalletError("timeout", "/domain/reservation"))
    flow.showPasskeys()
    await flush()
    const { refusal } = flow.state.get()
    expect(refusal).toMatchObject({ name: "error", committed: true })
    expect(flow.retryable(refusal!)).toBe(true)
    expect(failures()).not.toContainEqual(["enter", "passkey_prompt_closed"])
    expect(navigate).not.toHaveBeenCalled()
    io.reservedNameHashes.mockResolvedValueOnce(hashes("cris"))
    flow.rerun()
    await flush()
    expect(io.enterWithPasskey).toHaveBeenCalledTimes(1)
    expect(io.reservedNameHashes).toHaveBeenCalledTimes(2)
    expect(flow.state.get()).toMatchObject({ confirming: true, reserved: { tag: "" } })
  })

  it("the committed card's way on continues the signup rather than starting one", async () => {
    const { flow, navigate } = await arrive("", Promise.reject(new Error("offline")))
    expect(flow.state.get().refusal?.committed).toBe(true)
    flow.continueSignup()
    expect(navigate).toHaveBeenCalledWith("/claim?resume=1", { replace: true })
  })

  it("a sign-in failure before any commit retries the sign-in, not the lookup", async () => {
    const { flow, io } = await open("choose=1")
    io.enterWithPasskey.mockRejectedValueOnce(new Error("rpc down"))
    flow.showPasskeys()
    await flush()
    const { refusal } = flow.state.get()
    expect(refusal).toMatchObject({ name: "error" })
    expect(refusal?.committed).toBeUndefined()
    io.enterWithPasskey.mockRejectedValueOnce(new Error("rpc down"))
    flow.rerun()
    await flush()
    expect(io.enterWithPasskey).toHaveBeenCalledTimes(2)
    expect(io.reservedNameHashes).not.toHaveBeenCalled()
  })
})

describe("a late answer", () => {
  it("to the lookup, after Cancel sign-in, does nothing", async () => {
    const lookup = deferred<string[]>()
    const { flow, navigate } = await arrive("", lookup.promise)
    flow.cancel()
    expect(navigate).toHaveBeenCalledWith("/claim", { replace: true })
    navigate.mockClear()
    lookup.resolve(hashes("cris"))
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    expect(flow.state.get()).toMatchObject({ confirming: false, refusal: undefined })
  })

  it("of a failed lookup, after Cancel sign-in, reports nothing", async () => {
    const lookup = deferred<string[]>()
    const { flow, io } = await arrive("", lookup.promise)
    flow.cancel()
    lookup.reject(new Error("offline"))
    await flush()
    expect(io.report).not.toHaveBeenCalled()
    expect(flow.state.get().refusal).toBeUndefined()
  })

  it("to the retry's lookup, after Cancel sign-in, leaves nothing behind", async () => {
    const { flow, io, navigate } = await arrive("", Promise.reject(new Error("offline")))
    const lookup = deferred<string[]>()
    io.reservedNameHashes.mockReturnValueOnce(lookup.promise)
    flow.rerun()
    await flush()
    flow.cancel()
    navigate.mockClear()
    lookup.resolve(hashes("cris"))
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    expect(flow.state.get().confirming).toBe(false)
  })
})
