// The Paylinks page offers a link's creator recovery beside Copy link and hands it to the host.
import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"

const h = vi.hoisted(() => ({
  phone: false,
  linkRecovery: vi.fn(),
  copyLink: vi.fn(),
  feed: { hydrated: true, items: [] as unknown[] },
}))

vi.mock("../../../src/ui/activity/ActivityDetailHost/ActivityDetailHost", () => ({
  ActivityDetailHost: ({ children }: { children: unknown }) => children,
  useActivityHost: () => ({
    feed: h.feed,
    linkRecovery: h.linkRecovery,
    copyLink: h.copyLink,
    copiedLinkId: null,
    network: "testnet",
    open: vi.fn(),
  }),
}))
vi.mock("../../../src/ui/usePhoneLayout", () => ({ usePhoneLayout: () => h.phone }))
vi.mock("../../../src/ui/screens/activityView", () => ({
  rowView: (item: { id: string; creatorAction?: string }) => ({
    id: item.id,
    statusLabel: "Unclaimed",
    amount: "-$25.00",
    canShare: true,
    paylink: "frag",
    creatorAction: item.creatorAction,
  }),
}))
vi.mock("../../../src/features/shortLinks", () => ({
  paylinkRowShareUrl: () => "https://zk.money/link#frag",
}))

const { PaylinksScreen } = await import(
  "../../../src/features/paylink/PaylinksScreen/PaylinksScreen"
)

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

/** An unclaimed link this account made, with the creator action the engine offers for it. */
const link = (creatorAction?: "cancel" | "reclaim") => ({
  kind: "link",
  id: "0xlink",
  ts: Date.UTC(2026, 7, 26, 12),
  paylinkStatus: "awaitingClaim",
  funding: "settled",
  creatorAction,
})

describe("PaylinksScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)

  const render = (item: ReturnType<typeof link>) => {
    h.feed.items = [item]
    return act(async () => {
      root.render(
        <MemoryRouter>
          <PaylinksScreen />
        </MemoryRouter>,
      )
    })
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it.each([false, true])(
    "offers Cancel and Copy link on a cancelable link (phone: %s)",
    async (phone) => {
      h.phone = phone
      await render(link("cancel"))
      expect(button("Cancel")).toBeDefined()
      expect(button("Copy link")).toBeDefined()
      await act(async () => button("Cancel")!.click())
      expect(h.linkRecovery).toHaveBeenCalledWith(h.feed.items[0])
      await act(async () => button("Copy link")!.click())
      expect(h.copyLink).toHaveBeenCalledWith("0xlink", "https://zk.money/link#frag")
    },
  )

  it("names the action Reclaim funds when the engine offers a reclaim", async () => {
    await render(link("reclaim"))
    expect(button("Reclaim funds")).toBeDefined()
    expect(button("Cancel")).toBeUndefined()
  })

  it("offers only Copy link while the engine offers no creator action", async () => {
    await render(link())
    expect(button("Cancel")).toBeUndefined()
    expect(button("Copy link")).toBeDefined()
  })
})
