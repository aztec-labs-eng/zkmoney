/** Group screen gates: a locked wallet routes through /enter with a `next` back to the group, a
 *  non-member gets a closed door, and every path that could strand money in a closed escrow is
 *  refused before it can be signed. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { parseUnits } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GroupStatus } from "@obsidion/core/types"

const FRAGMENT = "groupfrag"
const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const SALT = `0x${"11".repeat(32)}`

const navigate = vi.fn()
const depsState: { deps?: unknown } = {}
const memberIndex = vi.fn(() => -1)
const records: { rows: { fragment: string; flavor: string }[] } = { rows: [] }
const statuses: { queue: GroupStatus[] } = { queue: [] }
const proRata = vi.fn()
const named: { value?: string } = {}
const reportError = vi.fn()
const executeGroupPayoutWeb = vi.fn(async () => "0xtx")
const signGroupPayoutWeb = vi.fn(async () => ({
  proposalHash: "0xhash",
  signature: `0x${"22".repeat(64)}`,
  deliveries: [],
}))

const status = (over: Partial<GroupStatus> = {}): GroupStatus => ({
  memberCount: 2,
  mode: "creator-only",
  threshold: 1,
  tokenAddress: "0xtoken",
  closed: false,
  balance: usd(100),
  contributions: [{ memberIndex: 0, amount: usd(100) }],
  payouts: [],
  ...over,
})

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/front-core", () => ({
  sanitizePotName: (v: unknown) =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : undefined,
  parseEscrowAmount: (amount: string, decimals: number) => ({
    atomic: parseUnits(amount.replace(/,/g, "."), decimals),
    human: Number.parseFloat(amount),
  }),
  groupTotals: (s: GroupStatus) => ({
    perMember: Array.from({ length: s.memberCount }, (_, i) => ({
      memberIndex: i,
      in: s.contributions.filter((c) => c.memberIndex === i).reduce((sum, c) => sum + c.amount, 0n),
      out: 0n,
      net: 0n,
    })),
    balance: s.balance,
  }),
  proRataCloseProposal: (...args: unknown[]) => proRata(...(args as [])),
  randomSalt: () => SALT,
  PotSignatureStore: { get: () => ({ subscribe: () => () => {} }) },
  useContactsDirectory: () => ({ contacts: [] }),
}))
vi.mock("@obsidion/sdk", () => ({
  MAX_GROUP_PAYOUT_LEGS: 6,
  computeGroupProposalHash: (payout: { recipients: number[]; amounts: bigint[] }) =>
    `0x${payout.recipients.join("-")}:${payout.amounts.join("-")}`,
}))
vi.mock("@obsidion/core/constants", () => ({ tokenDecimalsForNetwork: () => DECIMALS }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: reportError }))
vi.mock("../src/ui/hooks", () => ({ useBack: () => () => {} }))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => depsState.deps }))
vi.mock("../src/features/paylink/liveRefresh", () => ({
  createLiveRefresher: (deps: { refresh: () => Promise<void> }) => ({
    start: () => {},
    stop: () => {},
    trigger: () => void deps.refresh(),
  }),
}))
vi.mock("../src/features/paylink/linkRecords", () => ({
  listLinkRecords: () => records.rows,
  rememberLink: vi.fn(),
}))
vi.mock("../src/features/paylink/groupLink", () => ({
  decodeGroupFragment: () => ({
    members: [{ toString: () => "0xa" }, { toString: () => "0xb" }],
    name: named.value,
  }),
  groupMemberIndex: (...args: unknown[]) => memberIndex(...(args as [])),
  groupLinkStatus: vi.fn(async () => ({
    status: statuses.queue.length > 1 ? statuses.queue.shift()! : statuses.queue[0]!,
  })),
  knownGroupSignatures: vi.fn(async () => ({ groupAddress: "0xgroup", rows: [] })),
  contributeGroupWeb: vi.fn(),
  executeGroupPayoutWeb,
  signGroupPayoutWeb,
}))
const navBar = vi.fn()
vi.mock("@obsidion/web-ds", () => ({
  ScreenNavBar: (props: { title: string }) => {
    navBar(props.title)
    return null
  },
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DoubleCheckIcon: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TextField: ({ value, onChange }: { value?: string; onChange?: (v: string) => void }) => (
    <input value={value ?? ""} onChange={(e) => onChange?.(e.target.value)} />
  ),
}))

const { GroupScreen, GroupHostScreen } = await import("../src/features/paylink/GroupScreen")

describe("GroupScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/link#${FRAGMENT}`]}>
          <GroupScreen fragment={FRAGMENT} />
        </MemoryRouter>,
      )
    })
  }

  /** The in-app host (/pots/group#fragment) reads the fragment from the location itself. */
  const renderInApp = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/pots/group#${FRAGMENT}`]}>
          <GroupHostScreen />
        </MemoryRouter>,
      )
    })
  }

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!

  const type = (index: number, value: string) => {
    const input = container.querySelectorAll("input")[index]!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    navigate.mockClear()
    reportError.mockClear()
    executeGroupPayoutWeb.mockClear()
    signGroupPayoutWeb.mockClear()
    memberIndex.mockReturnValue(-1)
    records.rows = []
    navBar.mockClear()
    delete named.value
    statuses.queue = [status()]
    proRata.mockReturnValue({
      payout: { recipients: [0], amounts: [usd(100)], salt: SALT, close: true },
      residual: 0n,
    })
    delete depsState.deps
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("heads an unnamed group with what it is", async () => {
    depsState.deps = { account: { getAddress: () => ({ toString: () => "0xa" }) } }
    memberIndex.mockReturnValue(0)
    await render()
    expect(navBar).toHaveBeenCalledWith("Group")
    expect(navBar).not.toHaveBeenCalledWith("Ski trip")
  })

  it("heads a named group with its name", async () => {
    depsState.deps = { account: { getAddress: () => ({ toString: () => "0xa" }) } }
    memberIndex.mockReturnValue(0)
    named.value = "Ski trip"
    await render()
    expect(navBar).toHaveBeenCalledWith("Ski trip")
    expect(navBar).not.toHaveBeenCalledWith("Group")
  })

  it("routes a locked wallet through /enter and back to the group", async () => {
    await render()
    expect(container.textContent).toContain("Open your wallet to see this group")
    await act(async () => button("Open wallet").click())
    expect(navigate).toHaveBeenCalledWith("/enter", { state: { next: `/link#${FRAGMENT}` } })
  })

  it("shows a non-member a closed door with no group data", async () => {
    depsState.deps = { account: { getAddress: () => ({ toString: () => "0xoutsider" }) } }
    await render()
    expect(container.textContent).toContain("This group isn't shared with your wallet")
    expect(container.textContent).not.toContain("Add funds")
    expect(container.textContent).not.toContain("Payout")
  })

  it("in-app host waits for deps instead of offering /enter (already behind the unlock gate)", async () => {
    await renderInApp()
    expect(container.textContent).toContain("Loading…")
    expect(container.textContent).not.toContain("Open wallet")
    expect(navigate).not.toHaveBeenCalled()
  })

  it("in-app host gives a non-member the same closed door", async () => {
    depsState.deps = { account: { getAddress: () => ({ toString: () => "0xoutsider" }) } }
    await renderInApp()
    expect(container.textContent).toContain("This group isn't shared with your wallet")
    expect(container.textContent).not.toContain("Add funds")
  })

  describe("as the creator", () => {
    beforeEach(() => {
      depsState.deps = { account: { getAddress: () => ({ toString: () => "0xa" }) } }
      memberIndex.mockReturnValue(0)
    })

    it("withholds Close on a device that has not opened this group before", async () => {
      await render()
      expect(button("Split it back").disabled).toBe(true)
      expect(container.textContent).toContain("still catching up")
    })

    it("offers a leg-capped wind-down as a payout, never as a close", async () => {
      records.rows = [{ fragment: FRAGMENT, flavor: "group" }]
      proRata.mockReturnValue({
        payout: { recipients: [0], amounts: [usd(60)], salt: SALT, close: false },
        residual: usd(40),
      })
      await render()
      await act(async () => button("Split it back").click())
      expect(container.textContent).toContain("Payout")
      expect(container.textContent).not.toContain("Close the group")
      expect(container.textContent).toContain("Stays in the group")
      expect(button("Pay out")).toBeTruthy()
    })

    it("refuses a close that would leave money behind", async () => {
      records.rows = [{ fragment: FRAGMENT, flavor: "group" }]
      await render()
      await act(async () => button("Split it back").click())
      expect(container.textContent).toContain("Close the group")
      await act(async () => type(1, "60"))
      expect(container.textContent).toContain("still unassigned")
      expect(button("Close with").disabled).toBe(true)
    })

    it("catches a balance that moved between composing and executing", async () => {
      records.rows = [{ fragment: FRAGMENT, flavor: "group" }]
      statuses.queue = [status(), status({ balance: usd(140) })]
      await render()
      await act(async () => button("Split it back").click())
      await act(async () => button("Close with").click())
      expect(executeGroupPayoutWeb).not.toHaveBeenCalled()
      expect(signGroupPayoutWeb).not.toHaveBeenCalled()
      expect(String(reportError.mock.calls[0]?.[0])).toContain("strand")
    })
  })
})
