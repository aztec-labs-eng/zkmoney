/**
 * Lazy WalletConnect (Reown) EIP-1193 provider for paying a SIPA deposit from a
 * phone wallet. QR pairing is self-rendered (uqr) — the appkit modal is disabled
 * and shimmed out of the bundle (vite.config.ts).
 */
import { getConfig } from "../../config/env"

export type WcProvider = Awaited<
  ReturnType<typeof import("@walletconnect/ethereum-provider")["EthereumProvider"]["init"]>
>

let _provider: Promise<WcProvider> | null = null

/** Memoized singleton — the WC dependency tree loads on the first mobile-connect click. */
export function getWalletConnectProvider(): Promise<WcProvider> {
  _provider ??= init().catch((e) => {
    // A failed init (offline, bad project id) must not poison every later click.
    _provider = null
    throw e
  })
  return _provider
}

async function init(): Promise<WcProvider> {
  const config = getConfig()
  if (!config.walletConnectProjectId) throw new Error("WalletConnect is not configured")
  const { EthereumProvider } = await import("@walletconnect/ethereum-provider")
  return EthereumProvider.init({
    projectId: config.walletConnectProjectId,
    // Both go in REQUIRED namespaces: Rainbow renders only required chains in its
    // proposal UI and refuses requests on chains outside them (the lesson mobile's
    // appkit.ts monkey-patch paid for). Target chain first — chains[0] becomes the
    // session's active chain, so connecting lands on the right network.
    chains: [...new Set([config.l1ChainId, 1])] as [number, ...number[]],
    // Non-signing reads (receipt polling) go to this RPC instead of Reown's default.
    rpcMap: { [config.l1ChainId]: config.l1RpcUrl },
    showQrModal: false,
    metadata: {
      name: "zk.money",
      description: "Private payments on Aztec",
      url: window.location.origin,
      icons: [],
    },
  })
}
