// Payments over an account and a token that exist only in this file.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  createRequests,
  decodeRequestInline,
  memoryBackend,
  memoryStore,
  openDatabase,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import { TRANSFER_MEMO_MAX_BYTES } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { openPayments, type PaymentsDeps } from "../src/app/payments"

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

function payments(over: Partial<PaymentsDeps> = {}) {
  const requests = createRequests({
    db: openDatabase(memoryBackend()),
    payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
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

  it("keeps the request before giving out its link, so Activity lists it", async () => {
    const { made, requests } = payments()
    const { url } = await made.createRequestLink({ amount: "2.5" })
    const [kept] = await requests.all()
    expect(kept).toMatchObject({
      id: packet(url).requestId,
      kind: "link",
      direction: "outgoing",
      status: "pending",
      amountAtomic: "2500000",
    })
  })

  it("drops from Activity the link a newer one replaces as the person types", async () => {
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
