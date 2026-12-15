import { beforeEach, describe, expect, it } from "vitest"
import { memoryBackend, openDatabase } from "@obsidion/front-core"
import {
  bridgePays,
  clearPayment,
  holdPayment,
  PAY_PAGE_HOLD_MS,
  paymentHeld,
  paymentOf,
} from "@obsidion/wallet-features/flows/requests/unresolvedPayment"
import type { Address } from "viem"
import { DEVICE_KEYS, deviceState } from "../../../src/platform/storage/deviceKeys"

const A = "0x00000000000000000000000000000000000000aA"
const B = "0x00000000000000000000000000000000000000bB"
const NOW = 1_700_000_000_000
/** A request link's payment. */
const LINK = paymentOf({ requestId: `0x${"0a".repeat(32)}`, requesterTag: "alice" }, false)
/** A bare `/pay/alice` page: each load builds another request id. */
const PAGE = (id: string) => paymentOf({ requestId: id, requesterTag: "alice" }, true)

/** A page over `entries`; `durable` says whether its database outlives the page. */
async function page(entries = new Map<string, string>(), durable = true) {
  const db = openDatabase({ ...memoryBackend(entries), durable: () => durable })
  const device = deviceState(db, () => durable)
  await device.load()
  return { db, device, entries }
}

const held = (
  device: Awaited<ReturnType<typeof page>>["device"],
  payment: string,
  payee: Address = A,
  now = NOW,
) => paymentHeld(device.get(), "mainnet", payment, [payee], now) !== undefined

describe("unresolved request payments", () => {
  beforeEach(() => localStorage.clear())

  it("holds a request in the page's device state until the payer clears it", async () => {
    const { db, device } = await page()
    await holdPayment(db, "mainnet", LINK, { submission: "s1", sent: "100250000" }, NOW)
    expect(paymentHeld(device.get(), "mainnet", LINK, [A], NOW)).toEqual({
      at: NOW,
      submission: "s1",
      sent: "100250000",
    })
    expect(held(device, paymentOf({ requestId: "0x0b", requesterTag: "alice" }, false))).toBe(false)
    expect(paymentHeld(device.get(), "testnet", LINK, [A], NOW)).toBeUndefined()
    await clearPayment(db, "mainnet", [LINK])
    expect(held(device, LINK)).toBe(false)
  })

  it("holds a request after a reload, whatever address the reload resolves", async () => {
    const { db, entries } = await page()
    await holdPayment(db, "mainnet", LINK, { submission: "s1" }, NOW)
    const { device } = await page(entries)
    expect(held(device, LINK, B)).toBe(true)
  })

  it("holds a request under its canonical id, whatever spelling the link carries", async () => {
    const short = paymentOf({ requestId: "0xa", requesterTag: "alice" }, false)
    const long = paymentOf({ requestId: `0x${"0".repeat(63)}A`, requesterTag: "alice" }, false)
    expect(short).toBe(long)
  })

  it("holds a bare /pay/<tag> page by its tag for a day from the approval", async () => {
    const { db, device } = await page()
    await holdPayment(db, "mainnet", PAGE("0x01"), { submission: "s1" }, NOW)
    expect(PAGE("0x02")).toBe(PAGE("0x01"))
    expect(held(device, PAGE("0x02"), B, NOW + PAY_PAGE_HOLD_MS - 1)).toBe(true)
    expect(held(device, PAGE("0x02"), B, NOW + PAY_PAGE_HOLD_MS)).toBe(false)
    expect(held(device, paymentOf({ requestId: "0x02", requesterTag: "bob" }, true))).toBe(false)
    // A lapsed hold refuses nothing, and the next save drops it.
    const later = NOW + PAY_PAGE_HOLD_MS
    await holdPayment(db, "mainnet", PAGE("0x03"), { submission: "s2" }, later)
    expect(paymentHeld(device.get(), "mainnet", PAGE("0x03"), [B], later)?.submission).toBe("s2")
  })

  it("keeps a request link's hold past a day", async () => {
    const { db, device } = await page()
    await holdPayment(db, "mainnet", LINK, { submission: "s1" }, NOW)
    expect(held(device, LINK, A, NOW + 30 * PAY_PAGE_HOLD_MS)).toBe(true)
  })

  it("still holds a payee address an older build held, until the payer pays again", async () => {
    const saved = JSON.stringify({ [`mainnet:${A.toLowerCase()}`]: { at: 1, submission: "s1" } })
    const { db, device } = await page(new Map([[DEVICE_KEYS.unresolvedPayments, saved]]))
    expect(held(device, LINK, A)).toBe(true)
    expect(held(device, LINK, B)).toBe(false)
    // The reload resolved B, but the link still carries the address A that was paid.
    expect(paymentHeld(device.get(), "mainnet", LINK, [B, A], NOW)).toBeDefined()
    await clearPayment(db, "mainnet", [LINK, B, A])
    expect(held(device, LINK, A)).toBe(false)
  })

  it.each([
    ["the same request", LINK, { payee: "alice", requestId: `0x${"0a".repeat(32)}` }, NOW, true],
    ["another request", LINK, { payee: "alice", requestId: `0x${"0b".repeat(32)}` }, NOW, false],
    ["no request", LINK, { payee: "alice" }, NOW, false],
    [
      "the same pay page within a day",
      PAGE("0x01"),
      { payee: "Alice", requestId: "0x02" },
      NOW - PAY_PAGE_HOLD_MS + 1,
      true,
    ],
    [
      "the same pay page after a day",
      PAGE("0x01"),
      { payee: "alice", requestId: "0x02" },
      NOW - PAY_PAGE_HOLD_MS,
      false,
    ],
    ["another pay page", PAGE("0x01"), { payee: "bob", requestId: "0x02" }, NOW, false],
  ] as const)("holds a bridge-in that pays %s", (_, payment, paid, startTime, held) => {
    expect(bridgePays(payment, NOW)(paid, startTime)).toBe(held)
  })

  it("lets a refused approval drop only its own hold", async () => {
    const { db, device } = await page()
    await holdPayment(db, "mainnet", LINK, { submission: "s1" }, NOW)
    await clearPayment(db, "mainnet", [LINK], "s2")
    expect(held(device, LINK)).toBe(true)
    await clearPayment(db, "mainnet", [LINK], "s1")
    expect(held(device, LINK)).toBe(false)
  })

  it("refuses another send's hold until the payer clears it, and keeps the first", async () => {
    const { db, device } = await page()
    await holdPayment(db, "mainnet", LINK, { submission: "s1" }, NOW)
    await holdPayment(db, "mainnet", LINK, { submission: "s1" }, NOW)
    await expect(holdPayment(db, "mainnet", LINK, { submission: "s2" }, NOW)).rejects.toMatchObject(
      {
        code: "deposit.sendHeld",
      },
    )
    await clearPayment(db, "mainnet", [LINK], "s2")
    expect(held(device, LINK)).toBe(true)
  })

  it("refuses a hold on a database that does not outlive the page, and saves nothing", async () => {
    const { db, device, entries } = await page(new Map(), false)
    await expect(holdPayment(db, "mainnet", LINK, { submission: "s1" }, NOW)).rejects.toMatchObject(
      {
        code: "deposit.holdNotDurable",
      },
    )
    expect(held(device, LINK)).toBe(false)
    expect(entries.has(DEVICE_KEYS.unresolvedPayments)).toBe(false)
  })

  it("carries a hold an older build kept in localStorage into the database once", async () => {
    const older = JSON.stringify({ [`mainnet:${A.toLowerCase()}`]: { at: 1, submission: "s1" } })
    localStorage.setItem(DEVICE_KEYS.unresolvedPayments, older)
    const { device, entries } = await page()
    expect(held(device, LINK, A)).toBe(true)
    expect(entries.get(DEVICE_KEYS.unresolvedPayments)).toBe(older)
    expect(localStorage.getItem(DEVICE_KEYS.unresolvedPayments)).toBeNull()
  })

  it("keeps an older build's hold in localStorage while the database lasts only for the page", async () => {
    const older = JSON.stringify({ [`mainnet:${A.toLowerCase()}`]: { at: 1, submission: "s1" } })
    localStorage.setItem(DEVICE_KEYS.unresolvedPayments, older)
    const { device } = await page(new Map(), false)
    expect(held(device, LINK, A)).toBe(true)
    expect(localStorage.getItem(DEVICE_KEYS.unresolvedPayments)).toBe(older)
  })

  it("adds older builds' holds to ones this database already keeps", async () => {
    const saved = JSON.stringify({ [`mainnet:${LINK}`]: { at: 2, submission: "s2" } })
    const older = JSON.stringify({ [`mainnet:${A.toLowerCase()}`]: { at: 1, submission: "s1" } })
    localStorage.setItem(DEVICE_KEYS.unresolvedPayments, older)
    const { device } = await page(new Map([[DEVICE_KEYS.unresolvedPayments, saved]]))
    expect(held(device, "request:other", A)).toBe(true)
    expect(held(device, LINK, B)).toBe(true)
    expect(localStorage.getItem(DEVICE_KEYS.unresolvedPayments)).toBeNull()
  })

  it("refuses the approval when the saved holds cannot be read", async () => {
    const { db } = await page(new Map([[DEVICE_KEYS.unresolvedPayments, "{"]]))
    await expect(holdPayment(db, "mainnet", LINK, { submission: "s1" }, NOW)).rejects.toMatchObject(
      {
        code: "deposit.holdUnsaved",
      },
    )
  })
})
