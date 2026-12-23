/** What a request's share and QR show, and when its hand-out publishes: the rules Receive's hook calls. */
import { Network } from "@obsidion/core/constants"
import {
  fixed,
  memoryStore,
  NO_SERVICE,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import {
  bytesToBase64Url,
  decodeLinkFragment,
  MAX_LINK_PAYLOAD_BYTES,
  randomLinkKey,
  type LinkKey,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { shortLinks, type LinkKeys } from "../../../src/flows/requests/shortLinks"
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

const LINK_KEYS = [0, 1].map((index) => ({ index, key: randomLinkKey() }))

/** A session whose announces the case lands, recording each announced key. */
function session({ free = LINK_KEYS, unlocked = true } = {}) {
  const announced: LinkKey[] = []
  let land = (): void => undefined
  const part = shortLinks({
    keys: memoryStore<QueryState<LinkKeys>>({
      status: "ready",
      value: { free, taken: new Map() },
      refreshing: false,
    }).readonly,
    take: async () => undefined,
    opens: async () => undefined,
    announce: (_requestId, key) => {
      announced.push(key)
      return new Promise<void>((resolve) => (land = resolve))
    },
    save: async () => undefined,
  })
  const built = {
    wallet: fixed("wallet", {}),
    account: unlocked ? fixed("account", {}) : NO_SERVICE,
    contractService: fixed("contractService", {}),
    network: Network.TESTNET,
    shortLinks: part,
    page: { platform: { links: LINKS } },
  } as unknown as ShortRequestSession
  return { session: built, part, announced, land: () => land() }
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
      const view = shortRequestView(REQUEST, { index: 0, key, status }, LINKS, Network.TESTNET)
      expect(view.url.startsWith(`${ORIGIN}/request#`)).toBe(true)
      expect(seedOf(view.url)).toEqual(key.seed)
      expect(view.qrUrl).toBe(REQUEST.url)
      expect(view.status).toBe(status)
    },
  )

  it("moves the QR to the short link once it is published", () => {
    const view = shortRequestView(
      REQUEST,
      { index: 0, key, status: "ready" },
      LINKS,
      Network.TESTNET,
    )
    expect(view.qrUrl).toBe(view.url)
  })
})

describe("shortRequestLink", () => {
  it("hands out the short link once the session can publish, and publishes it once", async () => {
    const { session: s, part, announced, land } = session()
    const link = shortRequestLink(s, REQUEST)
    const view = watched(link.view)
    await vi.waitFor(() => expect(view.get().url).not.toBe(REQUEST.url))
    const { key } = part.of(REQUEST.requestId).get()!
    expect(seedOf(view.get().url)).toEqual(key.seed)
    expect(view.get().qrUrl).toBe(REQUEST.url)
    link.publish()
    link.publish()
    expect(view.get().status).toBe("publishing")
    await vi.waitFor(() => expect(announced).toEqual([key]))
    land()
    await vi.waitFor(() => expect(view.get().status).toBe("ready"))
    expect(view.get().qrUrl).toBe(view.get().url)
    link.publish()
    expect(announced).toEqual([key])
  })

  const tooBig = bytesToBase64Url(new Uint8Array(MAX_LINK_PAYLOAD_BYTES + 1).fill(7))
  it.each([
    ["the session has no link to give", { free: [] }, REQUEST],
    ["the account is locked", { unlocked: false }, REQUEST],
    ["the request is too big", {}, { ...REQUEST, url: `${ORIGIN}/pay/ada#${tooBig}` }],
  ])("keeps the full link and publishes nothing while %s", (_label, options, request) => {
    const { session: s, announced } = session(options)
    const link = shortRequestLink(s, request)
    const view = watched(link.view)
    link.publish()
    expect(view.get()).toEqual({ url: request.url, qrUrl: request.url, status: "idle" })
    expect(announced).toEqual([])
  })
})
