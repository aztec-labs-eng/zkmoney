// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import { fixed, linkStatuses, memoryStore, queries, service } from "@obsidion/front-core/headless"
import {
  readLinkStatus,
  seededLink,
  watchLink,
  type LinkStatus,
} from "../../../src/flows/paylink/linkStatus"
import { decodeLink, type ViewLinkDeps } from "../../../src/flows/paylink/sponsoredPaylink"
import type { PaymentLink } from "../../../src/paylink/types"
import { PAYLINK_FRAGMENT } from "../../fixtures/scanPayloads"

const tab = new Map<string, string>()
const tabStash = {
  get: (key: string) => tab.get(key) ?? null,
  set: (key: string, value: string) => void tab.set(key, value),
  remove: (key: string) => void tab.delete(key),
}

const links = {
  origin: "https://wallet.test",
  linkHost: false,
  requestOrigin: () => "https://request.test",
}
const page = {
  config: {
    network: Network.SANDBOX,
    holdings: undefined,
    l1ChainId: 31337,
    profileRollupVersion: "1",
  },
  platform: { storage: { tabStash }, links },
  chain: { resolveTag: vi.fn() },
} as never
/** The link's escrow read, answered by each test. */
const viewLink = vi.fn<(deps: ViewLinkDeps, fragment: string) => Promise<PaymentLink>>()
const unknownTiming = { status: "unclaimed" as const } as PaymentLink
const known = { status: "unclaimed" as const, claimableFrom: 1_800_000_100 } as PaymentLink

/** A session whose `linkStatus` reads through `viewLink`, over the given contracts. */
function session(contractService = fixed("contractService", {})) {
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  const services = { wallet: fixed("wallet", {}), contractService }
  const s = {
    page,
    ...services,
    linkStatus: linkStatuses(
      query,
      services,
      (fragment, held: LinkStatus | undefined, signal, chain): Promise<LinkStatus> =>
        readLinkStatus(s as never, chain as never, fragment, held, signal, viewLink),
    ),
  }
  return s as unknown as Parameters<typeof watchLink>[0]
}

const watch = (
  s = session(),
  onLink = vi.fn(),
  onError = vi.fn(),
  settled = vi.fn<(noteRead: boolean) => void>(),
) => ({ stop: watchLink(s, PAYLINK_FRAGMENT, onLink, onError, settled), onLink, onError, settled })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  tab.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.mocked(console.warn).mockRestore()
})

describe("watchLink", () => {
  it("stops at a failure, and lets go of a read in flight when stopped", async () => {
    const error = new Error("node unavailable")
    viewLink.mockRejectedValueOnce(error)
    const failed = watch()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(failed.onError).toHaveBeenCalledWith(error)
    expect(failed.settled.mock.calls).toEqual([[false]])
    expect(viewLink).toHaveBeenCalledTimes(1)

    let resolve!: (value: PaymentLink) => void
    viewLink.mockReturnValue(new Promise((r) => (resolve = r)))
    const stopped = watch()
    stopped.stop()
    resolve(known)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(stopped.onLink).not.toHaveBeenCalled()
    expect(stopped.settled).not.toHaveBeenCalled()
  })

  it("reads a missed note again every 5 s, and stops with it missed after 12 more reads", async () => {
    viewLink.mockResolvedValue(unknownTiming)
    const w = watch()
    await vi.advanceTimersByTimeAsync(11 * 5_000)
    expect(w.settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.settled.mock.calls).toEqual([[false]])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(viewLink).toHaveBeenCalledTimes(13)
  })

  it("reads through the contracts as they are at each read", async () => {
    const first = {}
    let built = first
    const contracts = service("contractService", { from: [], retry: "manual" }, async () => built)
    viewLink.mockResolvedValue(unknownTiming)
    watch(session(contracts))
    await vi.advanceTimersByTimeAsync(0)
    const rebuilt = (built = {})
    contracts.retry()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(viewLink.mock.calls.map(([deps]) => deps.contractService)).toEqual([first, rebuilt])
    expect(viewLink.mock.calls[1][0].contractService).toBe(rebuilt)
  })
})

describe("the tab's read of a link", () => {
  const read = {
    status: "unclaimed" as const,
    amount: "25",
    claimableFrom: 1_800_000_100,
    claimableUntil: 1_800_086_500,
    memo: "Pizza dinner",
    senderTag: "river",
    txHash: "0xfund",
    tokenAddress: "0xtoken",
  } as PaymentLink

  it("shows a reload what the last read found, and keeps reading past a miss for the rest of the note", async () => {
    expect(seededLink(page, PAYLINK_FRAGMENT).amount).toBeUndefined()
    viewLink.mockResolvedValueOnce(read)
    watch()
    await vi.advanceTimersByTimeAsync(0)

    // A reload: the link opens with the amount, window, memo, sender and funding tx, and nothing else.
    const { amount, claimableFrom, claimableUntil, memo, senderTag, txHash } = read
    expect(seededLink(page, PAYLINK_FRAGMENT)).toEqual({
      ...decodeLink(page, PAYLINK_FRAGMENT),
      amount,
      claimableFrom,
      claimableUntil,
      memo,
      senderTag,
      txHash,
    })

    // Its read misses the note: the window stands, and the link is read again for what was not
    // kept (the token).
    viewLink.mockResolvedValueOnce(unknownTiming).mockResolvedValueOnce(read)
    const w = watch()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.onLink).toHaveBeenLastCalledWith(
      expect.objectContaining({ amount: "25", claimableFrom: 1_800_000_100 }),
    )
    expect(w.settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.onLink).toHaveBeenLastCalledWith(read)
    expect(w.settled.mock.calls).toEqual([[true]])
    expect(viewLink).toHaveBeenCalledTimes(3)
  })

  it("keeps what an earlier read found in a tab that can't store it", async () => {
    const set = vi.spyOn(tabStash, "set").mockImplementation(() => {
      throw new Error("quota")
    })
    viewLink.mockResolvedValueOnce(read).mockResolvedValueOnce(unknownTiming)
    const s = session()
    watch(s)
    await vi.advanceTimersByTimeAsync(0)
    const w = watch(s)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.onLink).toHaveBeenLastCalledWith(expect.objectContaining({ amount: "25" }))
    set.mockRestore()
  })

  it("forgets the link's read once a read finds it claimed", async () => {
    viewLink.mockResolvedValueOnce(read).mockResolvedValueOnce({ ...read, status: "claimed" })
    watch()
    await vi.advanceTimersByTimeAsync(0)
    const w = watch()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.settled.mock.calls).toEqual([[true]])
    expect(seededLink(page, PAYLINK_FRAGMENT).amount).toBeUndefined()
  })
})
