/** Guard: "Switch account" sends from the account the user adds, wherever the wallet lists it. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { Hex } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const OLD = `0x${"11".repeat(20)}` as Hex
const NEW = `0x${"22".repeat(20)}` as Hex

const wallet = vi.hoisted(() => ({
  type: "metaMask",
  permitted: [] as Hex[],
  granted: [] as Hex[],
  request: vi.fn(),
}))
vi.mock("@rainbow-me/rainbowkit", () => ({
  useConnectModal: () => ({ connectModalOpen: false, openConnectModal: vi.fn() }),
  useAccountModal: () => ({ openAccountModal: vi.fn() }),
}))
vi.mock("wagmi", () => ({
  useAccount: () => ({
    addresses: wallet.permitted,
    connector: { type: wallet.type, name: "MetaMask" },
    isConnecting: false,
    isReconnecting: false,
  }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
  useConfig: () => ({}),
}))
vi.mock("wagmi/actions", () => ({
  getAccount: () => ({ connector: { getProvider: async () => ({ request: wallet.request }) } }),
  switchChain: vi.fn(),
  disconnect: vi.fn(),
}))

const { useL1Wallet } = await import("../../../../src/session/l1Wallet")

let latest: ReturnType<typeof useL1Wallet> | undefined
function Probe() {
  latest = useL1Wallet({ expectedChainId: 1 })
  return null
}

describe("useL1Wallet — switch account", () => {
  let container: HTMLDivElement
  let root: Root
  const render = () => act(async () => root.render(<Probe />))

  beforeEach(() => {
    wallet.type = "metaMask"
    wallet.permitted = [OLD]
    wallet.granted = [OLD]
    wallet.request.mockImplementation(async ({ method }: { method: string }) => {
      if (method === "wallet_requestPermissions") return [{ parentCapability: "eth_accounts" }]
      if (method === "eth_accounts") return wallet.granted
      throw new Error(`unexpected request: ${method}`)
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("sends from the added account, then from the wallet's active one", async () => {
    await render()
    wallet.granted = [OLD, NEW]
    await act(async () => latest!.switchAccount())
    wallet.permitted = [OLD, NEW]
    await render()
    expect(latest!.account).toBe(NEW)

    await act(async () => latest!.switchAccount())
    await render()
    expect(latest!.account).toBe(OLD)
  })

  it.each([
    ["metaMask", true],
    ["injected", true],
    ["walletConnect", false],
  ])("offers a switch over a %s connector: %s", async (type, offered) => {
    wallet.type = type
    await render()
    expect(latest!.canSwitchAccount).toBe(offered)
  })
})
