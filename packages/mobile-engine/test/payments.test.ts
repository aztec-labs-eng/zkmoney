// Payments over an account and a token that exist only in this file.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import {
  createRequests,
  decodeRequestInline,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import {
  decodeLinkFragment,
  TRANSFER_MEMO_MAX_BYTES,
  type LinkAnnouncer,
  type LinkKey,
} from "@obsidion/sdk"
import { shortLinks } from "@obsidion/wallet-features/flows/requests/shortLinks"
import {
  shortRequestLink,
  type ShortRequestSession,
} from "@obsidion/wallet-features/flows/requests/shortRequestLink"
import { describe, expect, it, vi } from "vitest"
import { openPayments, type PaymentsDeps } from "../src/app/payments"
import type { RequestLinkShare } from "../src/protocol"

const SENDER = AztecAddress.fromStringUnsafe(`0x${"1a".repeat(32)}`)
const BOB = `0x${"2b".repeat(32)}`
const TOKEN = AztecAddress.fromStringUnsafe(`0x${"0c".repeat(32)}`)
const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const ORIGIN = "https://wallet.test"
const NOW = 1_800_000_000_000
const TOKEN_INFO = { address: TOKEN.toString(), name: "Dai", symbol: "DAI", decimals: 6 }
const DAY = 86_400

const resolved = (l2Address: string): RegistryTagResolution => ({
  status: "resolved",
  account: `0x${"5e".repeat(20)}`,
  l2Address,
  rollupId: "7",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: `0x${"6f".repeat(20)}`,
})

/**
 * The Session's short links over a deployment that states a link locator, or none, as the page's
 * Session builds them. Each announce waits until the case lands or fails it.
 */
function announcing({ locator = true } = {}) {
  const announced: LinkKey[] = []
  let land = (): void => undefined
  let fail = (_e: Error): void => undefined
  const contractService = fixed("contractService", {
    getConfiguredClassId: () => (locator ? "0x01" : undefined),
    getKnownClassIds: async () => [],
  } as unknown as LinkAnnouncer)
  const session = {
    wallet: fixed("wallet", {}),
    account: fixed("account", {}),
    contractService,
    network: Network.TESTNET,
    shortLinks: shortLinks(
      queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => NOW }),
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
    ),
    page: { platform: { links: { origin: ORIGIN, linkHost: false, requestOrigin: () => ORIGIN } } },
  } as unknown as ShortRequestSession
  return {
    shortLink: (request: Parameters<PaymentsDeps["shortLink"]>[0]) =>
      shortRequestLink(session, request),
    announced,
    land: () => land(),
    fail: (e: Error) => fail(e),
  }
}

function payments(over: Partial<PaymentsDeps> = {}) {
  const requests = createRequests({
    db: openDatabase(memoryBackend()),
    payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
    milestones: { reached: () => true },
  })
  const deps: PaymentsDeps = {
    account: { getAddress: () => SENDER },
    token: { fetchTokenInformation: () => Promise.resolve(TOKEN_INFO) },
    requests,
    resolveTag: (tag) =>
      Promise.resolve(tag === "bob" ? resolved(BOB) : ({ status: "notFound" } as const)),
    tag: "ada",
    networkId: ROLLUP,
    linkOrigin: ORIGIN,
    askContact: () => Promise.resolve(),
    shortLink: announcing().shortLink,
    now: () => NOW,
    ...over,
  }
  return { made: openPayments(deps), requests, deps }
}

describe("finding a name", () => {
  const stale = () => Promise.resolve({ status: "staleRollup" } as const)

  it.each([
    {
      name: "a registered name, as typed",
      tag: " @Bob ",
      over: {},
      found: { tag: "bob", payable: true, address: BOB },
    },
    {
      name: "a name nobody registered",
      tag: "carol",
      over: {},
      found: { tag: "carol", payable: false },
    },
    {
      name: "a name whose account has not upgraded",
      tag: "bob",
      over: { resolveTag: stale },
      found: { tag: "bob", payable: false, notUpgraded: true },
    },
  ])("says whether $name can be paid, and which account it names", async ({ tag, over, found }) => {
    expect(await payments(over).made.findTag({ tag })).toEqual(found)
  })

  it("refuses text that is no name", async () => {
    await expect(payments().made.findTag({ tag: "  " })).rejects.toMatchObject({
      code: "name.invalid",
    })
  })
})

describe("a request link", () => {
  const packet = (url: string) => decodeRequestInline(url.slice(url.indexOf("#") + 1))

  it("asks for the amount to the account's name, for seven days", async () => {
    const { url } = await payments().made.createRequestLink({ amount: "2.5", note: "rent" })
    expect(url.startsWith(`${ORIGIN}/pay/ada#`)).toBe(true)
    const asked = packet(url)
    expect(asked).toMatchObject({
      requesterTag: "ada",
      amountAtomic: 2_500_000n,
      tokenDecimals: 6,
      note: "rent",
    })
    // A payer checks the name still belongs to the account that asked.
    const pin = asked.requesterAddress ?? asked.requesterPin
    expect(SENDER.toString().startsWith(pin!.toLowerCase())).toBe(true)
    expect(asked.expiresAt).toBeGreaterThan(NOW + 6 * DAY * 1000)
  })

  it("keeps the request before giving out its link, out of Activity until it is handed out", async () => {
    const { made, requests } = payments()
    const { url } = await made.createRequestLink({ amount: "2.5" })
    const [kept] = await requests.all()
    expect(kept).toMatchObject({
      id: packet(url).requestId,
      kind: "link",
      direction: "outgoing",
      status: "pending",
      amountAtomic: "2500000",
      unlisted: true,
    })
  })

  it("cancels the link a newer one replaces as the person types", async () => {
    const { made, requests } = payments()
    const first = packet((await made.createRequestLink({ amount: "2" })).url).requestId
    const second = packet((await made.createRequestLink({ amount: "2.5" })).url).requestId
    await vi.waitFor(async () =>
      expect((await requests.all()).find((r) => r.id === first)?.status).toBe("cancelled"),
    )
    expect((await requests.all()).find((r) => r.id === second)?.status).toBe("pending")
  })

  it("keeps the newest link when an older one finishes after it", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const { made, requests } = payments({
      token: {
        // The first call's token read waits until the second call is done.
        fetchTokenInformation: vi
          .fn()
          .mockImplementationOnce(async () => (await held, TOKEN_INFO))
          .mockResolvedValue(TOKEN_INFO),
      },
    })
    const older = made.createRequestLink({ amount: "2" })
    const newer = packet((await made.createRequestLink({ amount: "2.5" })).url).requestId
    release()
    const replaced = packet((await older).url).requestId
    await vi.waitFor(async () =>
      expect((await requests.all()).find((r) => r.id === replaced)?.status).toBe("cancelled"),
    )
    expect((await requests.all()).find((r) => r.id === newer)?.status).toBe("pending")
  })

  it("asks for any amount when it names none", async () => {
    const { url } = await payments().made.createRequestLink({ amount: "" })
    expect(packet(url).amountAtomic).toBe(0n)
  })
})

describe("handing out a request link", () => {
  /** The seed a short link carries. */
  const seedOf = (url: string) => decodeLinkFragment(url.slice(url.indexOf("#") + 1))?.seed

  /** Payments over `chain`'s short links, with Receive's link made and the app reading it. */
  async function shown(chain = announcing(), amount = "2.5") {
    const { made, requests } = payments({ shortLink: chain.shortLink })
    const seen: (RequestLinkShare | undefined)[] = []
    made.requestLink.subscribe(() => seen.push(made.requestLink.get()))
    const link = await made.createRequestLink({ amount })
    const share = () => made.requestLink.get()!
    return { made, link, share, seen, requests, ...chain }
  }

  it("holds nothing until Receive makes a link", () => {
    const { made } = payments()
    made.requestLink.subscribe(() => undefined)
    expect(made.requestLink.get()).toBeUndefined()
  })

  it("hands out the short link once the page reads that the deployment announces them, and publishes it once", async () => {
    const { made, link, share, announced } = await shown()
    expect(share()).toMatchObject({ id: link.id, url: link.url, qrUrl: link.url, status: "idle" })
    await vi.waitFor(() => expect(share().url).not.toBe(link.url))
    const { url } = made.shareRequestLink(link.id)
    expect(url).toBe(share().url)
    expect(url.startsWith(`${ORIGIN}/request#`)).toBe(true)
    expect(made.shareRequestLink(link.id).url).toBe(url)
    expect(announced.map((key) => key.seed)).toEqual([seedOf(url)])
  })

  it.each(["2.5", ""])(
    "lists the request for %j in Activity once its link is handed out",
    async (amount) => {
      const { made, link, requests } = await shown(announcing(), amount)
      const row = async () => (await requests.all()).find((r) => r.id === link.id)
      expect((await row())?.unlisted).toBe(true)
      made.shareRequestLink(link.id)
      await vi.waitFor(async () => expect((await row())?.unlisted).toBe(false))
    },
  )

  it("keeps the code on the full link while the short one publishes, and moves it once in a block", async () => {
    const { made, link, share, land } = await shown()
    await vi.waitFor(() => expect(share().url).not.toBe(link.url))
    const { url } = made.shareRequestLink(link.id)
    expect(share()).toMatchObject({ url, qrUrl: link.url, status: "publishing" })
    land()
    await vi.waitFor(() => expect(share().status).toBe("ready"))
    expect(share()).toMatchObject({ url, qrUrl: url })
  })

  it("hands out the full link, and publishes nothing, on a deployment that states no link locator", async () => {
    const { made, link, share, announced } = await shown(announcing({ locator: false }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(made.shareRequestLink(link.id)).toEqual({ url: link.url })
    expect(share()).toMatchObject({ url: link.url, qrUrl: link.url, status: "idle" })
    expect(announced).toEqual([])
  })

  it("marks the hand-out that started the publish, which reads true until the publish ends", async () => {
    const { made, link, share, land } = await shown()
    await vi.waitFor(() => expect(share().url).not.toBe(link.url))
    const { publishing } = made.shareRequestLink(link.id)
    expect(publishing?.get()).toBe(true)
    expect(made.shareRequestLink(link.id).publishing).toBeUndefined()
    land()
    await vi.waitFor(() => expect(publishing?.get()).toBe(false))
  })

  it("hands out a fresh short link after a failed publish, which the next hand-out publishes", async () => {
    const { made, link, share, announced, fail, land } = await shown()
    await vi.waitFor(() => expect(share().url).not.toBe(link.url))
    const first = made.shareRequestLink(link.id).url
    fail(new Error("rejected"))
    await vi.waitFor(() => expect(share().status).toBe("failed"))
    expect(share().url).not.toBe(first)
    expect(share().qrUrl).toBe(link.url)
    const fresh = made.shareRequestLink(link.id).url
    expect(fresh).toBe(share().url)
    land()
    await vi.waitFor(() => expect(share().status).toBe("ready"))
    expect(announced.map((key) => key.seed)).toEqual([seedOf(first), seedOf(fresh)])
  })

  it("follows the newest link, and refuses to hand out one a newer link replaced", async () => {
    const { made, link, share, announced } = await shown()
    const newer = await made.createRequestLink({ amount: "3" })
    expect(share().id).toBe(newer.id)
    expect(() => made.shareRequestLink(link.id)).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
    expect(announced).toEqual([])
  })
})

describe("a request to a contact", () => {
  const open = new AbortController().signal

  it("asks the contact by their registered name, from the account's", async () => {
    const askContact = vi.fn(() => Promise.resolve())
    const { made } = payments({ askContact })
    expect(
      await made.requestFromContact({ tag: " @Bob ", amount: "12.5", note: "rent" }, open),
    ).toBe(null)
    expect(askContact).toHaveBeenCalledWith(
      { tag: "bob", requesterTag: "ada", amountDisplay: "12.5", note: "rent" },
      open,
    )
  })

  it("sends no note when the person wrote none", async () => {
    const askContact = vi.fn(() => Promise.resolve())
    await payments({ askContact }).made.requestFromContact({ tag: "bob", amount: "1" }, open)
    expect(askContact).toHaveBeenCalledWith(
      { tag: "bob", requesterTag: "ada", amountDisplay: "1" },
      open,
    )
  })

  it("cuts a note to the memo a send can carry, so the request can still be built", async () => {
    const asked: { note?: string }[] = []
    const askContact = (request: { note?: string }) => Promise.resolve(void asked.push(request))
    const note = "é".repeat(TRANSFER_MEMO_MAX_BYTES)
    await payments({ askContact }).made.requestFromContact({ tag: "bob", amount: "1", note }, open)
    const sent = asked[0]?.note ?? ""
    expect(new TextEncoder().encode(sent).length).toBeLessThanOrEqual(TRANSFER_MEMO_MAX_BYTES)
    expect(note.startsWith(sent) && sent.length > 0).toBe(true)
  })

  it("refuses text that is no name, and asks nobody", async () => {
    const askContact = vi.fn(() => Promise.resolve())
    await expect(
      payments({ askContact }).made.requestFromContact({ tag: "  ", amount: "1" }, open),
    ).rejects.toMatchObject({ code: "name.invalid" })
    expect(askContact).not.toHaveBeenCalled()
  })
})
