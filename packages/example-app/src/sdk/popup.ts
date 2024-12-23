import { persisted, writable } from "svelte-persisted-store"
import { get } from "svelte/store"
import { Communicator } from "./communicator.js"
import { BrowserPopupWallet } from "./popupWallet.js"
import { joinURL } from "ufo"
import type { ConnectResponse, Dapp, DappPermissions } from "./types.js"
import { fallbackOpenPopup } from "./utils/fallback.js"
import { AztecProviderRPC } from "./walletmesh/aztec-rpc"
import { JSONRPCRequest } from "./walletmesh/aztec"
import { AztecWalletRPCMethodMap } from "./walletmesh/aztec-rpc/types.js"

const supportedWallets: BrowserWalletInfo[] = [
  {
    name: "obsidion_wallet_local",
    url: "http://localhost:5173/sign",
    icon: "https://wallet.obsidion.xyz/favicon.ico",
  },
  {
    name: "obsidion_wallet",
    url: "https://wallet.obsidion.xyz/sign",
    icon: "https://wallet.obsidion.xyz/favicon.ico",
  },
]

type BrowserWalletInfo = {
  name: string
  url: string
  icon?: string
}

type WalletSessionBase = ConnectResponse

type WalletSession = WalletSessionBase & {
  selectedAccountIndex: number | undefined
  browserWalletInfo: BrowserWalletInfo | undefined
}

export class AztecWalletConnector {
  // this should be replaced by session.
  readonly #walletSession = persisted<WalletSession | null>("wallet_session", null)
  #communicator: Communicator | undefined
  #provider: AztecProviderRPC | undefined

  constructor(walletInfo?: BrowserWalletInfo) {
    this.#walletSession.subscribe(async (session) => {
      if (typeof window === "undefined") return

      const walletInfoToUse = session?.browserWalletInfo || walletInfo

      if (walletInfoToUse) {
        console.log("Initializing with walletInfoToUse:", walletInfoToUse)
        this.initProvider(walletInfoToUse)

        if (!session?.browserWalletInfo && walletInfo) {
          this.recoverSession(walletInfo)
        }
      } else {
        console.error("No wallet or session found")
      }
    })
  }

  initProvider(walletInfo: BrowserWalletInfo) {
    const url =
      walletInfo.url ?? supportedWallets.find((w) => w.name === walletInfo.name)?.url ?? ""
    console.log("url in setCommunicator: ", url)
    if (!url) throw new Error("Wallet URL is required")

    this.#communicator = new Communicator({
      url: joinURL(url),
      fallbackOpenPopup,
    })

    const sendRequest = this.createPopupSendRequest(this.#communicator)
    this.#provider = new AztecProviderRPC(sendRequest)

    this.#communicator.forwardJSONRPCResponsesTo(this.#provider)
  }

  recoverSession(walletInfo: BrowserWalletInfo) {
    console.log("recoverSession...")

    // Retrieve the current session
    let currentSession = get(this.#walletSession)

    if (currentSession) {
      // If a session exists, update it
      currentSession.browserWalletInfo = walletInfo
      this.#walletSession.set(currentSession)
    } else {
      // If no session exists, create a new one
      const newSession: WalletSession = {
        selectedAccountIndex: undefined,
        browserWalletInfo: walletInfo,
        sessionId: "",
        approvedPermissions: {
          methods: [],
          chains: [],
          events: [],
        },
      }
      this.#walletSession.set(newSession)
    }

    console.log("walletInfo in initSession: ", walletInfo)
    console.log("communicator in initSession: ", this.#communicator)
    console.log("this.#walletSession in initSession: ", this.#walletSession)

    return { walletInfo }
  }

  async connect(
    permissions: DappPermissions,
    dapp: Dapp,
    wallet?: BrowserWalletInfo,
  ): Promise<BrowserPopupWallet[] | undefined> {
    console.log("connect...")
    // todo: check if wallet session exists
    // if not, create new wallet session, add dapp info

    let walletSession = get(this.#walletSession)
    console.log("walletSession in connect: ", walletSession)
    if (wallet && walletSession !== null) {
      console.log("wallet in connect: ", wallet)
      const session = this.recoverSession(wallet)
      console.log("session in connect: ", session)
      walletSession.browserWalletInfo = session.walletInfo
    }

    if (!walletSession) {
      throw new Error("walletSession not found")
    }

    console.log("walletSession: ", walletSession)

    if (!this.#provider) {
      throw new Error("Provider not found")
    }

    const result: ConnectResponse = await this.#provider.connect({ dapp, permissions })

    console.log("result in connect: ", result)
    const session = {
      ...walletSession,
      ...result,
    }

    this.#walletSession.set(session)

    const accounts = []
    for (const account of result.accounts ?? []) {
      accounts.push(new BrowserPopupWallet(this.#provider, account.address))
    }

    console.log("accounts in connect: ", accounts)

    return accounts
  }

  async disconnect() {
    this.#walletSession.set(null)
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

  createPopupSendRequest(communicator: Communicator) {
    return async function sendRequest(
      request: JSONRPCRequest<AztecWalletRPCMethodMap, keyof AztecWalletRPCMethodMap>,
    ): Promise<void> {
      // The Communicator expects a `Message` with a `requestId` and `data` property
      // so let's create that from the JSON-RPC request:
      const popup = await communicator.waitForPopupLoaded()
      if (!popup) {
        throw new Error("Popup not available.")
      }

      // Fire the message to popup
      const message = {
        type: "wallet_request",
        data: request,
        origin: window.location.origin,
      }
      popup.postMessage(message, communicator.url.origin)
    }
  }
}

/////////////////////////////////////////////////////////////////////
/////////////////////////////////////////////////////////////////////

//   /**
//    * Sends a raw RPC request to the user's wallet.
//    */
//   async request<M extends keyof RpcRequestMap>(
//     request: RpcRequest<M>,
//   ): Promise<ReturnType<RpcRequestMap[M]>> {
//     console.log("request: ", request)
//     const result = await this.#requestPopup(request)
//     console.log("result in request: ", result)
//     return result
//   }

//   async #requestPopup<M extends keyof RpcRequestMap>(
//     request: RpcRequest<M>,
//   ): Promise<ReturnType<RpcRequestMap[M]>> {
//     console.log("requestPopup...")

//     const walletSession = get(this.#walletSession)
//     if (!walletSession) {
//       throw new Error("Wallet session not found")
//     }

//     // increment pending requests count
//     walletSession.pendingRequestsCount++

//     // TODO: handle batch requests
//     try {
//       const rpcRequest = {
//         method: request.method,
//         params: request.params,
//       }
//       console.log("rpcRequest: ", rpcRequest)
//       // eslint-disable-next-line @typescript-eslint/no-explicit-any

//       if (!this.#communicator) {
//         console.log("this.#communicator in requestPopup: ", this.#communicator)
//         throw new Error("Communicator not found")
//       }

//       const response: any = (
//         await this.#communicator.postRequestAndWaitForResponse({
//           requestId: crypto.randomUUID(),
//           data: rpcRequest,
//         })
//       )?.data
//       console.log("response: ", response)
//       if ("error" in response) {
//         throw new Error(JSON.stringify(response.error))
//       }
//       return response.result ? response.result : "mock response"
//     } finally {
//       console.log("finally...")
//       walletSession.pendingRequestsCount--

//       const disconnectIfNoPendingRequests = () => {
//         if (this.#communicator && walletSession.pendingRequestsCount <= 0) {
//           this.#communicator.disconnect()
//         }
//       }

//       if (finalMethods.includes(request.method)) {
//         disconnectIfNoPendingRequests()
//       } else {
//         setTimeout(disconnectIfNoPendingRequests, 1000)
//       }

//       // update wallet session
//       this.#walletSession.set(walletSession)
//     }
//   }
// }

// const finalMethods: readonly (keyof RpcRequestMap)[] = [
//   "aztec_connect",
//   "aztec_addContract",
//   "aztec_addNote",
//   "aztec_execute",
// ]
