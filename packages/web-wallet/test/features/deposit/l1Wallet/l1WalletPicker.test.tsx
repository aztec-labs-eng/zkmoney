/** Guard: `pickerOpen` holds a funding click only while the wallet picker is up. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const rk = vi.hoisted(() => ({
  // RainbowKit offers the connect modal only while disconnected, the account modal only connected.
  connected: false,
  connectModalOpen: false,
  openConnectModal: vi.fn(() => {
    rk.connectModalOpen = true
  }),
  openAccountModal: vi.fn(),
}))
vi.mock("@rainbow-me/rainbowkit", () => ({
  useConnectModal: () => ({
    connectModalOpen: rk.connectModalOpen,
    openConnectModal: rk.connected ? undefined : rk.openConnectModal,
  }),
  useAccountModal: () => ({
    accountModalOpen: false,
    openAccountModal: rk.connected ? rk.openAccountModal : undefined,
  }),
}))
// Dropping the wagmi session is what makes RainbowKit offer its connect modal.
const config = vi.hoisted(() => ({
  state: {},
  setState: vi.fn(() => {
    rk.connected = false
  }),
}))
const account = vi.hoisted(() => ({
  onChange: undefined as
    | undefined
    | ((a: { address?: string; chainId?: number; connector?: { name: string } }) => void),
}))
vi.mock("wagmi", () => ({
  useAccount: () => ({ isConnecting: false, isReconnecting: false }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
  useConfig: () => config,
}))
vi.mock("wagmi/actions", () => ({
  getAccount: () => ({}),
  watchAccount: (_: unknown, { onChange }: { onChange: typeof account.onChange }) => {
    account.onChange = onChange
    return () => (account.onChange = undefined)
  },
  switchChain: vi.fn(),
  disconnect: vi.fn(),
}))

const { useL1Wallet } = await import("../../../../src/session/l1Wallet")

let latest: ReturnType<typeof useL1Wallet> | undefined
function Probe() {
  latest = useL1Wallet({ expectedChainId: 1 })
  return null
}

let container: HTMLDivElement
let root: Root
const render = () => act(async () => root.render(<Probe />))

beforeEach(() => {
  vi.clearAllMocks()
  account.onChange = undefined
  rk.connected = false
  rk.connectModalOpen = false
  latest = undefined
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("useL1Wallet — picker state", () => {
  it("reports the picker as open from connect() until RainbowKit closes it", async () => {
    await render()
    expect(latest!.account).toBeNull()
    expect(latest!.pickerOpen).toBe(false)

    await act(async () => latest!.connect())
    expect(rk.openConnectModal).toHaveBeenCalledOnce()
    await render()
    expect(latest!.pickerOpen).toBe(true)

    rk.connectModalOpen = false
    await render()
    expect(latest!.pickerOpen).toBe(false)
  })
})

describe("useL1Wallet — another wallet", () => {
  it("disconnects, then opens the connect modal RainbowKit offers once disconnected", async () => {
    rk.connected = true
    await render()

    await act(async () => latest!.connectAnother())
    expect(config.setState).toHaveBeenCalledWith(
      expect.objectContaining({ status: "disconnected", current: null }),
    )
    expect(rk.openConnectModal).toHaveBeenCalledOnce()
    expect(rk.openAccountModal).not.toHaveBeenCalled()
    await render()
    expect(latest!.pickerOpen).toBe(true)

    rk.connectModalOpen = false
    await render()
    expect(latest!.pickerOpen).toBe(false)
    expect(rk.openConnectModal).toHaveBeenCalledOnce()
  })

  it("opens the connect modal at once with nothing connected", async () => {
    await render()
    await act(async () => latest!.connectAnother())
    expect(rk.openConnectModal).toHaveBeenCalledOnce()
    await render()
    expect(latest!.pickerOpen).toBe(true)
  })
})

describe("useL1Wallet — after another wallet connects", () => {
  const connected = { address: "0xabc", chainId: 1, connector: { name: "MetaMask" } }

  it("runs the continuation with the wallet the open picker connects", async () => {
    await render()
    const then = vi.fn()
    await act(async () => latest!.connectAnother(then))
    await render()
    act(() => account.onChange!(connected))
    act(() => account.onChange?.({ ...connected, address: "0xdef" }))
    expect(then.mock.calls).toEqual([[{ account: "0xabc", chainId: 1, walletName: "MetaMask" }]])
  })

  it("drops the continuation of a dismissed picker", async () => {
    await render()
    const then = vi.fn()
    await act(async () => latest!.connectAnother(then))
    rk.connectModalOpen = false
    await render()
    act(() => account.onChange!(connected))
    expect(then).not.toHaveBeenCalled()
  })
})
