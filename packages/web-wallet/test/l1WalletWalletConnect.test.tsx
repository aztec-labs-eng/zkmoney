import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"

const ACCOUNT = "0x00000000000000000000000000000000000000aa"

/** Fake EthereumProvider: listener map + a connect() held open until approve(). */
function makeFakeProvider() {
  const listeners = new Map<string, Set<(...a: unknown[]) => void>>()
  const emit = (ev: string, ...a: unknown[]) => listeners.get(ev)?.forEach((h) => h(...a))
  let approve!: () => void
  const approval = new Promise<void>((r) => (approve = r))
  const provider = {
    accounts: [ACCOUNT],
    chainId: 11155111,
    session: undefined as object | undefined,
    on: (ev: string, h: (...a: unknown[]) => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set())
      listeners.get(ev)!.add(h)
    },
    removeListener: (ev: string, h: (...a: unknown[]) => void) => listeners.get(ev)?.delete(h),
    emit,
    connect: vi.fn(() => {
      emit("display_uri", "wc:abc@2?relay-protocol=irn")
      return approval.then(() => {
        provider.session = {}
      })
    }),
    disconnect: vi.fn(async () => emit("disconnect")),
    signer: { abortPairingAttempt: vi.fn() },
    // The real WC provider answers eth_chainId with a DECIMAL number (injected wallets use hex).
    request: vi.fn(async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return [ACCOUNT]
      if (method === "eth_chainId") return 11155111
      throw new Error(`unexpected ${method}`)
    }),
    approve,
  }
  return provider
}

let fake: ReturnType<typeof makeFakeProvider>
vi.mock("../src/features/deposit/walletConnect", () => ({
  getWalletConnectProvider: () => Promise.resolve(fake),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))

const { useL1Wallet } = await import("../src/features/deposit/l1Wallet")
type L1WalletState = ReturnType<typeof useL1Wallet>

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let state: L1WalletState
function Probe() {
  state = useL1Wallet({ expectedChainId: 11155111 })
  return null
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)))

describe("useL1Wallet — WalletConnect session", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    fake = makeFakeProvider()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(<Probe />))
  })

  afterEach(async () => {
    // Ends any live session so module-level provider state can't leak across tests.
    if (state.kind === "walletconnect") {
      await act(async () => state.disconnectMobile())
    }
    await act(async () => root.unmount())
    container.remove()
  })

  // NOT returned from the helper: an async function adopts a returned promise, and this one stays
  // pending until fake.approve() — returning it would deadlock the caller's await.
  let pending!: Promise<void>
  const connect = () =>
    act(async () => {
      pending = state.connectMobile()
      await new Promise((r) => setTimeout(r, 0))
    })

  it("pairing surfaces the URI, then adopts the session's accounts and chain", async () => {
    expect(state.account).toBeNull()
    await connect()

    // QR phase: URI up, nothing adopted yet.
    expect(state.wcUri).toBe("wc:abc@2?relay-protocol=irn")
    expect(state.kind).toBe("injected")
    expect(state.account).toBeNull()

    await act(async () => {
      fake.approve()
      await pending
    })
    await settle()

    expect(state.wcUri).toBeNull()
    expect(state.kind).toBe("walletconnect")
    expect(state.account).toBe(ACCOUNT)
    // Pins the decimal eth_chainId coercion: the post-connect re-read must not hex-parse 11155111.
    expect(state.chainId).toBe(11155111)
    expect(state.wrongChain).toBe(false)
  })

  it("a session disconnect (either side) resets to the injected state", async () => {
    await connect()
    await act(async () => {
      fake.approve()
      await pending
    })
    await settle()
    expect(state.account).toBe(ACCOUNT)

    await act(async () => {
      fake.emit("disconnect")
    })
    await settle()

    expect(state.account).toBeNull()
    expect(state.kind).toBe("injected")
    expect(state.chainId).toBeNull()
  })

  it("cancel hides the QR and silences the eventual rejection", async () => {
    await connect()
    expect(state.wcUri).not.toBeNull()

    await act(async () => state.cancelMobile())
    expect(state.wcUri).toBeNull()
    expect(state.connecting).toBe(false)
    expect(fake.signer.abortPairingAttempt).toHaveBeenCalled()

    const { showReportableError } = await import("../src/errors/errorModal")
    expect(showReportableError).not.toHaveBeenCalled()
  })
})
