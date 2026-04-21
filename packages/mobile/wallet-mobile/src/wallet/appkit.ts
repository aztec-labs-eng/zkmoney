import "@walletconnect/react-native-compat"

import AsyncStorage from "@react-native-async-storage/async-storage"
import { CoinbaseConnector } from "@reown/appkit-coinbase-react-native"
import { EthersAdapter } from "@reown/appkit-ethers-react-native"
import { createAppKit, type Storage } from "@reown/appkit-react-native"
import { mainnet } from "viem/chains"

import { coinbaseWalletSdkStorage } from "./coinbaseWalletSdkStorage"
import { APP_METADATA, TARGET_CHAIN, WALLETCONNECT_PROJECT_ID } from "./config"
import { NETWORK } from "../config"

// ─── Reown AppKit 2.0.2 namespace patch ──────────────────────────────────────
// AppKit 2.0.2 only sends `optionalNamespaces` to the wallet via
// UniversalProvider.connect()
// (lib/module/connectors/WalletConnectConnector.js:95-99). Two problems with
// that for our flow:
//
//   1. Rainbow only renders `requiredNamespaces.chains` in its session-proposal
//      UI. With nothing required, the network row is empty and users can't
//      approve.
//   2. Rainbow refuses to approve `wallet_switchEthereumChain` for chains that
//      aren't in `requiredNamespaces`, and the WC sign-client refuses to send
//      `sendTransaction` requests on chains not in the approved session
//      namespaces. Asking Rainbow to switch from mainnet to Sepolia post-
//      connect therefore fails with `Missing or invalid. request() method:
//      wallet_switchEthereumChain`.
//
// Fix: build our own `requiredNamespaces` containing BOTH mainnet (which
// Rainbow needs as the account-default chain) AND the target chain (which is
// the chain we actually transact on). Remove this patch when Reown ships an
// official option to control namespaces.
//
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — internal subpath, no published types
import { WalletConnectConnector } from "@reown/appkit-react-native/lib/module/connectors/WalletConnectConnector"
// @ts-ignore — internal subpath, no published types
import { WcController } from "@reown/appkit-core-react-native"
import { Network } from "@obsidion/sdk"

const REQUIRED_CHAINS = [`eip155:${mainnet.id}`, `eip155:${TARGET_CHAIN.id}`]
const REQUIRED_METHODS = ["eth_sendTransaction", "personal_sign", "eth_signTypedData_v4"]
const REQUIRED_EVENTS = ["accountsChanged", "chainChanged"]

const originalConnect = (WalletConnectConnector as any).prototype.connect
;(WalletConnectConnector as any).prototype.connect = async function patchedConnect(opts: any) {
  const { namespaces, defaultNetwork } = opts ?? {}
  const eip155 = namespaces?.eip155

  // Fall back to upstream behaviour if there's no eip155 namespace at all
  // (e.g. solana-only flow) — nothing to promote in that case.
  if (!eip155) {
    return originalConnect.call(this, opts)
  }

  const requiredNamespaces = {
    eip155: {
      chains: REQUIRED_CHAINS,
      methods: REQUIRED_METHODS,
      events: REQUIRED_EVENTS,
    },
  }
  const optionalNamespaces = namespaces

  const provider: any = this.getProvider()
  const onUri = (uri: string) => WcController.setWcUri(uri)
  provider.on("display_uri", onUri)

  let session: any
  try {
    session = await provider.connect({ requiredNamespaces, optionalNamespaces })
  } finally {
    provider.off("display_uri", onUri)
  }

  // Mirror the post-connect bookkeeping from the upstream connect():
  const metadata = session?.peer?.metadata
  this.wallet = metadata
    ? {
        ...metadata,
        name: metadata.name,
        icon: metadata.icons?.[0],
        type: "walletconnect",
      }
    : { name: "Unknown Wallet", type: "walletconnect" }

  if (defaultNetwork?.caipNetworkId) {
    provider.setDefaultChain(defaultNetwork.caipNetworkId)
  }

  if (session?.sessionProperties) {
    this.properties = {
      ...session.sessionProperties,
      smartAccounts: session.sessionProperties.smartAccounts
        ? JSON.parse(session.sessionProperties.smartAccounts)
        : [],
      sessionTopic: session.topic,
    }
  }

  this.namespaces = session?.namespaces
  return session?.namespaces ?? {}
}
// ─── end patch ───────────────────────────────────────────────────────────────

const ethersAdapter = new EthersAdapter()

// WC session keys to wipe on cold start. The sign-client rehydrates stale
// sessions from storage and tries to communicate with the relay on dead
// topics, causing "No matching key" errors and broken deeplinks to MetaMask.
// By returning undefined for these keys on the first read, the sign-client
// sees no sessions to restore. New sessions created during the app lifecycle
// are persisted normally via setItem and read back correctly.
const WC_SESSION_KEY_PREFIXES = ["wc@2:client:0.3:session", "wc@2:core:0.3:pairing"]
const sessionKeysCleared = new Set<string>()

const storage: Storage = {
  getItem: async (key: string) => {
    // On cold start, suppress stale WC session/pairing data
    if (WC_SESSION_KEY_PREFIXES.some((p) => key.startsWith(p)) && !sessionKeysCleared.has(key)) {
      sessionKeysCleared.add(key)
      await AsyncStorage.removeItem(key)
      return undefined
    }
    const raw = await AsyncStorage.getItem(key)
    if (raw == null) return undefined
    try {
      return JSON.parse(raw)
    } catch {
      return raw
    }
  },
  setItem: async (key: string, value: unknown) => {
    const serialized = typeof value === "string" ? value : JSON.stringify(value)
    await AsyncStorage.setItem(key, serialized)
  },
  removeItem: async (key: string) => {
    await AsyncStorage.removeItem(key)
  },
  getKeys: async () => {
    const keys = await AsyncStorage.getAllKeys()
    return [...keys]
  },
  getEntries: async () => {
    const keys = await AsyncStorage.getAllKeys()
    const pairs = await AsyncStorage.multiGet([...keys])
    return pairs.map(([k, v]) => {
      if (v == null) return [k, ""]
      try {
        return [k, JSON.parse(v)]
      } catch {
        return [k, v]
      }
    })
  },
} as Storage

// On sandbox, skip createAppKit — empty projectId + foundry chain is unsupported.
// WC modules are still loaded; we just don't initialize an AppKit instance.
// The deposit flow skips WC on sandbox via useDepositFlow.
export const appKit =
  NETWORK !== Network.SANDBOX
    ? createAppKit({
        projectId: WALLETCONNECT_PROJECT_ID,
        metadata: APP_METADATA,
        // Mainnet is included so wallets like Rainbow that require mainnet in
        // the connect proposal's required namespaces accept the session. We
        // don't actually transact on mainnet — `defaultNetwork` keeps Sepolia
        // as the active chain, and `sendDeposit` calls `wallet_switchEthereumChain`
        // to ensure the wallet is on Sepolia before signing the L1 deposit.
        networks: [mainnet, TARGET_CHAIN],
        defaultNetwork: TARGET_CHAIN,
        adapters: [ethersAdapter],
        storage,
        // Coinbase Wallet uses its own Mobile Wallet Protocol (MWP), not WC v2.
        // Without this connector, AppKit silently routes Coinbase through the
        // generic WalletConnectConnector and the Coinbase app never shows the
        // approval popup. Required `cbwallet` URL scheme is declared in
        // ios/walletmobile/Info.plist (LSApplicationQueriesSchemes), and the
        // response deeplink is handed to handleResponse() in app/_layout.tsx.
        // See coinbaseWalletSdkStorage.ts — do not use createMMKV() here; v4 is Nitro-based
        // and the Coinbase SDK's MMKV fallback is incompatible with that API.
        extraConnectors: [new CoinbaseConnector({ storage: coinbaseWalletSdkStorage })],
        featuredWalletIds: [
          "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369", // Rainbow
          "c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96", // MetaMask
          "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0", // Trust Wallet
        ],
      })
    : null

export {
  AppKitButton,
  AppKitProvider,
  useAccount,
  useAppKit,
  useProvider,
} from "@reown/appkit-react-native"

export { AppKit as AppKitModal } from "@reown/appkit-react-native"

export { ConnectionsController } from "@reown/appkit-core-react-native"
export { CoreHelperUtil } from "@reown/appkit-core-react-native"
export { StorageUtil } from "@reown/appkit-core-react-native"
export { WcController } from "@reown/appkit-core-react-native"
