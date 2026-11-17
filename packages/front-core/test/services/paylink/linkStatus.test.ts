// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  seededLink,
  watchLink,
  type LinkReads,
} from "../../../src/core/services/paylink/linkStatus"
import { decodeLink, type LinkView } from "../../../src/core/services/paylink/linkView"
import { FACTS, fragmentOf, memoryStash } from "./linkFixtures"

const fragment = fragmentOf()
const unknownTiming = { fragment, status: "unclaimed" as const, flavor: "direct" as const }
const known = { ...unknownTiming, claimableFrom: 1_800_000_100 }

function readsOf(): LinkReads & { stash: ReturnType<typeof memoryStash> } {
  return { decode: (f) => decodeLink(FACTS, f), stash: memoryStash() }
}

describe("watchLink", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("settles on errors but ignores an in-flight read after cancellation", async () => {
    const reads = readsOf()
    const error = new Error("node unavailable")
    const view = vi.fn<(f: string) => Promise<LinkView>>().mockRejectedValueOnce(error)
    const onError = vi.fn()
    const settled = vi.fn()
    watchLink(reads, view, fragment, vi.fn(), onError, settled)
    await vi.advanceTimersByTimeAsync(0)
    expect(onError).toHaveBeenCalledWith(error)
    expect(settled.mock.calls).toEqual([[false]])

    let resolve!: (value: LinkView) => void
    view.mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    const onLink = vi.fn()
    const stop = watchLink(reads, view, fragment, onLink, onError, settled)
    stop()
    resolve(known)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onLink).not.toHaveBeenCalled()
    expect(settled).toHaveBeenCalledTimes(1)
  })
})

describe("this device's read of a link", () => {
  const read: LinkView = {
    fragment,
    status: "unclaimed",
    flavor: "direct",
    amount: "25",
    claimableFrom: 1_800_000_100,
    claimableUntil: 1_800_086_500,
    memo: "Pizza dinner",
    senderTag: "river",
    txHash: "0xfund",
    email: "never@cached.example",
    tokenAddress: "0xtoken",
  }
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("shows a reload what the last read found, and keeps reading past a miss for the rest of the note", async () => {
    const reads = readsOf()
    expect(seededLink(reads, fragment).amount).toBeUndefined()
    const view = vi.fn<(f: string) => Promise<LinkView>>().mockResolvedValueOnce(read)
    watchLink(reads, view, fragment, vi.fn(), vi.fn())
    await vi.advanceTimersByTimeAsync(0)

    // A reload: the link opens with the amount, window, memo, sender and funding tx, and nothing else.
    expect(seededLink(reads, fragment)).toEqual({
      fragment,
      status: "unclaimed",
      flavor: "direct",
      amount: "25",
      claimableFrom: 1_800_000_100,
      claimableUntil: 1_800_086_500,
      memo: read.memo,
      senderTag: "river",
      txHash: "0xfund",
    })
    const stashed = JSON.stringify([...reads.stash.kept])
    expect(stashed).not.toContain(read.email)
    expect(stashed).not.toContain(fragment)

    // Its read misses the note: the window stands, and the link is read again for what was not
    // kept (the token, the email and its commitment).
    view.mockResolvedValueOnce(unknownTiming).mockResolvedValueOnce(read)
    const onLink = vi.fn()
    const settled = vi.fn()
    watchLink(reads, view, fragment, onLink, vi.fn(), settled)
    await vi.advanceTimersByTimeAsync(0)
    expect(onLink).toHaveBeenLastCalledWith(
      expect.objectContaining({ amount: "25", claimableFrom: 1_800_000_100 }),
    )
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onLink).toHaveBeenLastCalledWith(read)
    expect(settled.mock.calls).toEqual([[true]])
    expect(view).toHaveBeenCalledTimes(3)
  })

  it("forgets the read once the link closes", async () => {
    const reads = readsOf()
    const view = vi
      .fn<(f: string) => Promise<LinkView>>()
      .mockResolvedValueOnce(read)
      .mockResolvedValueOnce({ ...unknownTiming, status: "claimed" })
    watchLink(reads, view, fragment, vi.fn(), vi.fn())
    await vi.advanceTimersByTimeAsync(0)
    watchLink(reads, view, fragment, vi.fn(), vi.fn())
    await vi.advanceTimersByTimeAsync(0)
    expect(reads.stash.kept.size).toBe(0)
    expect(seededLink(reads, fragment).amount).toBeUndefined()
  })
})
