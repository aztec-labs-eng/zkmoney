/**
 * The wallet picker's WalletConnect wallets pair through RainbowKit's shared clients: the QR
 * modal's, and one for every other wallet. Each client opens a WalletConnect Core on its storage
 * prefix, and a second client on a prefix shares that Core and stacks its listeners on it again.
 */
import { createRequire } from "node:module"
import { describe, expect, it, vi } from "vitest"
import type { WebWalletConfig } from "../../src/config/env"
import { wagmiConfig } from "../../src/session/wagmi"

type ProviderInit = (options: { customStoragePrefix?: string }) => Promise<unknown>

// wagmi's WalletConnect connector imports the provider itself, so the stub goes on the class that
// import resolves to, as wagmi resolves it.
const fromWallet = createRequire(import.meta.url)
const fromConnectors = createRequire(
  createRequire(fromWallet.resolve("wagmi")).resolve("@wagmi/connectors"),
)
const { EthereumProvider } = fromConnectors("@walletconnect/ethereum-provider") as {
  EthereumProvider: { init: ProviderInit }
}

describe("wagmiConfig WalletConnect clients", () => {
  it("pairs Rabby's app on the client the stock wallets share", async () => {
    vi.spyOn(EthereumProvider, "init").mockImplementation(async ({ customStoragePrefix }) => ({
      customStoragePrefix,
      on: () => {},
      events: { setMaxListeners: () => {} },
    }))
    const config = wagmiConfig({
      l1ChainId: 1,
      l1RpcUrl: "http://127.0.0.1:8545",
      features: {},
    } as unknown as WebWalletConfig)
    const providers = new Map(
      await Promise.all(
        config.connectors
          .filter((connector) => connector.type === "walletConnect")
          .map(async (connector) => {
            const { rkDetails } = connector as unknown as {
              rkDetails: { id: string; isWalletConnectModalConnector?: boolean }
            }
            const key = rkDetails.isWalletConnectModalConnector
              ? "walletConnect modal"
              : rkDetails.id
            return [key, await connector.getProvider()] as const
          }),
      ),
    )
    const clients = [...new Set(providers.values())] as Array<{ customStoragePrefix: string }>
    expect(clients.map((client) => client.customStoragePrefix).sort()).toEqual([
      "clientOne",
      "clientTwo",
    ])
    expect(providers.get("rabby")).toBe(providers.get("ledger"))
  })
})
