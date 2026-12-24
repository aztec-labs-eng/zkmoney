import { describe, expect, it } from "vitest"
import type { ReceiveCode } from "@obsidion/front-core/headless"
import {
  codeNeedsReplacing,
  currentCode,
  listCode,
  openCode,
  setCodeAmount,
} from "../../src/receive/receiveCode"
import { CODE_LIFETIME_MS } from "../../src/requests/codeLifetime"
import { addr, codeAmount, harness } from "./codeHarness"

const DAY_MS = 86_400_000
const NOW = 1_800_000_000_000
const TODAY = Math.floor(NOW / DAY_MS)

describe("receive code", () => {
  it("carries no address while none is ready, and takes one once it is", async () => {
    const { deps, cancelled } = harness([null, null, { address: addr(2), day: TODAY }])
    const plain = await currentCode(deps, NOW)
    expect(plain.address).toBeUndefined()
    expect(await currentCode(deps, NOW)).toEqual(plain)
    const upgraded = await currentCode(deps, NOW)
    expect(upgraded.address).toBe(addr(2))
    expect(cancelled).toEqual([plain.requestId])
  })

  it.each([
    ["an address older than 48 hours", { address: addr(3), day: TODAY - 3 }, NOW],
    ["an expired request", { address: addr(3), day: TODAY }, NOW + CODE_LIFETIME_MS],
  ])("replaces a code with %s and cancels it", async (_label, ready, later) => {
    const { deps, cancelled } = harness([
      ready,
      { address: addr(4), day: Math.floor(later / DAY_MS) },
    ])
    const old = await currentCode(deps, NOW)
    const fresh = await currentCode(deps, later)
    expect(fresh.address).toBe(addr(4))
    expect(cancelled).toEqual([old.requestId])
  })

  it("replaces a code pinned to an L2 address the account has left, and cancels it", async () => {
    const before = `0x${"0a".repeat(32)}`
    const { deps, cancelled } = harness(
      [
        { address: addr(9), day: TODAY },
        { address: addr(10), day: TODAY },
      ],
      before,
    )
    const old = await currentCode(deps, NOW)
    expect(await openCode(deps, NOW)).toEqual(old)
    // A backup passkey moves the account to a new L2 address.
    deps.requester = `0x${"0b".repeat(32)}`
    const fresh = await openCode(deps, NOW)
    expect(fresh.address).toBe(addr(10))
    expect(cancelled).toEqual([old.requestId])
  })

  it("replaces a code that records no requester once the account's address is known", async () => {
    const { deps, cancelled } = harness([
      { address: addr(11), day: TODAY },
      { address: addr(12), day: TODAY },
    ])
    const old = await currentCode(deps, NOW)
    deps.requester = `0x${"0a".repeat(32)}`
    const fresh = await openCode(deps, NOW)
    expect(fresh).toMatchObject({ address: addr(12), requester: deps.requester })
    expect(cancelled).toEqual([old.requestId])
    expect(await openCode(deps, NOW)).toEqual(fresh)
  })

  it("puts an amount on a code minted for an old L2 address with a new address", async () => {
    const { deps, cancelled } = harness(
      [
        { address: addr(13), day: TODAY },
        { address: addr(14), day: TODAY },
      ],
      `0x${"0a".repeat(32)}`,
    )
    const old = await currentCode(deps, NOW)
    deps.requester = `0x${"0b".repeat(32)}`
    const priced = await setCodeAmount(deps, { amountInput: "5", noteInput: "" }, NOW)
    expect(priced).toMatchObject({
      address: addr(14),
      amountAtomic: codeAmount(5),
      requester: deps.requester,
    })
    expect(cancelled).toEqual([old.requestId])
  })

  it("puts an amount on the code, then opens on a plain code with the same address", async () => {
    const { deps, cancelled } = harness([{ address: addr(5), day: TODAY }])
    await currentCode(deps, NOW)
    const note = "Lunch"
    const priced = await setCodeAmount(deps, { amountInput: "12.5", noteInput: note }, NOW)
    expect(priced).toMatchObject({ address: addr(5), amountAtomic: "12500000000000000000", note })
    const opened = await openCode(deps, NOW)
    expect(opened).toMatchObject({ address: addr(5), amountAtomic: "0", note: undefined })
    expect(cancelled).toContain(priced.requestId)
    expect(await openCode(deps, NOW)).toEqual(opened)
  })

  it.each([
    ["a plain code", ""],
    ["a code with an amount", "25"],
  ])("moves %s paid while Receive was closed to a new address", async (_label, amountInput) => {
    const { deps, cancelled, paidIds } = harness([
      { address: addr(7), day: TODAY },
      { address: addr(8), day: TODAY },
    ])
    const first = await setCodeAmount(deps, { amountInput, noteInput: "" }, NOW)
    paidIds.add(first.requestId)
    const opened = await openCode(deps, NOW + 1)
    expect(opened.address).toBe(addr(8))
    expect(opened.amountAtomic).toBe("0")
    expect(cancelled).not.toContain(first.requestId)
  })
})

describe("listCode", () => {
  it("keeps a handed-out code listed while later codes are only typed", async () => {
    const { deps, cancelled, listed } = harness([{ address: addr(9), day: TODAY }])
    const handed = await setCodeAmount(deps, { amountInput: "10", noteInput: "" }, NOW)
    await listCode(deps, handed.requestId)
    expect(listed).toEqual([handed.requestId])
    const typed = await setCodeAmount(deps, { amountInput: "20", noteInput: "" }, NOW)
    const opened = await openCode(deps, NOW)
    expect(cancelled).toEqual([typed.requestId])
    expect(opened.listed).toBe(handed.requestId)
  })

  it("lists an any-amount code once handed out, in place of the one handed out before", async () => {
    const { deps, cancelled, listed } = harness([{ address: addr(10), day: TODAY }])
    const first = await setCodeAmount(deps, { amountInput: "10", noteInput: "" }, NOW)
    await listCode(deps, first.requestId)
    const plain = await setCodeAmount(deps, { amountInput: "", noteInput: "" }, NOW)
    expect(await listCode(deps, plain.requestId)).toMatchObject({ listed: plain.requestId })
    expect(listed).toEqual([first.requestId, plain.requestId])
    expect(cancelled).toEqual([first.requestId])
  })

  it("lists nothing for a code already replaced", async () => {
    const { deps, listed } = harness([{ address: addr(11), day: TODAY }])
    const old = await currentCode(deps, NOW)
    await setCodeAmount(deps, { amountInput: "5", noteInput: "" }, NOW)
    await listCode(deps, old.requestId)
    expect(listed).toEqual([])
  })

  it("drops the handed-out code once a later one is paid", async () => {
    const { deps, cancelled, paidIds } = harness([
      { address: addr(12), day: TODAY },
      { address: addr(13), day: TODAY },
    ])
    const handed = await setCodeAmount(deps, { amountInput: "10", noteInput: "" }, NOW)
    await listCode(deps, handed.requestId)
    const typed = await setCodeAmount(deps, { amountInput: "15", noteInput: "" }, NOW)
    paidIds.add(typed.requestId)
    const next = await openCode(deps, NOW + 1)
    expect(cancelled).toEqual([handed.requestId])
    expect(next.listed).toBeUndefined()
  })
})

describe("codeNeedsReplacing", () => {
  it("replaces a shown code while it waits for an address, or once it is stale", () => {
    const code: ReceiveCode = {
      requestId: "0x1",
      url: "https://wallet.test/pay/river#0x1",
      amountAtomic: "0",
      tokenDecimals: 18,
      address: addr(1),
      day: TODAY,
      expiresAt: NOW + DAY_MS,
    }
    expect(codeNeedsReplacing(code, NOW)).toBe(false)
    expect(codeNeedsReplacing({ ...code, address: undefined, day: undefined }, NOW)).toBe(true)
    expect(codeNeedsReplacing({ ...code, expiresAt: NOW }, NOW)).toBe(true)
  })
})
