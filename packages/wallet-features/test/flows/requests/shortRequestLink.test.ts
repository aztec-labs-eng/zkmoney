/** What a request's share and QR show, and when its hand-out publishes: the rules Receive's hook calls. */
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import {
  fixed,
  memoryStore,
  NO_SERVICE,
  queries,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import {
  bytesToBase64Url,
  decodeLinkFragment,
  MAX_LINK_PAYLOAD_BYTES,
  randomLinkKey,
  type LinkAnnouncer,
  type LinkKey,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { shortLinks } from "../../../src/flows/requests/shortLinks"
import {
  shortRequestLink,
  shortRequestView,
  type ShortRequestSession,
} from "../../../src/flows/requests/shortRequestLink"

const ORIGIN = "https://wallet.test"
const LINKS = { origin: ORIGIN, linkHost: false, requestOrigin: () => ORIGIN }
const REQUEST = {
  requestId: "r1",
  url: `${ORIGIN}/pay/ada#AQID`,
  amountAtomic: "2500000000000000000",
  tokenDecimals: 18,
}

/** The seed a short URL carries. */
const seedOf = (url: string) => decodeLinkFragment(url.slice(url.indexOf("#") + 1))?.seed

/** A deployment whose contracts state a link locator, or none. */
const contracts = (locator: boolean) =>
  fixed("contractService", {
    getConfiguredClassId: () => (locator ? "0x01" : undefined),
    getKnownClassIds: async () => [],
  } as unknown as LinkAnnouncer)

/** A session whose announces the case lands or fails, recording each announced key. */
function session({ locator = true, unlocked = true } = {}) {
  const announced: LinkKey[] = []
  let land = (): void => undefined
  let fail = (_e: Error): void => undefined
  const contractService = contracts(locator)
  const part = shortLinks(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    {
      contractService,
      announce: (_requestId, key) => {
        announced.push(key)
        return new Promise<void>((resolve, reject) => {
          land = resolve
          fail = reject
        })
      },
      save: async () => undefined,
    },
  )
  const built = {
    wallet: fixed("wallet", {}),
    account: unlocked ? fixed("account", {}) : NO_SERVICE,
    contractService,
    network: Network.TESTNET,
    shortLinks: part,
    page: { platform: { links: LINKS } },
  } as unknown as ShortRequestSession
  return { session: built, part, announced, land: () => land(), fail: (e: Error) => fail(e) }
}

/** Follows a store as a view would, so its sources load. */
function watched<T>(store: ReadonlyStore<T>) {
  store.subscribe(() => undefined)
  return store
}

describe("shortRequestView", () => {
  const key = randomLinkKey()

  it("hands out and shows the request's own link while it has no short one", () => {
    expect(shortRequestView(REQUEST, undefined, LINKS, Network.TESTNET)).toEqual({
      url: REQUEST.url,
      qrUrl: REQUEST.url,
      status: "idle",
    })
  })

  it.each(["idle", "publishing", "failed"] as const)(
    "hands out the short link and keeps the QR on the full one while it is %s",
    (status) => {
      const view = shortRequestView(REQUEST, { key, status }, LINKS, Network.TESTNET)
      expect(view.url.startsWith(`${ORIGIN}/request#`)).toBe(true)
      expect(seedOf(view.url)).toEqual(key.seed)
      expect(view.qrUrl).toBe(REQUEST.url)
      expect(view.status).toBe(status)
    },
  )

  it("moves the QR to the short link once it is published", () => {
    const view = shortRequestView(REQUEST, { key, status: "ready" }, LINKS, Network.TESTNET)
    expect(view.qrUrl).toBe(view.url)
  })
})

describe("shortRequestLink", () => {
  it("hands out the short link once the session can publish, and publishes it once", async () => {
    const { session: s, part, announced, land } = session()
    const link = shortRequestLink(s, REQUEST)
    const view = watched(link.view)
    await vi.waitFor(() => expect(view.get().url).not.toBe(REQUEST.url))
    const { key } = part.of(REQUEST.requestId).get()
    expect(seedOf(view.get().url)).toEqual(key.seed)
    expect(view.get().qrUrl).toBe(REQUEST.url)
    link.publish()
    link.publish()
    expect(view.get().status).toBe("publishing")
    land()
    await vi.waitFor(() => expect(view.get().status).toBe("ready"))
    expect(view.get().qrUrl).toBe(view.get().url)
    link.publish()
    expect(announced).toEqual([key])
  })

  it("keeps the full link and publishes nothing on a deployment with no link locator", async () => {
    const { session: s, part, announced } = session({ locator: false })
    const link = shortRequestLink(s, REQUEST)
    const view = watched(link.view)
    await vi.waitFor(() => expect(part.enabled.get()).toBe(false))
    link.publish()
    expect(view.get()).toEqual({ url: REQUEST.url, qrUrl: REQUEST.url, status: "idle" })
    expect(announced).toEqual([])
  })

  it("keeps the full link and publishes nothing until the account is unlocked", async () => {
    const { session: s, part, announced } = session({ unlocked: false })
    const link = shortRequestLink(s, REQUEST)
    const view = watched(link.view)
    watched(part.enabled)
    await vi.waitFor(() => expect(part.enabled.get()).toBe(true))
    link.publish()
    expect(view.get().url).toBe(REQUEST.url)
    expect(announced).toEqual([])
  })

  it("keeps the full link of a request too big to announce", async () => {
    const { session: s, part, announced } = session()
    const fragment = bytesToBase64Url(new Uint8Array(MAX_LINK_PAYLOAD_BYTES + 1).fill(7))
    const big = { ...REQUEST, url: `${ORIGIN}/pay/ada#${fragment}` }
    const link = shortRequestLink(s, big)
    const view = watched(link.view)
    watched(part.enabled)
    await vi.waitFor(() => expect(part.enabled.get()).toBe(true))
    link.publish()
    expect(view.get().url).toBe(big.url)
    expect(announced).toEqual([])
  })

  it("hands out a fresh key's link after a failed publish, and the next hand-out publishes it", async () => {
    const { session: s, announced, fail, land } = session()
    const link = shortRequestLink(s, REQUEST)
    const view = watched(link.view)
    await vi.waitFor(() => expect(view.get().url).not.toBe(REQUEST.url))
    const first = view.get().url
    link.publish()
    fail(new Error("rejected"))
    await vi.waitFor(() => expect(view.get().status).toBe("failed"))
    expect(view.get().url).not.toBe(first)
    expect(view.get().qrUrl).toBe(REQUEST.url)
    link.publish()
    land()
    await vi.waitFor(() => expect(view.get().status).toBe("ready"))
    expect(announced.map((key) => key.seed)).toEqual([seedOf(first), seedOf(view.get().url)])
  })
})
