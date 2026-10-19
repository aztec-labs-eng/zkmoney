import { beforeEach, describe, expect, it } from "vitest"
import {
  beginTicketSignupAccount,
  boundToTicketSignup,
  completeTicketSignupAccount,
  loadTicketSignupAccount,
  loadTicketSignupAttempt,
  restartTicketSignupAccount,
  saveTicketSignupAccount,
  takeTicketSignupAccount,
} from "../src/features/paylink/ticketSignupAccount"

const account = { credentialId: "created-passkey", l2Address: `0x${"ab".repeat(32)}` }

describe("ticket signup creation checkpoints", () => {
  beforeEach(() => localStorage.clear())

  it("an interrupted attempt cannot be mistaken for an account or a new signup", async () => {
    const attempt = await beginTicketSignupAccount("rp", "link", "alice")
    expect(loadTicketSignupAttempt("rp", "link")).toEqual(attempt)
    expect(() => loadTicketSignupAccount("rp", "link")).toThrow("previous passkey attempt")
    await expect(beginTicketSignupAccount("rp", "link", "bob")).rejects.toThrow(
      "already has a signup",
    )
  })

  it("completes the same attempt with its original tag and survives reopening", async () => {
    const attempt = await beginTicketSignupAccount("rp", "link", "alice")
    await completeTicketSignupAccount("rp", "link", attempt.attemptId, account)
    expect(loadTicketSignupAccount("rp", "link")).toEqual({ ...account, tag: "alice" })
    expect(() => restartTicketSignupAccount("rp", "link", attempt.attemptId)).toThrow(
      "already has an account",
    )
  })

  it("a refused attempt restarts by the id its refusal carried, so another passkey can begin", async () => {
    const attempt = await beginTicketSignupAccount("rp", "link", "alice")
    restartTicketSignupAccount("rp", "link", attempt.attemptId)
    expect(loadTicketSignupAttempt("rp", "link")).toBeNull()
    expect(loadTicketSignupAccount("rp", "link")).toBeNull()
    await expect(beginTicketSignupAccount("rp", "link", "alice")).resolves.toMatchObject({
      phase: "creating",
      tag: "alice",
    })
    expect(() => restartTicketSignupAccount("rp", "link", "stale")).toThrow(
      "restarted in another tab",
    )
  })

  it("a late completion cannot overwrite an explicitly restarted attempt", async () => {
    const first = await beginTicketSignupAccount("rp", "link", "alice")
    restartTicketSignupAccount("rp", "link", first.attemptId)
    const second = await beginTicketSignupAccount("rp", "link", "bob")
    await expect(
      completeTicketSignupAccount("rp", "link", first.attemptId, account),
    ).rejects.toThrow("no longer active")
    expect(loadTicketSignupAttempt("rp", "link")).toEqual(second)
  })

  it("a tab that saw an older attempt cannot restart the one another tab began since", async () => {
    const first = await beginTicketSignupAccount("rp", "link", "alice")
    // Tab A restarts and opens its ceremony while tab B still shows the first attempt.
    restartTicketSignupAccount("rp", "link", first.attemptId)
    const second = await beginTicketSignupAccount("rp", "link", "alice")
    expect(() => restartTicketSignupAccount("rp", "link", first.attemptId)).toThrow(
      "restarted in another tab",
    )
    expect(loadTicketSignupAttempt("rp", "link")).toEqual(second)
    await completeTicketSignupAccount("rp", "link", second.attemptId, account)
    expect(loadTicketSignupAccount("rp", "link")).toEqual({ ...account, tag: "alice" })
  })

  it("an attempt restarted elsewhere cannot be restarted again before its successor is written", async () => {
    const first = await beginTicketSignupAccount("rp", "link", "alice")
    restartTicketSignupAccount("rp", "link", first.attemptId)
    expect(() => restartTicketSignupAccount("rp", "link", first.attemptId)).toThrow(
      "restarted in another tab",
    )
    expect(loadTicketSignupAttempt("rp", "link")).toBeNull()
  })

  it("continues to read bindings written before creation checkpoints existed", () => {
    saveTicketSignupAccount("rp", "link", account)
    expect(loadTicketSignupAccount("rp", "link")).toEqual(account)
    expect(loadTicketSignupAccount("other-rp", "link")).toBeNull()
    expect(loadTicketSignupAccount("rp", "other-link")).toBeNull()
  })
})

describe("boundToTicketSignup", () => {
  beforeEach(() => localStorage.clear())

  it("names only a completed binding's passkey on its own rpId", async () => {
    const attempt = await beginTicketSignupAccount("rp", "link", "alice")
    expect(boundToTicketSignup("rp", account.credentialId)).toBe(false)
    await completeTicketSignupAccount("rp", "link", attempt.attemptId, account)
    expect(boundToTicketSignup("rp", account.credentialId)).toBe(true)
    expect(boundToTicketSignup("rp", "another-passkey")).toBe(false)
    expect(boundToTicketSignup("other-rp", account.credentialId)).toBe(false)
  })
})

describe("takeTicketSignupAccount", () => {
  beforeEach(() => localStorage.clear())
  const taker = { credentialId: "new-passkey", l2Address: `0x${"cd".repeat(32)}`, tag: "bob" }

  it("replaces another passkey's binding, so the link resumes the new account", async () => {
    saveTicketSignupAccount("rp", "link", { ...account, tag: "alice" })
    await takeTicketSignupAccount("rp", "link", taker)
    expect(loadTicketSignupAccount("rp", "link")).toEqual(taker)
    expect(boundToTicketSignup("rp", account.credentialId)).toBe(false)
  })

  it("replaces an unfinished attempt, whose late completion then cannot overwrite it", async () => {
    const attempt = await beginTicketSignupAccount("rp", "link", "alice")
    await takeTicketSignupAccount("rp", "link", taker)
    await expect(
      completeTicketSignupAccount("rp", "link", attempt.attemptId, account),
    ).rejects.toThrow("no longer active")
    expect(loadTicketSignupAccount("rp", "link")).toEqual(taker)
  })

  it("restore puts the earlier record back, or none, while the taken binding stands", async () => {
    saveTicketSignupAccount("rp", "link", { ...account, tag: "alice" })
    ;(await takeTicketSignupAccount("rp", "link", taker)).restore()
    expect(loadTicketSignupAccount("rp", "link")).toEqual({ ...account, tag: "alice" })
    ;(await takeTicketSignupAccount("rp", "fresh-link", taker)).restore()
    expect(loadTicketSignupAttempt("rp", "fresh-link")).toBeNull()

    const late = await takeTicketSignupAccount("rp", "late-link", taker)
    saveTicketSignupAccount("rp", "late-link", { ...account, tag: "carol" })
    late.restore()
    expect(loadTicketSignupAccount("rp", "late-link")).toEqual({ ...account, tag: "carol" })
  })

  it("a retry after an unknown outcome still restores the record the first take replaced", async () => {
    saveTicketSignupAccount("rp", "link", { ...account, tag: "alice" })
    await takeTicketSignupAccount("rp", "link", taker)
    // The redeem's answer was lost: nothing settled, and the retry takes again.
    ;(await takeTicketSignupAccount("rp", "link", taker)).restore()
    expect(loadTicketSignupAccount("rp", "link")).toEqual({ ...account, tag: "alice" })
  })

  it("settle keeps the new binding for good: a later take replaces it, not the old one", async () => {
    saveTicketSignupAccount("rp", "link", { ...account, tag: "alice" })
    ;(await takeTicketSignupAccount("rp", "link", taker)).settle()
    expect(loadTicketSignupAccount("rp", "link")).toEqual(taker)
    ;(await takeTicketSignupAccount("rp", "link", taker)).restore()
    expect(loadTicketSignupAccount("rp", "link")).toEqual(taker)
  })
})
