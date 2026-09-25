/**
 * The request pay sheet shows the per-deposit limits beside the address and in its QR sheet. A
 * fixed request over a limit keeps its amount and its address on screen, but offers neither to
 * copy nor to scan, and never suggests a second transfer to the same address.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits } from "viem"
import type { RequestInlinePacket } from "@obsidion/front-core"

const SIPA = `0x${"aa".repeat(20)}`
const L1_TOKEN = `0x${"22".repeat(20)}` as const
const FEE = parseUnits("0.35", 18)

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", l1ChainId: 31337 }),
}))
vi.mock("uqr", () => ({ renderSVG: (value: string) => `<svg data-uri="${value}"></svg>` }))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  TopNavIconButton: () => null,
}))

const { ExternalWalletPayModal } = await import("../src/features/requests/ExternalWalletPayModal")

function packet(amount: string): RequestInlinePacket {
  return {
    requestId: `0x${"0a".repeat(32)}`,
    requesterTag: "alice",
    amountAtomic: parseUnits(amount, 18),
    tokenAddress: `0x${"1b".repeat(32)}`,
    tokenDecimals: 18,
    tokenSymbol: "DAI",
    networkId: "0xrollup",
    sipaAddress: SIPA,
  } as RequestInlinePacket
}

function result(p: RequestInlinePacket) {
  return {
    sipaAddress: SIPA,
    token: L1_TOKEN,
    decimals: 18,
    feeAtomic: FEE,
    grossAtomic: p.amountAtomic > 0n ? p.amountAtomic + FEE : 0n,
    paymentUri: `ethereum:${L1_TOKEN}@31337/transfer?address=${SIPA}`,
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (p: RequestInlinePacket) =>
  act(async () => {
    root.render(<ExternalWalletPayModal packet={p} result={result(p)} onClose={() => {}} />)
  })

const buttonNamed = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text))
const addressButton = () => document.querySelector<HTMLButtonElement>(`button[title="${SIPA}"]`)
const click = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
const maxSend = (scope: ParentNode) =>
  scope.querySelector("[data-testid='address-limits-max-send']")?.textContent
const maxCredit = (scope: ParentNode) =>
  scope.querySelector("[data-testid='address-limits-max-credit']")?.textContent

describe("ExternalWalletPayModal limits", () => {
  it("shows the limits beside the address and in the QR sheet of a fixed request", async () => {
    await render(packet("100"))
    expect(document.querySelector("[data-testid='address-limits']")?.textContent).toContain(
      "$2,500",
    )
    expect(maxSend(document)).toBe("2,500 TEST")
    // The credit at the maximum send, net of the current deposit fee.
    expect(maxCredit(document)).toBe("2,499.65 TEST")
    expect(document.body.textContent).toContain("counts 1 TEST as $1")
    await click(buttonNamed("Show")!)
    const qr = document.querySelector("dialog[aria-label='Payment address']")!
    expect(qr.querySelector("[data-testid='address-limits']")).not.toBeNull()
    expect(maxSend(qr)).toBe("2,500 TEST")
  })

  it("offers a request whose send is exactly $2,500, fee included", async () => {
    await render(packet("2499.65"))
    expect(addressButton()?.disabled).toBe(false)
    expect(buttonNamed("Show")?.disabled).toBe(false)
    expect(buttonNamed("Copy")?.disabled).toBe(false)
    expect(document.querySelector("[data-testid='request-over-limit']")).toBeNull()
    expect(document.body.textContent).toContain("the requested amount plus the deposit fee")
  })

  it("holds copy and scan for a request over the limit, and keeps its address and amount", async () => {
    await render(packet("2500"))
    expect(addressButton()?.disabled).toBe(true)
    expect(addressButton()?.textContent).toContain(SIPA.slice(0, 6))
    expect(buttonNamed("Show")?.disabled).toBe(true)
    expect(buttonNamed("Copy")?.disabled).toBe(true)
    const notice = document.querySelector("[data-testid='request-over-limit']")?.textContent ?? ""
    expect(notice).toContain("over the $2,500 maximum per deposit")
    expect(notice).toContain("Ask the requester for a new request")
    expect(notice).not.toMatch(
      /send (it )?again|separate|another transfer|one transfer|split|more than one/i,
    )
    // The requested amount is shown as asked, never reduced to fit.
    expect(document.body.textContent).toContain("$2,500.00")
    expect(document.body.textContent).not.toContain("the requested amount plus the deposit fee")
  })

  it("shows the limits for an open request and leaves sharing to the payer", async () => {
    await render(packet("0"))
    expect(document.body.textContent).toContain("Any amount")
    expect(maxSend(document)).toBe("2,500 TEST")
    expect(buttonNamed("Copy")?.disabled).toBe(false)
    expect(buttonNamed("Show")?.disabled).toBe(false)
  })

  it("checks and shows a link without declared decimals in the token's own units", async () => {
    await render({ ...packet("2500"), tokenDecimals: undefined })
    expect(document.body.textContent).toContain("$2,500.00")
    expect(document.querySelector("[data-testid='request-over-limit']")).not.toBeNull()
  })
})
