// A Paylinks row offers its creator's recovery beside Copy link and hands each to the host.
import { act } from "react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import { Network } from "@obsidion/sdk"
import { PaylinkEntry } from "../../../src/ui/wallet/PaylinksScreen/PaylinksScreen"
import type { RowItem } from "../../../src/ui/parts/activityView"
import rowCopy from "@obsidion/wallet-features/activityRow.copy"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const PAYLINK = "https://wallet.example/link#frag"
const NOW = Date.UTC(2026, 7, 27, 12)

/** An unclaimed link this account made, with the creator action the engine offers for it. */
const link = (creatorAction?: "cancel" | "reclaim") =>
  ({
    kind: "link",
    id: "0xlink",
    ts: Date.UTC(2026, 7, 26, 12),
    paylinkStatus: "awaitingClaim",
    funding: "settled",
    creatorAction,
    amount: { atomic: 25_000_000n, decimals: 6 },
    view: { title: "Paylink", statusLabel: "Unclaimed", canShare: true },
    link: {
      action: "Pay To Email",
      emailPaymentAction: "Pay To Email",
      flavor: "direct",
      status: "success",
      timestamp: Date.UTC(2026, 7, 26, 12),
      txHash: "0xlink",
      paylink: PAYLINK,
    },
  } as unknown as RowItem)

/** The host's calls, recorded. */
function fakeHost() {
  const calls = { recovered: [] as RowItem[], copied: [] as [string, string][] }
  return {
    calls,
    host: {
      linkRecovery: (item: RowItem) => void calls.recovered.push(item),
      copyLink: (id: string, url: string) => void calls.copied.push([id, url]),
      copiedLinkId: null,
      links: {
        origin: "https://wallet.test",
        linkHost: false,
        emailLocked: false,
        requestOrigin: () => "https://wallet.test",
      },
      network: Network.TESTNET,
      open: () => {},
    },
  }
}

describe("PaylinkEntry", () => {
  let container: HTMLDivElement
  let root: Root

  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)

  const render = (item: RowItem, host: ReturnType<typeof fakeHost>["host"], phone = false) =>
    act(async () => root.render(<PaylinkEntry item={item} host={host} phone={phone} now={NOW} />))

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it.each([false, true])(
    "offers Cancel link and Copy link on a cancelable link (phone: %s)",
    async (phone) => {
      const { host, calls } = fakeHost()
      const item = link("cancel")
      await render(item, host, phone)
      expect(button("Cancel link")).toBeDefined()
      expect(button("Copy link")).toBeDefined()
      await act(async () => button("Cancel link")!.click())
      expect(calls.recovered).toEqual([item])
      await act(async () => button("Copy link")!.click())
      expect(calls.copied).toEqual([["0xlink", PAYLINK]])
    },
  )

  it("names the action Reclaim money when the engine offers a reclaim", async () => {
    await render(link("reclaim"), fakeHost().host)
    expect(button(rowCopy.action.reclaim)).toBeDefined()
    expect(button("Cancel link")).toBeUndefined()
  })

  it("offers only Copy link while the engine offers no creator action", async () => {
    await render(link(), fakeHost().host)
    expect(button("Cancel link")).toBeUndefined()
    expect(button("Copy link")).toBeDefined()
  })
})
