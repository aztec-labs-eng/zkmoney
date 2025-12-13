import { useEffect, useState } from "react"

import {
  AccountStorage,
  NetworkStorage,
  RpcQueueRequest,
  ExtraSimulateTxParams,
  ExtraParams,
  ObsidionRpcService,
} from "src/backend"
import {
  TESTNET_TIMEOUT,
  ObsidionAccountWithSecretKey,
  ObsidionWallet,
  AUTH_TYPE,
  ObsidionAuthenticatorService,
  TokenService,
} from "@obsidion/sdk"
import { useAztecContext } from "src/contexts"
import { isDefined } from "src/utils"
import { assert } from "ts-essentials"
import { BridgeInterface } from "@obsidion/bridge"
import { LoadAssetsOptions } from "./useAsset"
import { BaseAccount } from "@aztec/aztec.js/account"
import { CompleteAddress } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import { PXE } from "@aztec/pxe/server"

export type UseAuthenticator = () => {
  showUnlockModal: boolean
  authenticatorService: ObsidionAuthenticatorService | undefined
  getAuthenticatorService: (
    authType: AUTH_TYPE,
    obsidionWallet: ObsidionWallet,
    obsidionDeployer?: BaseAccount,
  ) => Promise<ObsidionAuthenticatorService | undefined>
}

export type UseCommunicator = (params: {
  account?: ObsidionAccountWithSecretKey | undefined
  accountExists?: boolean | undefined
  tokenService?: TokenService | null
  switchAccount?: (index: number) => Promise<void>
  loadAssets?: (options: LoadAssetsOptions) => Promise<void>
}) => {
  obsidionRpcService: ObsidionRpcService | null
  loadBridge: (obsidionRpcService?: ObsidionRpcService) => Promise<void>
  getConnectionForRequest: (requestId: string) => string | undefined
  handleSendResponseToHost: (
    connectionString: string,
    requestId: string,
    result: any,
    _bridge?: BridgeInterface,
  ) => Promise<boolean>
  getBridge: (connectionString: string) => BridgeInterface | undefined
}

export const useAccount = (
  useAuthenticator: UseAuthenticator,
  useCommunicator: UseCommunicator,
) => {
  // states
  const [accountExists, setAccountExists] = useState<boolean | undefined>(undefined)
  const [obsidionAccount, setObsidionAccount] = useState<ObsidionAccountWithSecretKey | undefined>()

  // hooks
  const { obsidionWallet } = useAztecContext()
  const { showUnlockModal, authenticatorService, getAuthenticatorService } = useAuthenticator()

  useEffect(() => {
    const _getAccountContract = async () => {
      const accountExists = (await AccountStorage.get().getTotalAccountLen()) > 0 ? true : false
      setAccountExists(accountExists)

      if (
        obsidionWallet &&
        authenticatorService &&
        obsidionAccount === undefined &&
        accountExists &&
        !showUnlockModal
      ) {
        const recoveredObsidionAccount = await getAccountContract()
        if (!isDefined(recoveredObsidionAccount, "obsidionAccount")) return
        setObsidionAccount(recoveredObsidionAccount)
      }
    }

    _getAccountContract()
  }, [obsidionWallet, obsidionAccount, showUnlockModal, authenticatorService])

  const getAccountContract = async (authService?: ObsidionAuthenticatorService) => {
    console.log("getAccountContract...")
    const currentAccount = await AccountStorage.get().getCurrentAccount()

    console.log("currentAccount completeAddress: ", currentAccount?.completeAddress)

    authService = authService || authenticatorService

    if (
      !isDefined(currentAccount, "currentAccount") ||
      !isDefined(obsidionWallet, "obsidionWallet") ||
      !isDefined(authService, "authenticatorService")
    ) {
      return
    }

    const authenticator = await authService.getAuthenticator()
    if (!isDefined(authenticator, "authenticator not found")) return

    if (authenticator.getAuthType() !== currentAccount.signKeyConfig.type) {
      console.log("authenticator authType does not match currentAccount authType")
      return
    }

    try {
      const secretKey = await authService.getSecretKey()
      console.log("secretKey in getAccountContract: ", secretKey?.toString())
      if (!isDefined(secretKey, "secretKey")) return

      const salt = await authenticator.getSalt()
      console.log("salt in getAccountContract: ", salt.toString())
      const obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
        secretKey,
        authenticator,
        salt,
        {
          completeAddress: await CompleteAddress.fromString(currentAccount.completeAddress),
          register: true,
        },
      )
      console.log(
        "obsidionAccount in getAccountContract: ",
        obsidionAccount?.getAddress().toString(),
      )

      return obsidionAccount
    } catch (error) {
      console.error("Failed to get obsidion account: ", error)
      return
    }
  }

  const switchAccount = async (_index: number): Promise<void> => {
    console.log("switchAccount...")

    const currentIndex = await AccountStorage.get().getCurrentIndex()

    if (currentIndex === undefined || currentIndex === _index) {
      console.log("currentIndex is undefined or the same as _index")
      return
    }

    // this change should come first. otherwise, the secret key will be different in the following processes
    await AccountStorage.get().setCurrentIndex(_index)
    // Add a small delay to ensure storage is updated
    await new Promise((resolve) => setTimeout(resolve, 100))

    const currentAccount = await AccountStorage.get().getCurrentAccount()
    console.log("currentAccount in switchAccount: ", currentAccount?.name)

    assert(currentAccount, "currentAccount not found")
    assert(obsidionWallet, "obsidionWallet not found")

    const authenticatorService = await getAuthenticatorService(
      currentAccount.signKeyConfig.type,
      obsidionWallet,
    )

    if (!isDefined(authenticatorService, "authenticatorService")) return

    authenticatorService.clearAuthenticator()

    const newObsidionAccount = await getAccountContract(authenticatorService)
    if (!isDefined(newObsidionAccount, "newObsidionAccount")) return
    setObsidionAccount(newObsidionAccount)
  }

  const createAccount = async (
    isImport: boolean,
    authType: AUTH_TYPE,
    updateStatus: (status: string) => void,
    accountName?: string,
  ): Promise<ObsidionAccountWithSecretKey> => {
    updateStatus(
      `${isImport ? "Recovering" : "Creating"} ${
        authType === AUTH_TYPE.DEV ? "signer" : "passkey"
      }...`,
    )

    console.log("createAccount...")
    const latestIndex = await AccountStorage.get().getTotalAccountLen()
    console.log("latestIndex in createAccount: ", latestIndex)

    if (!accountName) {
      accountName = latestIndex === 0 ? "Account 1" : "Account " + (latestIndex + 1)
    }

    assert(obsidionWallet, "wallet not found")
    const authenticatorService = await getAuthenticatorService(authType, obsidionWallet)
    assert(authenticatorService, "authenticatorService not found")

    let obsidionAccount: ObsidionAccountWithSecretKey
    if (isImport) {
      const recoveredAuthenticator = await authenticatorService.recoverAuthenticator()
      assert(recoveredAuthenticator?.secretkey, "recoveredAuthenticator failed")
      const secretKey = Fr.fromString(recoveredAuthenticator.secretkey)

      updateStatus(`Creating imported account...`)

      const obsidionAuthenticator = await authenticatorService.getAuthenticator()
      assert(obsidionAuthenticator, "obsidionAuthenticator not found")

      const salt = await recoveredAuthenticator.authenticator.getSalt()

      obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
        secretKey,
        obsidionAuthenticator,
        salt, // TODO: use secret key as salt?
        {
          register: true,
        },
      )

      await storeAccount(obsidionAccount, accountName, salt.toString(), authType, latestIndex)
      setObsidionAccount(obsidionAccount)
      return obsidionAccount
    } else {
      try {
        const secretKey = Fr.random()
        console.log("secretKey in createSecretKey: ", secretKey.toString())

        const obsidionAuthenticator = await (authenticatorService as any).createAuthenticator(
          secretKey.toString(),
          accountName,
          updateStatus,
        )

        assert(obsidionAuthenticator, "obsidionAuthenticator not found")

        const salt = await obsidionAuthenticator.getSalt()
        obsidionAccount = await obsidionWallet.createObsidionAccount(
          secretKey,
          obsidionAuthenticator,
          {
            salt: salt,
            timeout: (await NetworkStorage.get().isProd()) ? TESTNET_TIMEOUT : undefined,
          },
        )

        console.log("Account created at:", obsidionAccount.getAddress().toString())

        // Now, create and set up the account
        await storeAccount(obsidionAccount, accountName, salt.toString(), authType, latestIndex)
        // setObsidionAccount(obsidionAccount)
        return obsidionAccount
      } catch (error) {
        console.error("Failed to create obsidion account:", error)
        throw error
      }
    }
  }

  const storeAccount = async (
    obsidionAccount: ObsidionAccountWithSecretKey,
    accountName: string,
    salt: string,
    authType: AUTH_TYPE,
    latestIndex: number,
  ) => {
    const authKey = obsidionAccount.getAuthenticator().getAuthKey()
    console.log("authKey in createAccount: ", authKey)
    console.log("authType in createAccount: ", authType)

    if (authType === AUTH_TYPE.WEB_AUTHN) {
      console.log("addWebauthnAccount...")
      await AccountStorage.get().addWebauthnAccount(
        accountName,
        obsidionAccount.getCompleteAddress().toString(),
        {
          credentialId: authKey.credentialId,
          pubkey: authKey.publicKey.toString("hex"),
        },
        salt,
      )
    } else if (authType === AUTH_TYPE.DEV) {
      console.log("addDevAccount...")

      await AccountStorage.get().addDevAccount(
        accountName,
        obsidionAccount.getCompleteAddress().toString(),
        obsidionAccount.getSecretKey().toString(),
      )
    } else if (authType === AUTH_TYPE.ECDSA_R256) {
      console.log("addEcdsaR256Account...")
      await AccountStorage.get().addEcdsaR256Account(
        accountName,
        obsidionAccount.getCompleteAddress().toString(),
        {
          publicKeyX: authKey.publicKeyX,
          publicKeyY: authKey.publicKeyY,
        },
        salt,
      )
    }

    // Set the current index to the new account
    await AccountStorage.get().setCurrentIndex(latestIndex)
  }

  const removeAccount = async () => {
    console.log("removeAccount...")
    setObsidionAccount(undefined)

    // TODO: REMOVE ACCOUNT FROM ACCOUNT STORAGE
  }

  const { obsidionRpcService, getConnectionForRequest, handleSendResponseToHost, getBridge } =
    useCommunicator({
      account: obsidionAccount,
      accountExists: accountExists,
      switchAccount: switchAccount,
    })

  useEffect(() => {
    if (!obsidionRpcService || !obsidionAccount) return

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      if (queue.length === 0) {
        return
      }

      const latestRequest = queue[queue.length - 1]

      let extraParams: ExtraParams | null = null

      switch (latestRequest.rpcRequest.method) {
        // if method is aztec_call, handle it (this is the non-popup version)
        case "aztec_call":
          extraParams = {
            account: obsidionAccount,
            pxe: obsidionWallet?.pxe as PXE,
          } as ExtraSimulateTxParams
          break
        default:
          break
      }

      if (!extraParams) {
        const error = new Error("extraParams is null")
        console.error("extraParams is null for method:", latestRequest.rpcRequest.method)

        // Get connection string and request ID for error response
        const requestId = latestRequest.requestId as string
        const connectionString = getConnectionForRequest(requestId)
        if (connectionString) {
          const errorResponse = {
            code: -32601,
            message: `Method not supported: ${latestRequest.rpcRequest.method}`,
          }
          try {
            await handleSendResponseToHost(connectionString, requestId, {
              error: errorResponse,
            })
            console.log("Error response sent to app for unsupported method")
          } catch (sendError) {
            console.error("Failed to send error response:", sendError)
          }
        }
        latestRequest.promise.reject(error)
        obsidionRpcService.removeFromQueue(latestRequest.requestId)
        return
      }

      try {
        // Get connection string for this request
        const requestId = latestRequest.requestId as string
        console.log("requestId: ", requestId)
        const connectionString = getConnectionForRequest(requestId)
        console.log("connectionString: ", connectionString)
        if (!connectionString) {
          console.error("No connection found for request:", requestId)
          const error = new Error("No connection found for request")
          latestRequest.promise.reject(error)
          obsidionRpcService.removeFromQueue(latestRequest.requestId)
          return
        }

        // Validate that the bridge still exists before processing
        const bridge = getBridge(connectionString)
        if (!bridge) {
          console.error("Bridge no longer exists for connection:", connectionString)
          const error = new Error(`Bridge disconnected for connection: ${connectionString}`)
          latestRequest.promise.reject(error)
          obsidionRpcService.removeFromQueue(latestRequest.requestId)
          return
        }

        console.log(
          "Executing method:",
          latestRequest.rpcRequest.method,
          "with current account:",
          obsidionAccount.getAddress().toString(),
        )

        const methodResult = await obsidionRpcService.executeMethod(
          latestRequest.rpcRequest.method,
          latestRequest.rpcRequest.params,
          extraParams,
        )

        console.log("methodResult: ", methodResult)

        const responseSent = await handleSendResponseToHost(
          connectionString,
          requestId,
          methodResult,
        )
        console.log("responseSent: ", responseSent)
        if (!responseSent) {
          throw new Error(
            `Failed to send response - no bridge found for connection: ${connectionString}`,
          )
        }

        // Also resolve the promise
        latestRequest.promise.resolve(methodResult)
      } catch (error) {
        console.log("error: ", error)

        const message = error instanceof Error ? error.message : String(error)
        console.log("message: ", message)

        // Create error response with specific error codes for different types of errors
        let errorCode = -32000 // Default generic error
        let errorMessage = message

        // Handle specific error types
        if (message.includes("Account address mismatch")) {
          errorCode = -32601 // Method not found/not applicable
          errorMessage =
            "Account mismatch: This connection was made with a different account. Please switch to the correct account or reconnect."
        } else if (message.includes("Caller account doesn't match")) {
          errorCode = -32601
          errorMessage =
            "Account mismatch: The connected account doesn't match the current wallet account."
        }

        const errorResponse = {
          code: errorCode,
          message: errorMessage,
        }

        // Get connection string and request ID
        const requestId = latestRequest.requestId as string
        const connectionString = getConnectionForRequest(requestId)
        if (!connectionString) {
          console.error("No connection found for request:", requestId)
        } else {
          // Send error response to app via the bridge
          try {
            await handleSendResponseToHost(connectionString, requestId, {
              error: errorResponse,
            })
            console.log("Error response sent to app:", errorResponse)
          } catch (sendError) {
            console.error("Failed to send error response:", sendError)
          }
        }

        latestRequest.promise.reject(error)
      } finally {
        obsidionRpcService.removeFromQueue(latestRequest.requestId)
      }
    }

    // Subscribe to the 'queueUpdated' event
    obsidionRpcService.on("queueUpdated", handleQueueUpdate)

    // Initialize with the current queue state
    handleQueueUpdate(obsidionRpcService.queue)

    // Cleanup the event listener on unmount or when rpcService changes
    return () => {
      obsidionRpcService.off("queueUpdated", handleQueueUpdate)
    }
  }, [
    obsidionRpcService,
    obsidionAccount,
    obsidionWallet,
    getConnectionForRequest,
    handleSendResponseToHost,
    getBridge,
  ])

  return {
    showUnlockModal,
    accountExists,
    obsidionAccount,
    setObsidionAccount,
    createAccount,
    removeAccount,
    switchAccount,
  }
}
