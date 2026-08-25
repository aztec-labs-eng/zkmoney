/** The Pots & Groups page: where each flavor reopens, and the live pot/group totals that make two
 *  shared balances tellable apart. A row that cannot be read keeps what the record stored. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GroupStatus, SplitLinkStatus } from "@obsidion/core/types"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const navigate = vi.fn()
const records: { rows: unknown[] } = { rows: [] }
const groupStatus = vi.fn()
const splitStatus = vi.fn()

const record = (fragment: string, flavor: string, detail: string) => ({
  fragment,
  flavor,
  role: "opened",
  detail,
  createdAt: 1,
})

const group = (over: Partial<GroupStatus> = {}): GroupStatus => ({
  memberCount: 6,
  mode: "multisig",
  threshold: 3,
  tokenAddress: "0xtoken",
  closed: false,
  balance: usd(340),
  contributions: [{ memberIndex: 0, amount: usd(340) }],
  payouts: [],
  ...over,
})

const pot = (over: Partial<SplitLinkStatus> = {}): SplitLinkStatus => ({
  memberCount: 4,
  mode: "multisig",
  threshold: 2,
  expiresAt: 9_999_999_999n,
  tokenAddress: "0xtoken",
  settled: false,
  potTotal: usd(120),
  contributions: [{ memberIndex: 0, amount: usd(120) }],
  pendingPayouts: [],
  ...over,
})

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/core/constants", () => ({ tokenDecimalsForNetwork: () => DECIMALS }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../src/features/paylink/linkRecords", () => ({
  listLinkRecords: () => records.rows,
  forgetLink: vi.fn(),
}))
const paylinkDeps = {}
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => paylinkDeps }))
vi.mock("../src/features/paylink/groupLink", () => ({
  groupLinkStatus: (...args: unknown[]) => groupStatus(...(args as [])),
}))
vi.mock("../src/features/paylink/splitLink", () => ({
  splitLinkStatus: (...args: unknown[]) => splitStatus(...(args as [])),
}))
vi.mock("../src/features/paylink/liveRefresh", () => ({
  createLiveRefresher: (deps: { refresh: () => Promise<void> }) => ({
    start: () => {},
    stop: () => {},
    trigger: () => void deps.refresh(),
  }),
}))
vi.mock("@obsidion/web-ds", () => ({
  GlassCircleButton: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  GradientText: ({ children }: { children?: React.ReactNode }) => <h1>{children}</h1>,
  Icon: () => null,
  IconCircle: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))

const { PotsScreen } = await import("../src/ui/screens/PotsScreen")
const { resetLinkTotalsForTests } = await import("../src/features/paylink/linkTotals")

describe("PotsScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <PotsScreen />
        </MemoryRouter>,
      )
    })
  }

  const openRow = async (title: string) => {
    const row = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(title),
    )!
    await act(async () => row.click())
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    navigate.mockClear()
    resetLinkTotalsForTests()
    localStorage.clear()
    groupStatus.mockResolvedValue({ status: group() })
    splitStatus.mockResolvedValue({ status: pot() })
    records.rows = []
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("reopens each flavor on its own surface", async () => {
    records.rows = [
      record("g1", "group", "6 members"),
      record("p1", "split", "4 members"),
      record("d1", "direct", "$12.50"),
    ]
    await render()
    await openRow("Group ·")
    expect(navigate).toHaveBeenCalledWith("/pots/group#g1")
    await openRow("Pot ·")
    expect(navigate).toHaveBeenCalledWith("/pots/pot#p1")
    await openRow("Payment link ·")
    expect(navigate).toHaveBeenCalledWith("/link#d1")
  })

  it("shows each shared balance's live total next to its member count", async () => {
    records.rows = [record("g1", "group", "6 members"), record("p1", "split", "4 members")]
    await render()
    expect(container.textContent).toContain("Group · $340 · 6 members")
    expect(container.textContent).toContain("Pot · $120 · 4 members")
  })

  it("keeps the stored detail when a row cannot be read", async () => {
    groupStatus.mockRejectedValue(new Error("node down"))
    records.rows = [record("g1", "group", "6 members")]
    await render()
    expect(container.textContent).toContain("Group · 6 members")
    expect(container.textContent).not.toContain("$")
  })

  it("does not claim $0.00 for a group this device has not synced", async () => {
    groupStatus.mockResolvedValue({
      status: group({ balance: 0n, contributions: [], payouts: [] }),
    })
    records.rows = [record("g1", "group", "6 members")]
    await render()
    expect(container.textContent).toContain("Group · 6 members")
    expect(container.textContent).not.toContain("$0")
  })

  it("says a closed group is closed instead of showing its balance", async () => {
    groupStatus.mockResolvedValue({ status: group({ closed: true }) })
    records.rows = [record("g1", "group", "6 members")]
    await render()
    expect(container.textContent).toContain("Group · Closed · 6 members")
  })

  it("offers a create path for each shared flavor", async () => {
    await render()
    const titles = [...container.querySelectorAll("button")].map((b) => b.textContent)
    expect(titles).toEqual(expect.arrayContaining(["New link", "New pot", "New group"]))
  })
})
