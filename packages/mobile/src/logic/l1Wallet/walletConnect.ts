import UniversalProvider from "@walletconnect/universal-provider"
import * as Application from "expo-application"
import { Linking } from "react-native"
import { WALLETS } from "./wallets"
import type { WalletProvider } from "./walletRequest"

/** The mobile app's WalletConnect project. Its dashboard allows each variant's bundle id. */
const PROJECT_ID = "5c279a09a046c07de82ed3b5f1379704"

/** Ethereum and Sepolia: the networks a deposit leaves from. */
const CHAINS = ["eip155:1", "eip155:11155111"]
const METHODS = [
  "eth_sendTransaction",
  "personal_sign",
  "eth_signTypedData_v4",
  "wallet_switchEthereumChain",
]

/** The wallet a session is with: its account, its name, and the link that opens it. */
export interface Connected {
  address: string
  /** The picker's name for it, such as MetaMask for "MetaMask Wallet". */
  name: string
  /** Opens the wallet app, for a request it must approve. */
  open?: string
}

let provider: Promise<UniversalProvider> | undefined
let connected: Connected | undefined
/** The wallet the pairing in progress opens: the one the user tapped last. */
let pairWith: ((uri: string) => string) | undefined
const listeners = new Set<() => void>()

function update(p: UniversalProvider) {
  const account = p.session?.namespaces.eip155?.accounts[0]
  const peer = p.session?.peer.metadata
  connected =
    account && peer
      ? {
          address: account.split(":")[2] ?? "",
          name: WALLETS.find((w) => peer.name.startsWith(w.name))?.name ?? peer.name,
          open: peer.redirect?.native,
        }
      : undefined
  for (const listener of listeners) listener()
}

/** The one WalletConnect provider, with the session it restored. */
export function walletConnect(): Promise<UniversalProvider> {
  provider ??= UniversalProvider.init({
    projectId: PROJECT_ID,
    metadata: {
      name: "zk.money",
      description: "Private payments on Ethereum",
      url: "https://zk.money",
      icons: ["https://zk.money/favicon.png"],
      redirect: { native: `${Application.applicationId}://` },
    },
  }).then((p) => {
    p.on("session_delete", () => update(p))
    p.on("session_update", () => update(p))
    p.on("accountsChanged", () => update(p))
    // One handler, so a pairing the user left can never open its wallet for the next one.
    p.on("display_uri", (uri: string) => pairWith && void Linking.openURL(pairWith(uri)))
    update(p)
    return p
  })
  return provider
}

export const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const current = () => connected

/** Pairs with a wallet: `link` turns the pairing URI into the link that opens that wallet. */
export async function connect(link: (uri: string) => string): Promise<void> {
  const p = await walletConnect()
  p.abortPairingAttempt()
  if (p.session) await p.disconnect()
  pairWith = link
  try {
    await p.connect({
      optionalNamespaces: {
        eip155: { chains: CHAINS, methods: METHODS, events: ["chainChanged", "accountsChanged"] },
      },
    })
  } finally {
    if (pairWith === link) pairWith = undefined
    update(p)
  }
}

/** Stops waiting on a pairing the user left. */
export async function cancelConnect(): Promise<void> {
  pairWith = undefined
  ;(await walletConnect()).abortPairingAttempt()
}

export async function disconnect(): Promise<void> {
  const p = await walletConnect()
  if (p.session) await p.disconnect()
  update(p)
}

/**
 * The connected wallet as the page asks it: the chain is the session's to pick, so a switch to an
 * approved chain needs no trip to the wallet, and a request the wallet must approve opens it.
 */
export async function sessionProvider(): Promise<WalletProvider | undefined> {
  const p = await walletConnect()
  if (!p.session) return undefined
  return {
    async request({ method, params }) {
      if (method === "eth_chainId") {
        const chain = Number(await p.request<number | string>({ method }))
        return `0x${chain.toString(16)}`
      }
      if (method === "wallet_switchEthereumChain") {
        const [{ chainId }] = params as [{ chainId: string }]
        const chain = `eip155:${Number(chainId)}`
        const approved = p.session?.namespaces.eip155?.accounts.some((a) =>
          a.startsWith(`${chain}:`),
        )
        if (approved) {
          p.setDefaultChain(chain)
          return null
        }
      }
      const reply = p.request({ method, params: params as unknown[] })
      if (METHODS.includes(method) && connected?.open) void Linking.openURL(connected.open)
      return reply
    },
  }
}
