/**
 * A WalletConnect teardown answers seconds after the tap, by which time the user may have paired
 * again. wagmi's disconnect action would write back a connections map snapshotted before the await
 * and drop that fresh session, leaving the phone paired and the app on "Connect your wallet".
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  const UID = "walletconnect-uid"
  let settle: () => void = () => {}
  const teardown = new Promise<void>((resolve) => (settle = resolve))
  const connector = {
    uid: UID,
    name: "WalletConnect",
    getProvider: async () => ({ request: async () => undefined }),
    disconnect: () => teardown,
    emitter: { on: vi.fn(), off: vi.fn() },
  }
  const config = {
    state: {
      connections: new Map<string, unknown>(),
      current: null as string | null,
      status: "connected",
    },
    setState(next: unknown) {
      config.state = typeof next === "function" ? next(config.state) : { ...config.state, ...next }
    },
    _internal: { events: { change: () => {}, disconnect: () => {}, connect: () => {} } },
  }
  return { UID, connector, config, settleTeardown: () => settle() }
})

vi.mock("wagmi/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wagmi/actions")>()),
  getAccount: () => ({ connector: h.connector, chainId: 11155111, addresses: [] }),
}))
vi.mock("../src/features/deposit/wagmi", () => ({ wagmiConfig: () => h.config }))
vi.mock("wagmi", () => ({
  useAccount: () => ({ addresses: [], chainId: 11155111, connector: h.connector }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
}))
vi.mock("@rainbow-me/rainbowkit", () => ({
  useConnectModal: () => ({ openConnectModal: vi.fn() }),
  useAccountModal: () => ({ openAccountModal: vi.fn() }),
}))

const { useL1Wallet } = await import("../src/features/deposit/l1Wallet")

let container: HTMLDivElement
let root: Root
let disconnect: () => void

function Probe() {
  disconnect = useL1Wallet().disconnect
  return null
}

/** The state wagmi's connect action leaves behind once the user pairs again. */
function reconnect() {
  h.config.setState({
    connections: new Map([[h.UID, { accounts: [], chainId: 11155111, connector: h.connector }]]),
    current: h.UID,
    status: "connected",
  })
}

describe("useL1Wallet().disconnect racing a reconnect", () => {
  beforeEach(() => {
    h.config.state = { connections: new Map([[h.UID, {}]]), current: h.UID, status: "connected" }
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<Probe />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it("leaves the reconnected session alone when the wallet answers late", async () => {
    act(() => disconnect())
    expect(h.config.state.status).toBe("disconnected")

    reconnect()
    h.settleTeardown()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(h.config.state.status).toBe("connected")
    expect(h.config.state.current).toBe(h.UID)
    expect(h.config.state.connections.size).toBe(1)
    // Listener bookkeeping is ours to do now, and it has to happen before the wallet answers.
    expect(h.connector.emitter.off).toHaveBeenCalledWith("change", expect.any(Function))
    expect(h.connector.emitter.off).toHaveBeenCalledWith("disconnect", expect.any(Function))
    expect(h.connector.emitter.on).toHaveBeenCalledWith("connect", expect.any(Function))
  })
})
