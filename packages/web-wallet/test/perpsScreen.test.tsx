/**
 * The Hyperliquid screen: the disclosure and the regional declaration come first, then the account's public
 * balances and positions, read from Hyperliquid.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const ACCOUNT = "0x4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c"
const g = vi.hoisted(() => ({
  access: null as object | null,
  write: vi.fn(),
  read: vi.fn(),
  quote: vi.fn(),
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useAccountContext: () => ({ obsidionAccount: { getAddress: () => "aztec-account" } }),
  useAssetContext: () => ({ tokenService: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
}))
vi.mock("../src/features/perps/perpsGateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/perps/perpsGateway")>()),
  readPerpsAccess: () => g.access,
  writePerpsAccess: (...args: unknown[]) => {
    g.write(...args)
    g.access = args[1] as object
  },
  hyperliquidKey: async () => ({ address: ACCOUNT }),
  readHyperliquidAccount: g.read,
  quoteHyperliquidFunding: g.quote,
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "alice" }),
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  TopNavIconButton: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button type="button" disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))

const { PerpsScreen } = await import("../src/features/perps/PerpsScreen")

describe("PerpsScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
  const click = (el: Element) => act(async () => (el as HTMLElement).click())
  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/withdraw/hyperliquid"]}>
          <PerpsScreen />
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    g.access = null
    g.write.mockReset()
    g.read.mockReset().mockResolvedValue({
      exists: true,
      perpEquity: "120.5",
      perpWithdrawable: "80",
      spotUsdc: "0",
      positions: [
        {
          coin: "ETH",
          size: "-0.1",
          entryPrice: "3000",
          positionValue: "301.2",
          unrealizedPnl: "-1.2",
          liquidationPrice: "3900",
          leverage: 5,
        },
      ],
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("says what stays public and asks for the regional declaration before anything else", async () => {
    await render()

    expect(text()).toContain("What stays public")
    expect(text()).toContain("Anyone can see this account's balance, positions, orders, trades")
    expect(text()).toContain("the United States")
    expect(button("Continue").disabled).toBe(true)
    expect(g.read).not.toHaveBeenCalled()
  })

  it("keeps the declaration, then shows the account's balances and positions", async () => {
    await render()
    await click(container.querySelector("input[type=checkbox]")!)
    await click(button("Continue"))

    expect(g.write).toHaveBeenCalledWith("aztec-account", expect.objectContaining({ version: 1 }))
    expect(g.read).toHaveBeenCalledWith(ACCOUNT)
    expect(text()).toContain("$120.5")
    expect(text()).toContain("ETH 5x")
    expect(text()).toContain("3900")
    expect(button("Fund from zk.money").disabled).toBe(false)
  })

  it("shows the account key only after its risk is acknowledged", async () => {
    g.access = { version: 1, acceptedAt: 1 }
    await render()
    await click(button("Trade on Hyperliquid"))

    expect(text()).toContain("anyone with this key can withdraw everything")
    expect(button("Show the key").disabled).toBe(true)
    await click(container.querySelector("input[type=checkbox]")!)
    expect(button("Show the key").disabled).toBe(false)
  })

  it("opens on the account once declared", async () => {
    g.access = { version: 1, acceptedAt: 1 }
    await render()

    expect(text()).not.toContain("I am not located in")
    await act(async () => {})
    expect(text()).toContain("ETH 5x")
  })
})
