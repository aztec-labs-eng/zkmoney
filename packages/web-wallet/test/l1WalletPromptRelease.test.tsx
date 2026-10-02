/**
 * The page-wide wallet request slot dies with the connection that held it: another account, or
 * none, can never answer the old request, so it must not keep refusing the wallet that is here now.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import type { WalletPrompt } from "../src/features/deposit/walletPrompt"

const wallet = vi.hoisted(() => ({ addresses: [] as string[] }))
vi.mock("@rainbow-me/rainbowkit", () => ({
  useConnectModal: () => ({ connectModalOpen: false, openConnectModal: vi.fn() }),
  useAccountModal: () => ({ accountModalOpen: false, openAccountModal: undefined }),
}))
vi.mock("wagmi", () => ({
  useAccount: () => ({ addresses: wallet.addresses, isConnecting: false, isReconnecting: false }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
}))
vi.mock("wagmi/actions", () => ({
  getAccount: () => ({}),
  switchChain: vi.fn(),
  disconnect: vi.fn(async () => {}),
}))
vi.mock("../src/features/deposit/wagmi", () => ({
  wagmiConfig: () => ({ state: {}, setState: vi.fn() }),
}))

const { useL1Wallet } = await import("../src/features/deposit/l1Wallet")
const { clearWalletPrompt, useWalletPrompt } = await import("../src/features/deposit/walletPrompt")

const A = `0x${"a1".repeat(20)}` as Hex
const B = `0x${"b2".repeat(20)}` as Hex

let l1: ReturnType<typeof useL1Wallet> | undefined
let prompt: WalletPrompt | undefined
function Probe() {
  l1 = useL1Wallet({ expectedChainId: 1 })
  prompt = useWalletPrompt()
  return null
}

describe("useL1Wallet — the wallet request slot follows the connection", () => {
  let container: HTMLDivElement
  let root: Root
  const render = () => act(async () => root.render(<Probe />))

  beforeEach(() => {
    wallet.addresses = [A]
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    await act(async () => clearWalletPrompt())
  })

  it("forgets a request the old wallet still held once another account is connected", async () => {
    await render()
    await act(async () => void prompt!.begin())
    await act(async () => prompt!.cancel())
    expect(prompt!.open).toBe(true)
    expect(prompt!.openElsewhere).toBeDefined()

    wallet.addresses = [B]
    await render()
    expect(l1!.account).toBe(B)
    expect(prompt!.open).toBe(false)
    expect(prompt!.openElsewhere).toBeUndefined()
    expect(() => prompt!.begin()).not.toThrow()
  })

  it("forgets it on Disconnect, and keeps it while the same account stays", async () => {
    await render()
    await act(async () => void prompt!.begin())
    await render()
    expect(prompt!.open).toBe(true)

    await act(async () => l1!.disconnect())
    expect(prompt!.open).toBe(false)
  })
})
