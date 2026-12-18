import { createPace } from "@obsidion/core/cadence"
import {
  createPaidClaims,
  encodeRequestInline,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  requestAmountBucket,
} from "@obsidion/front-core/headless"
import { encodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  linkRequestView,
  openLinkRequests,
  SHORT_LINK_MS,
  type HeldRequest,
  type RequestPage,
  type RequestRead,
} from "../src/app/linkRequest"

const ROLLUP = "0xrollup"
const TOKEN = `0x${"1b".repeat(32)}`
const ALICE = `0x${"0a".repeat(32)}`
const REQUEST_ID = `0x${"01".repeat(32)}`
const NOW = 1_000_000
const DECIMALS = 18
const WALLET = "https://wallet.test"

const fragmentOf = (over: { expiresAt?: number; networkId?: string; amount?: bigint } = {}) =>
  encodeRequestInline({
    requestId: REQUEST_ID,
    requesterTag: "alice",
    requesterAddress: ALICE,
    amountAtomic: over.amount ?? 25n * 10n ** BigInt(DECIMALS),
    tokenDecimals: DECIMALS,
    note: "Lunch",
    networkId: over.networkId ?? ROLLUP,
    tokenAddress: TOKEN,
    ...(over.expiresAt !== undefined && { expiresAt: over.expiresAt }),
  })

/**
 * A booted page whose L1 read of the rollup's token fails while `down` says so. Its usage events
 * land in `events`.
 */
function booted(network = { down: false }, events: [string, object?][] = []): RequestPage {
  const counted = new Set<string>()
  const page = {
    now: () => NOW,
    config: { network: "sandbox" },
    chain: {
      oxideTuple: {
        read: async () => {
          if (network.down) throw new Error("L1 unreachable")
          return { l2Token: TOKEN }
        },
      },
      resolveTag: async () => ({ status: "resolved", l2Address: ALICE }),
    },
    platform: {
      errors: { report: () => {} },
      telemetry: {
        event: (name: string, props?: object) => events.push([name, props]),
        firstInPage: (key: string) => !counted.has(key) && !!counted.add(key),
      },
      links: { requestOrigin: () => WALLET },
    },
    query: queries({
      pace: createPace({ signalled: true }),
      visible: memoryStore(true).readonly,
      now: () => NOW,
    }),
    wallet: fixed("wallet", { node: {} }),
    paidClaims: createPaidClaims({ db: openDatabase(memoryBackend()) }),
    // The classes a short link's lookup reads: unreadable here, so the lookup never ends.
    contractService: fixed("contractService", {
      getKnownClassIds: async () => {
        throw new Error("node unreachable")
      },
    }),
  }
  return { page: page as never, rollupAddress: ROLLUP }
}

const held = (fragment: string, tag?: string): HeldRequest => ({
  kind: "request",
  id: "request-1",
  fragment,
  ...(tag && { tag }),
})

function open(link: HeldRequest, account?: { tag?: string }, page = booted()) {
  const shown = memoryStore<HeldRequest | undefined>(link)
  const signedIn = memoryStore<{ tag?: string } | undefined>(account)
  const requests = openLinkRequests({
    shown: shown.readonly,
    booted: memoryStore<RequestPage | undefined>(page).readonly,
    account: signedIn.readonly,
  })
  return { requests, shown, signedIn }
}

describe("linkRequestView", () => {
  const packet = {
    requestId: REQUEST_ID,
    requesterTag: "alice",
    amountAtomic: 0n,
    networkId: ROLLUP,
  }
  it.each<[string, Partial<RequestRead>, { tag?: string } | undefined, object]>([
    ["a link still read", {}, undefined, { reading: true, signedIn: false }],
    ["a link that doesn't decode", { refused: "unreadable" }, undefined, { reading: false }],
    [
      "a request for any amount while its checks run",
      { packet, landing: { kind: "checking" } },
      { tag: "bob" },
      { reading: true, tag: "alice", signedIn: true },
    ],
    [
      "a request the checks refused",
      { packet, landing: { kind: "problem", problem: "wrongNetwork" } },
      undefined,
      { reading: false, problem: "wrongNetwork" },
    ],
    [
      "checks that failed",
      { packet, landing: { kind: "failed" } },
      undefined,
      { reading: false, failed: true },
    ],
    [
      "the account's own request",
      { packet, link: `${WALLET}/request#f`, pay: { requestId: REQUEST_ID } },
      { tag: "Alice" },
      { reading: false, own: { link: `${WALLET}/request#f` }, pay: { requestId: REQUEST_ID } },
    ],
  ])("shows %s", (_, read, account, view) => {
    const shown = linkRequestView({ held: held("f"), ...read }, account)
    expect(shown).toMatchObject({ id: "request-1", ...view })
    expect(shown).not.toHaveProperty("amount")
  })
})

describe("openLinkRequests", () => {
  it("hands an any-amount link's send the request and its requester's pin", async () => {
    const { requests } = open(held(fragmentOf({ amount: 0n }), "alice"))
    await expect.poll(() => requests.view.get()?.pay).toBeDefined()
    expect(requests.view.get()?.pay).toEqual({ requestId: REQUEST_ID, requesterPin: ALICE })
    requests.close()
  })

  it("checks a request link before any sign-in, and hands the send what pays it", async () => {
    const { requests, signedIn } = open(held(fragmentOf(), "alice"))
    await expect.poll(() => requests.view.get()?.pay).toBeDefined()
    expect(requests.view.get()).toEqual({
      id: "request-1",
      reading: false,
      tag: "alice",
      amount: "25",
      note: "Lunch",
      pay: { requestId: REQUEST_ID, requesterPin: ALICE },
      signedIn: false,
    })
    signedIn.set({ tag: "bob" })
    await expect.poll(() => requests.view.get()?.pay).toBeDefined()
    expect(requests.view.get()).toMatchObject({ signedIn: true, pay: { requestId: REQUEST_ID } })
    expect(requests.view.get()).not.toHaveProperty("own")
    requests.close()
  })

  it("checks the request again once an account signs in, as the web's pay page does after Log in", async () => {
    const network = { down: true }
    const { requests, signedIn } = open(held(fragmentOf()), undefined, booted(network))
    await expect.poll(() => requests.view.get()?.failed).toBe(true)
    network.down = false
    signedIn.set({ tag: "bob" })
    expect(requests.view.get()).toEqual({
      id: "request-1",
      reading: true,
      tag: "alice",
      amount: "25",
      note: "Lunch",
      signedIn: true,
    })
    await expect.poll(() => requests.view.get()?.pay).toBeDefined()
    expect(requests.view.get()).not.toHaveProperty("failed")
    requests.close()
  })

  it.each([
    ["an expired request", fragmentOf({ expiresAt: NOW - 1 }), "expired"],
    ["another network's request", fragmentOf({ networkId: "0xother" }), "wrongNetwork"],
  ])("refuses %s as the web's pay page does", async (_, fragment, problem) => {
    const { requests } = open(held(fragment))
    await expect.poll(() => requests.view.get()?.problem).toBe(problem)
    expect(requests.view.get()).toMatchObject({ reading: false, tag: "alice" })
    expect(requests.view.get()).not.toHaveProperty("pay")
    requests.close()
  })

  it.each([
    ["a fragment that is no request", held("garbage")],
    ["another payee's request on a pay link", held(fragmentOf(), "bob")],
    [
      "a short paylink on a request link",
      held(encodeLinkFragment(LinkKind.Paylink, new Uint8Array(16))),
    ],
    [
      "a request for a fraction of a cent, which the sheet would show as $0.00",
      held(fragmentOf({ amount: 1_234_567n * 10n ** BigInt(DECIMALS - 6) })),
    ],
  ])("refuses %s as unreadable", async (_, link) => {
    const { requests } = open(link)
    await expect.poll(() => requests.view.get()?.refused).toBe("unreadable")
    expect(requests.view.get()).toMatchObject({ reading: false })
    requests.close()
  })

  it("stops looking a short request link up after a while, and Try again looks again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const { requests } = open(held(encodeLinkFragment(LinkKind.Request, new Uint8Array(16))))
      await vi.advanceTimersByTimeAsync(SHORT_LINK_MS - 1)
      expect(requests.view.get()).toEqual({ id: "request-1", reading: true, signedIn: false })
      await vi.advanceTimersByTimeAsync(1)
      expect(requests.view.get()).toEqual({
        id: "request-1",
        reading: false,
        failed: true,
        signedIn: false,
      })
      requests.readAgain("request-1")
      expect(requests.view.get()).toMatchObject({ reading: true })
      requests.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it("checks again once the checks failed for want of the network", async () => {
    const network = { down: true }
    const { requests } = open(held(fragmentOf()), undefined, booted(network))
    await expect.poll(() => requests.view.get()?.failed).toBe(true)
    network.down = false
    requests.readAgain("request-1")
    await expect.poll(() => requests.view.get()?.pay).toBeDefined()
    expect(requests.view.get()).not.toHaveProperty("failed")
    expect(() => requests.readAgain("another")).toThrow()
    requests.close()
  })

  it("counts an open as the web does: a visitor's once read, an account's once the checks pass, never its own", async () => {
    const OPENED = [
      "request_opened",
      {
        source: "link",
        amount_bucket: requestAmountBucket(25n * 10n ** BigInt(DECIMALS), DECIMALS),
      },
    ]
    const events: [string, object?][] = []
    const { requests } = open(held(fragmentOf()), undefined, booted({ down: true }, events))
    await expect.poll(() => requests.view.get()?.failed).toBe(true)
    expect(events).toEqual([OPENED])
    requests.readAgain("request-1")
    await expect.poll(() => requests.view.get()?.failed).toBe(true)
    expect(events).toEqual([OPENED])
    requests.close()

    const theirs: [string, object?][] = []
    const network = { down: true }
    const signedIn = open(held(fragmentOf()), { tag: "bob" }, booted(network, theirs))
    await expect.poll(() => signedIn.requests.view.get()?.failed).toBe(true)
    expect(theirs).toEqual([])
    network.down = false
    signedIn.requests.readAgain("request-1")
    await expect.poll(() => signedIn.requests.view.get()?.pay).toBeDefined()
    expect(theirs).toEqual([OPENED])
    signedIn.requests.close()

    const mine: [string, object?][] = []
    const own = open(held(fragmentOf()), { tag: "Alice" }, booted(undefined, mine))
    await expect
      .poll(() => own.requests.view.get()?.own)
      .toEqual({
        link: `${WALLET}/request#${fragmentOf()}`,
      })
    expect(mine).toEqual([])
    own.requests.close()
  })

  it("forgets the request once the app closes its link", async () => {
    const { requests, shown } = open(held(fragmentOf()))
    await expect.poll(() => requests.view.get()?.pay).toBeDefined()
    shown.set(undefined)
    expect(requests.view.get()).toBeUndefined()
    requests.close()
  })
})
