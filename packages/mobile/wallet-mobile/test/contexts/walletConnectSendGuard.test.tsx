/**
 * sendL1Transaction double-tap guard: a second tap while the signature is still
 * pending must not reach the wallet a second time.
 */
import React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { foundry } from "viem/chains"
import type { Address, Hash, Hex } from "viem"

const TOKEN = "0x1111111111111111111111111111111111111111" as Address
const ACCOUNT = "0x2222222222222222222222222222222222222222" as Address
const TO = "0x3333333333333333333333333333333333333333" as Address
const DATA = "0xdeadbeef" as Hex
const OTHER_DATA = "0xfeedface" as Hex
const HASH = "0x4444444444444444444444444444444444444444444444444444444444444444" as Hash

const sendCalls: unknown[] = []
const pendingSends: ((hash: Hash) => void)[] = []

const walletProvider = {
  request: async ({ method, params }: { method: string; params?: unknown }) => {
    switch (method) {
      case "eth_chainId":
        return `0x${foundry.id.toString(16)}`
      case "eth_accounts":
      case "eth_requestAccounts":
        return [ACCOUNT]
      case "eth_sendTransaction":
        sendCalls.push(params)
        return new Promise<Hash>((resolve) => pendingSends.push(resolve))
      default:
        throw new Error(`unexpected RPC method ${method}`)
    }
  },
}

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>()
  return {
    ...actual,
    // The receipt watcher would otherwise poll a real RPC once a hash lands.
    createPublicClient: () => ({
      waitForTransactionReceipt: () => new Promise(() => {}),
      readContract: async () => 0n,
    }),
  }
})

vi.mock("valtio", () => ({
  useSnapshot: () => ({ isConnected: false, activeNamespace: null, connections: new Map() }),
}))

vi.mock("../../src/wallet/appkit", () => ({
  appKit: { connect: vi.fn(), disconnect: vi.fn() },
  ConnectionsController: { state: {} },
  CoreHelperUtil: { openLink: vi.fn(), formatNativeUrl: () => ({ redirect: "" }) },
  StorageUtil: {
    getWalletConnectDeepLink: async () => null,
    setWalletConnectDeepLink: vi.fn(),
  },
  WcController: { subscribeKey: () => () => {} },
  useAppKit: () => ({ open: vi.fn() }),
  useProvider: () => ({ provider: walletProvider }),
}))

vi.mock("../../src/wallet/config", () => ({
  getL1FactoryAddress: async () => TOKEN,
  getL1PortalAddress: async () => TOKEN,
  getL1TokenAddress: async () => TOKEN,
  L1_RPC_URL: "http://localhost:8545",
  TARGET_CHAIN: foundry,
  TOKEN_DECIMALS: 6,
}))

vi.mock("@obsidion/front-core", () => ({
  useAccountContext: () => ({ obsidionAccount: null, getSecretKey: async () => null }),
  useAztecContext: () => ({ rollupAddress: null }),
}))

vi.mock("../../src/config", () => ({ NETWORK: "sandbox" }))
vi.mock("@obsidion/sdk", () => ({ Network: { SANDBOX: "sandbox" } }))

import { WalletConnectProvider, useWalletConnect } from "../../src/contexts/WalletConnectContext"

type Ctx = ReturnType<typeof useWalletConnect>

function Probe({ onCtx }: { onCtx: (ctx: Ctx) => void }) {
  onCtx(useWalletConnect())
  return null
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe("sendL1Transaction re-entry guard", () => {
  beforeEach(() => {
    sendCalls.length = 0
    pendingSends.length = 0
  })

  it("shares one send across a double tap, then allows a different send", async () => {
    let ctx!: Ctx
    await act(async () => {
      render(
        <WalletConnectProvider>
          <Probe onCtx={(c) => (ctx = c)} />
        </WalletConnectProvider>,
      )
    })

    let first!: Promise<Hash>
    let second!: Promise<Hash>
    act(() => {
      first = ctx.sendL1Transaction(TO, DATA, "10")
      second = ctx.sendL1Transaction(TO, DATA, "10")
    })
    await flush()

    expect(sendCalls.length).toBe(1)

    pendingSends[0]!(HASH)
    await flush()
    expect(await first).toBe(HASH)
    expect(await second).toBe(HASH)

    // Same calldata again once the first settled: a ref left set would hand back the stale hash and
    // dead-button that exact amount for the rest of the session.
    let retry!: Promise<Hash>
    act(() => {
      retry = ctx.sendL1Transaction(TO, DATA, "10")
    })
    await flush()
    expect(sendCalls.length).toBe(2)

    pendingSends[1]!(HASH)
    await flush()
    expect(await retry).toBe(HASH)

    let third!: Promise<Hash>
    act(() => {
      third = ctx.sendL1Transaction(TO, OTHER_DATA, "25")
    })
    await flush()
    expect(sendCalls.length).toBe(3)

    pendingSends[2]!(HASH)
    await flush()
    expect(await third).toBe(HASH)
  })
})
