import { persisted } from "svelte-persisted-store"
import { get } from "svelte/store"
import { Communicator } from "./Communicator.js"
import { BrowserPopupWallet } from "./exports/popupAccount.js"
import { joinURL } from "ufo"
import type {
  ChainAccount,
  ConnectResponse,
  Dapp,
  DappPermissions,
  RpcRequest,
  RpcRequestMap,
  TypedEip1193Provider,
} from "./types.js"
import { PXE } from "@aztec/circuit-types"
import { fallbackOpenPopup } from "./fallback.js"

const supportedWallets: Dapp[] = [
  {
    name: "obsidion_wallet_local",
    url: "http://localhost:5173/sign",
  },
  {
    name: "obsidion_wallet",
    url: "https://wallet.obsidion.xyz/sign",
  },
]

type BrowserWallet = Dapp

type WalletSessionBase = ConnectResponse

type WalletSession = WalletSessionBase & {
  selectedAccountIndex: number | undefined
  browserWallet: BrowserWallet | undefined
  communicator: Communicator | undefined
  pendingRequestsCount: number
}

export class AztecWalletConnector implements TypedEip1193Provider {
  readonly #pxe: PXE

  // this should be replaced by session.
  readonly #walletSession = persisted<WalletSession | null>("connected_session", null)

  constructor(wallet?: BrowserWallet) {
    // fake instance
    this.#pxe = {} as PXE

    this.#walletSession.subscribe(async (session) => {
      if (typeof window === "undefined") return
      if (session && session.browserWallet) {
        this.setWallet(session.browserWallet)
      } else if (wallet) {
        this.setWallet(wallet)
      }
    })
  }

  setWallet(wallet: BrowserWallet) {
    const url = wallet.url ?? supportedWallets.find((w) => w.name === wallet.name)?.url ?? ""
    if (!url) {
      throw new Error("Wallet URL is required")
    }
    const communicator = new Communicator({
      url: joinURL(url),
      fallbackOpenPopup,
    })

    this.#walletSession.update((session) => {
      if (session) {
        session.browserWallet = wallet
        session.communicator = communicator
      }
      return session
    })

    return { wallet, communicator }
  }

  getCurrentWallet(): BrowserPopupWallet | undefined {
    // return get(this.#account)
    return
  }

  getWallets(): BrowserPopupWallet[] | undefined {
    // const account = get(this.#account)
    // return account ? [account] : undefined
    return
  }

  changeAccount(index: number) {
    // this.#walletSession.subscribe((session) => {
    //   if (session) {
    //     session.accounts[index] = session.accounts[index]
    //   }
    // })
  }

  async connect(
    permissions: DappPermissions,
    wallet?: BrowserWallet,
  ): Promise<BrowserPopupWallet[] | undefined> {
    // todo: check if wallet session exists
    // if not, create new wallet session, add dapp info

    let walletSession = get(this.#walletSession)
    if (wallet && walletSession !== null) {
      const ret = this.setWallet(wallet)
      walletSession.browserWallet = ret.wallet
      walletSession.communicator = ret.communicator
    }

    if (!walletSession?.browserWallet) {
      throw new Error("Wallet not found")
    }

    const result: ConnectResponse = await this.request({
      method: "aztec_connect",
      params: [walletSession.browserWallet, permissions],
    })

    console.log("result in connect: ", result)
    const session = {
      ...walletSession,
      ...result,
    }

    this.#walletSession.set(session)

    const accounts = result.accounts?.map(
      (account) => new BrowserPopupWallet(this, this.#pxe, account.address),
    )

    return accounts
  }

  async disconnect() {
    this.#walletSession.set(null)
  }

  /**
   * Sends a raw RPC request to the user's wallet.
   */
  async request<M extends keyof RpcRequestMap>(
    request: RpcRequest<M>,
  ): Promise<ReturnType<RpcRequestMap[M]>> {
    console.log("request: ", request)
    const result = await this.#requestPopup(request)
    console.log("result in request: ", result)
    return result
  }

  async #requestPopup<M extends keyof RpcRequestMap>(
    request: RpcRequest<M>,
  ): Promise<ReturnType<RpcRequestMap[M]>> {
    console.log("requestPopup...")

    const walletSession = get(this.#walletSession)
    if (!walletSession) {
      throw new Error("Wallet session not found")
    }

    // increment pending requests count
    walletSession.pendingRequestsCount++

    // TODO: handle batch requests
    try {
      const rpcRequest = {
        id: crypto.randomUUID(),
        jsonrpc: "2.0",
        method: request.method,
        params: request.params,
      }
      console.log("rpcRequest: ", rpcRequest)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any

      if (!walletSession.communicator) {
        throw new Error("Communicator not found")
      }

      const response: any = (
        await walletSession.communicator.postRequestAndWaitForResponse({
          requestId: crypto.randomUUID(),
          data: rpcRequest,
        })
      )?.data
      console.log("response: ", response)
      if ("error" in response) {
        throw new Error(JSON.stringify(response.error))
      }
      return response.result ? response.result : "mock response"
    } finally {
      console.log("finally...")
      walletSession.pendingRequestsCount--

      const disconnectIfNoPendingRequests = () => {
        if (walletSession.pendingRequestsCount <= 0) {
          walletSession.communicator?.disconnect()
        }
      }

      if (finalMethods.includes(request.method)) {
        disconnectIfNoPendingRequests()
      } else {
        setTimeout(disconnectIfNoPendingRequests, 1000)
      }

      // update wallet session
      this.#walletSession.set(walletSession)
    }
  }
}

const finalMethods: readonly (keyof RpcRequestMap)[] = [
  "aztec_connect",
  "aztec_addContract",
  "aztec_addNote",
  "aztec_execute",
]
