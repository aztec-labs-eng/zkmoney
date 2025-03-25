import Core from "@walletconnect/core"
import { rpcResult, RpcService } from "../rpc/RpcService"
import { Web3Wallet, Web3WalletTypes } from "@walletconnect/web3wallet"
import { buildApprovedNamespaces, getSdkError } from "@walletconnect/utils"
import { getWalletURL } from "src/utils"
import { AccountStorage } from "./storages"
import { ExtraParams, KernelAccountWalletWithKey, ExtraSimulateTxParams } from ".."
import { PXEService } from "@aztec/pxe/client/lazy"

const APP_NAME = "Obsidion Wallet"

const CAIP_PREFIX = "aztec"
const AZTEC_CHAIN_ID = "1"
export const CAIP = {
  chain() {
    return `${CAIP_PREFIX}:${AZTEC_CHAIN_ID}`
  },
  address(address: string) {
    return `${CAIP_PREFIX}:${AZTEC_CHAIN_ID}:${address.toLowerCase()}`
  },
}
const CHAIN_ID = CAIP.chain()

export class WCService {
  constructor(
    private readonly rpcService: RpcService,
    private readonly pxe?: PXEService,
    private readonly kernelAccount?: KernelAccountWalletWithKey,
  ) {
    this.getWeb3Wallet()
  }

  // TODO: shouldnt be any
  async getSessions(): Promise<any[]> {
    const web3wallet = await this.getWeb3Wallet()
    return Object.values(web3wallet.getActiveSessions())
  }

  async disconnect({ topic }: { topic: string }) {
    const web3wallet = await this.getWeb3Wallet()
    await web3wallet.disconnectSession({
      topic,
      reason: getSdkError("USER_DISCONNECTED"),
    })
  }

  async disconnectIfPreviouslyConnected(newProposal: Web3WalletTypes.SessionProposal) {
    const sessions = await this.getSessions()
    const fields = ["name", "url"] as const
    await Promise.all(
      sessions.map(async (session) => {
        const isSame = fields.every(
          (field) => session.peer.metadata[field] === newProposal.params.proposer.metadata[field],
        )
        if (!isSame) {
          return
        }
        await this.disconnect(session)
      }),
    )
  }

  async pair(options: { uri: string }) {
    const web3wallet = await this.getWeb3Wallet()
    return await web3wallet.pair(options)
  }

  getWeb3Wallet = lazyValue(async () => {
    const core = new Core({
      projectId: "58d3631f5a6e43910a8f89968ba1fb81",
    })

    const web3wallet = await Web3Wallet.init({
      core,
      metadata: {
        name: APP_NAME,
        description: `The official ${APP_NAME} for Aztec Network`,
        url: getWalletURL(),
        icons: [],
      },
    })

    web3wallet.on("session_proposal", async (proposal: any) => {
      const handleSessionProposal = async () => {
        console.log("session_proposal", proposal)
        const account = AccountStorage.getCurrentAccount()?.completeAddress
        try {
          const namespaces = buildApprovedNamespaces({
            proposal: proposal.params,
            supportedNamespaces: {
              aztec: {
                chains: [CHAIN_ID],
                methods: ["aztec_accounts", "aztec_call"],
                events: this.rpcService.supportedEvents,
                accounts: [account ? CAIP.address(account) : ""],
              },
            },
          })

          await this.disconnectIfPreviouslyConnected(proposal)

          console.log("approving session...")
          await web3wallet.approveSession({
            id: proposal.id,
            namespaces,
          })
          console.log("session approved...")
        } catch (error) {
          console.log("error: ", error)
          await web3wallet.rejectSession({
            id: proposal.id,
            reason: getSdkError("USER_REJECTED"),
          })
        }
      }

      try {
        await handleSessionProposal()
      } finally {
      }
    })

    web3wallet.on("session_request", async (request: any) => {
      const handleSessionRequest = async () => {
        console.log(
          "session_request",
          request.id,
          request.params.request.method,
          request.params.request.params,
          request,
        )
        const method = request.params.request.method
        const params = request.params.request.params

        console.log("method: ", method)
        console.log("params: ", params)

        try {
          let extraParams: ExtraParams | null = null
          if (method == "aztec_call") {
            extraParams = {
              account: this.kernelAccount,
              pxe: this.pxe,
            } as ExtraSimulateTxParams
          }

          if (!extraParams) {
            throw new Error("extraParams is null")
          }

          console.log("extraParams: ", extraParams)

          const methodResult = await this.rpcService.executeMethod(method, params, extraParams)
          const result = rpcResult({ id: request.id }, methodResult)

          await web3wallet.respondSessionRequest(wcResponse(request, result))
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } catch (error: any) {
          await web3wallet.respondSessionRequest(
            wcResponse(request, {
              id: request.id,
              jsonrpc: "2.0",
              error: {
                code: -32000,
                message: String(error?.message),
              },
            }),
          )
          return
        }
      }

      try {
        await handleSessionRequest()
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } catch (error: any) {
        // Sui.toast.error(String(error?.message))
        throw error
      }
    })

    web3wallet.on("session_request_expire", async (request: any) => {
      console.log("session_request_expire", request)
    })

    this.rpcService.onEvent(async (event) => {
      const sessions = await this.getSessions()
      sessions.forEach((session) => {
        web3wallet.emitSessionEvent({
          topic: session.topic,
          chainId: CHAIN_ID,
          event,
        })
      })
    })

    this.rpcService.onEvent(async (event) => {
      const { CompleteAddress } = await import("@aztec/aztec.js")
      if (event.name !== "accountsChanged") {
        return
      }
      const sessions = await this.getSessions()
      const completeAddresses = await Promise.all(
        event.data.map((address) => CompleteAddress.fromString(address)),
      )
      sessions.forEach(async (session) => {
        await web3wallet.updateSession({
          topic: session.topic,
          namespaces: {
            ...session.namespaces,
            aztec: {
              ...session.namespaces.aztec!,
              accounts: Promise.all(
                completeAddresses.map((ca) => CAIP.address(ca.address.toString())),
              ),
            },
          },
        })
      })
    })

    return web3wallet
  })
}

export function wcResponse<T>(request: { topic: string }, response: T) {
  return {
    topic: request.topic,
    response: response as T & {
      id: number // WC requires this
    },
  }
}

export function lazyValue<T>(fn: () => T): () => T {
  let value: T
  let initialized = false
  return () => {
    if (!initialized) {
      initialized = true
      value = fn()
    }
    return value
  }
}
