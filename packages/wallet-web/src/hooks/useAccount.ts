import { useEffect, useState, useRef, useCallback } from "react"
import { CompleteAddress, Fr } from "@aztec/aztec.js"
import {
  AccountStorage,
  KernelAccountWalletWithKey,
  NetworkStorage,
  TESTNET_TIMEOUT,
  TransactionService,
  RpcQueueRequest,
  ExtraSimulateTxParams,
  ExtraParams,
  KernelAccountService,
  AUTH_TYPE,
  KernelAuthenticatorService,
} from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { useNetworkContext, useContractServiceContext } from "src/contexts"
import {
  useAuthenticator,
  POPUP_MESSAGE_TYPES,
  PopupMessageSecretKey,
  useBroadCastChannel,
  PopupMessage,
  PopupMessageIndex,
  useObsidionBridge,
} from "./index"
import { isDefined, ACCOUNT_ADDRESS_SALT } from "src/utils"
import { EmailParams } from "src/types"
import { assert } from "ts-essentials"

export const useAccount = () => {
  // states
  const [accountExists, setAccountExists] = useState<boolean | undefined>(undefined)
  const [kernelAccount, setKernelAccount] = useState<KernelAccountWalletWithKey | undefined>()
  const [queueId, setQueueId] = useState<string | undefined>()
  const [deploymentStatus, setDeploymentStatus] = useState<string>("")
  const [accountCreated, setAccountCreated] = useState(false)

  // Auto-close callback ref
  const autoCloseCallbackRef = useRef<(() => void) | null>(null)

  // hooks
  const { pxe, aztecNode } = useNetworkContext()
  const { showUnlockModal, authenticatorService, getAuthenticatorService } = useAuthenticator()
  const { obsidionDeployer } = useContractServiceContext()
  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const {
    getConnectionForRequest,
    obsidionRpcService,
    loadBridge,
    handleSendResponseToHost,
    getBridge,
  } = useObsidionBridge(false, kernelAccount)

  useEffect(() => {
    const accountExists = AccountStorage.getTotalAccountLen() > 0 ? true : false
    setAccountExists(accountExists)

    const _getAccountContract = async () => {
      if (
        pxe &&
        authenticatorService &&
        kernelAccount === undefined &&
        accountExists &&
        !showUnlockModal
      ) {
        const recoveredKernelAccount = await getAccountContract()
        if (!isDefined(recoveredKernelAccount, "kernelAccount")) return
        setKernelAccount(recoveredKernelAccount)
      }
    }

    _getAccountContract()
  }, [pxe, kernelAccount, showUnlockModal, authenticatorService])

  const getAccountContract = async (authService?: KernelAuthenticatorService) => {
    console.log("getAccountContract...")
    const currentAccount = AccountStorage.getCurrentAccount()

    authService = authService || authenticatorService

    if (
      !isDefined(currentAccount, "currentAccount") ||
      !isDefined(pxe, "pxe") ||
      !isDefined(aztecNode, "aztecNode") ||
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

    const kernelAccountService = new KernelAccountService(pxe, aztecNode)

    try {
      const secretKey = await authService.getSecretKey()
      if (!isDefined(secretKey, "secretKey")) return

      const kernelAccount = await kernelAccountService.getKernelAccountWallet(
        secretKey,
        authenticator,
        ACCOUNT_ADDRESS_SALT,
        {
          completeAddress: await CompleteAddress.fromString(currentAccount.completeAddress),
        },
      )
      console.log("kernelAccount in getAccountContract: ", kernelAccount?.getAddress().toString())

      return kernelAccount
    } catch (error) {
      console.error("Failed to get kernel account: ", error)
      return
    }
  }

  const switchAccount = async (_index: number): Promise<void> => {
    console.log("switchAccount...")

    const currentIndex = AccountStorage.getCurrentIndex()

    if (currentIndex === undefined || currentIndex === _index) {
      return
    }

    // this change should come first. otherwise, the secret key will be different in the following processes
    AccountStorage.setCurrentIndex(_index)
    // Add a small delay to ensure storage is updated
    await new Promise((resolve) => setTimeout(resolve, 100))

    const currentAccount = AccountStorage.getCurrentAccount()
    console.log("currentAccount in switchAccount: ", currentAccount?.name)

    assert(currentAccount, "currentAccount not found")
    assert(pxe, "pxe not found")
    assert(aztecNode, "aztecNode not found")

    const authenticatorService = await getAuthenticatorService(
      currentAccount.signKeyConfig.type,
      pxe,
      aztecNode,
    )

    if (!isDefined(authenticatorService, "authenticatorService")) return

    authenticatorService.clearAuthenticator()

    const newKernelAccount = await getAccountContract(authenticatorService)
    if (!isDefined(newKernelAccount, "newKernelAccount")) return
    setKernelAccount(newKernelAccount)
  }

  const createAccount = async (
    isImport: boolean,
    authType: AUTH_TYPE,
    updateStatus: (status: string) => void,
    emailParams?: EmailParams,
  ) => {
    updateStatus(
      `${isImport ? "Recovering" : "Creating"} ${
        authType === AUTH_TYPE.DEV ? "signer" : "passkey"
      }...`,
    )

    console.log("createAccount...")
    const latestIndex = AccountStorage.getTotalAccountLen()
    console.log("latestIndex in createAccount: ", latestIndex)

    let accountName
    if (latestIndex === 0) {
      accountName = "Account 1"
    } else {
      accountName = "Account " + (latestIndex + 1)
    }

    assert(pxe, "pxe not found")
    assert(aztecNode, "aztecNode not found")
    const authenticatorService = await getAuthenticatorService(authType, pxe, aztecNode)
    assert(authenticatorService, "authenticatorService not found")

    const kernelAccountService = new KernelAccountService(pxe, aztecNode)

    let kernelAccount
    if (isImport) {
      const recoveredAuthenticator = await authenticatorService.recoverAuthenticator()
      assert(recoveredAuthenticator?.secretkey, "recoveredAuthenticator failed")
      const secretKey = Fr.fromString(recoveredAuthenticator.secretkey)

      updateStatus(`Creating imported account...`)

      const kernelAuthenticator = await authenticatorService.getAuthenticator()
      assert(kernelAuthenticator, "kernelAuthenticator not found")

      kernelAccount = await kernelAccountService.getKernelAccountWallet(
        secretKey,
        kernelAuthenticator,
        ACCOUNT_ADDRESS_SALT, // TODO: use secret key as salt?
        {
          emailParams,
          register: true,
        },
      )

      await storeAccount(kernelAccount, accountName, authType, latestIndex)
      setKernelAccount(kernelAccount)
      setAccountCreated(true)
      return kernelAccount.getAddress().toString()
    } else {
      updateStatus(`Creating new account...`)

      try {
        assert(obsidionDeployer, "obsidionDeployer not found")

        const secretKey = Fr.random()
        console.log("secretKey in createSecretKey: ", secretKey.toString())

        const precomputedAddress = await kernelAccountService.precomputeAccountAddress(
          pxe,
          secretKey,
          ACCOUNT_ADDRESS_SALT,
        )

        const kernelAuthenticator = await authenticatorService.createAuthenticator(
          secretKey.toString(),
          precomputedAddress.toString(),
        )

        assert(kernelAuthenticator, "kernelAuthenticator not found")

        const isProd = NetworkStorage.isProd()

        // Log email registry info to help debug
        if (emailParams) {
          console.log("Creating account with email registry integration")
          console.log("Email registry address:", emailParams.emailRegistryAddr.toString())
        }

        const result = await kernelAccountService.createKernelAccountWallet(
          secretKey,
          kernelAuthenticator,
          obsidionDeployer,
          {
            emailParams,
            feeOps: obsidionDeployer ? { fpcAddress: obsidionDeployer.getAddress() } : undefined,
            salt: ACCOUNT_ADDRESS_SALT,
            timeout: isProd ? TESTNET_TIMEOUT : undefined,
            updateStatus: (status: string) => {
              console.log(`Deployment status: ${status}`)
              if (
                isProd &&
                (status === "Simulating transaction..." || status === "Proving transaction...")
              ) {
                setDeploymentStatus(status + " ( This may take more than a minute )")
                return
              }
              setDeploymentStatus(status)
            },
          },
        )

        kernelAccount = result.kernelAccount
        console.log("Account created at:", kernelAccount.getAddress().toString())

        // Get the transaction hash right away
        const txHash = await result.txHash
        const txPromiseRef = result.txPromise

        // At this point we start monitoring the transaction
        // Initialize transaction monitoring
        const transactionQueueService = TransactionQueueService.getInstance()
        const description = isImport ? "Importing account" : "Creating account"
        const txQueueId = transactionQueueService.addToQueue(
          description,
          120000, // 2 minutes estimated time
        )
        setQueueId(txQueueId)

        // Update to mining state with the transaction hash
        transactionQueueService.updateStatus(txQueueId, "mining", 80, undefined, txHash)

        // Now, create and set up the account
        if (kernelAccount) {
          await storeAccount(kernelAccount, accountName, authType, latestIndex)
          // Now the transaction will be added to the new account
          // Create an entry in transaction history with the new specialized method
          TransactionService.addAccountCreationTransaction(
            isImport ? "import_account" : "create_account",
            txHash,
            "pending",
            txQueueId,
            kernelAccount.getAddress().toString(),
            authType === AUTH_TYPE.DEV,
            !!emailParams,
            "mining",
            80,
          )

          // Monitor the transaction completion
          txPromiseRef
            .then((latestIndex) => {
              console.log("Transaction completed")
              // Update queue status to success
              transactionQueueService.updateStatus(txQueueId, "success", 100)
              // Mark transaction as complete in the correct account
              TransactionService.updateTransactionCompletionForAccount(
                latestIndex,
                txQueueId,
                "success",
                Date.now(),
              )
            })
            .catch((error) => {
              console.error("Transaction failed:", error)
              // Update queue status to failed
              const errorMsg = error instanceof Error ? error.message : "Unknown error"
              transactionQueueService.updateStatus(txQueueId, "failed", 100, errorMsg)
              // Mark transaction as failed in the correct account
              TransactionService.updateTransactionCompletionForAccount(
                latestIndex,
                txQueueId,
                "failed",
              )

              // remove account from account storage if deployment eventually failed
              // or should we retry the deployment?
              AccountStorage.removeAccount(latestIndex)
              setKernelAccount(undefined)
            })

          setKernelAccount(kernelAccount)
          setAccountCreated(true)
          return kernelAccount.getAddress().toString()
        }
      } catch (error) {
        console.error("Failed to create kernel account:", error)

        // If we've started monitoring a transaction, update its status
        if (queueId) {
          const transactionQueueService = TransactionQueueService.getInstance()
          const errorMsg = error instanceof Error ? error.message : "Unknown error"
          transactionQueueService.updateStatus(queueId, "failed", 100, errorMsg)

          // Get the index of the account being created
          const newAccountIndex = AccountStorage.getTotalAccountLen() - 1
          if (newAccountIndex >= 0) {
            // If the account exists, update the transaction in that account
            TransactionService.updateTransactionCompletionForAccount(
              newAccountIndex,
              queueId,
              "failed",
            )
          } else {
            // If the account doesn't exist yet, fall back to the current account
            TransactionService.updateTransactionCompletion(queueId, "failed")
          }
        }

        throw error
      }
    }
  }

  const recoverAccountWithWebAuthn = async (
    recoveredMasterKey: string,
    salt: number | string,
    updateStatus: (status: string) => void,
    emailParams?: EmailParams,
  ) => {
    updateStatus("Recovering account with WebAuthn...")

    console.log("recoverAccountWithWebAuthn...")
    const latestIndex = AccountStorage.getTotalAccountLen()

    let accountName
    if (latestIndex === 0) {
      accountName = "Account 1"
    } else {
      accountName = "Account " + (latestIndex + 1)
    }

    assert(pxe, "pxe not found")
    assert(aztecNode, "aztecNode not found")

    const authenticatorService = await getAuthenticatorService(AUTH_TYPE.WEB_AUTHN, pxe, aztecNode)
    assert(authenticatorService, "authenticatorService not found")

    const kernelAccountService = new KernelAccountService(pxe, aztecNode)

    try {
      updateStatus("Recovering WebAuthn credential...")

      // Use the existing WebAuthn recovery flow to get the credential
      const recoveredAuthenticator = await authenticatorService.recoverAuthenticator()
      assert(recoveredAuthenticator?.secretkey, "recoveredAuthenticator failed")

      // Verify the recovered secret key matches our master key
      if (recoveredAuthenticator.secretkey !== recoveredMasterKey) {
        throw new Error("Recovered WebAuthn credential doesn't match the expected master key")
      }

      const secretKey = Fr.fromString(recoveredMasterKey)
      const saltValue = typeof salt === "string" ? parseInt(salt) : salt

      updateStatus("Creating account with recovered WebAuthn credential...")

      const kernelAuthenticator = await authenticatorService.getAuthenticator()
      assert(kernelAuthenticator, "kernelAuthenticator not found")

      const recoveredKernelAccount = await kernelAccountService.getKernelAccountWallet(
        secretKey, // RECOVERED secret key
        kernelAuthenticator, // RECOVERED WebAuthn authenticator
        saltValue || ACCOUNT_ADDRESS_SALT,
        {
          emailParams,
          register: true, // Register the recovered authenticator
        },
      )

      console.log(
        "Account recovered with WebAuthn at:",
        recoveredKernelAccount.getAddress().toString(),
      )

      await storeAccount(recoveredKernelAccount, accountName, AUTH_TYPE.WEB_AUTHN, latestIndex)
      setKernelAccount(recoveredKernelAccount)
      setAccountCreated(true)

      updateStatus("WebAuthn recovery complete!")
      return recoveredKernelAccount.getAddress().toString()
    } catch (error) {
      console.error("Failed to recover account with WebAuthn:", error)
      throw error
    }
  }

  const storeAccount = async (
    kernelAccount: KernelAccountWalletWithKey,
    accountName: string,
    authType: AUTH_TYPE,
    latestIndex: number,
  ) => {
    const authKey = kernelAccount.getAuthenticator().getAuthKey()
    console.log("authKey in createAccount: ", authKey)
    console.log("authType in createAccount: ", authType)

    if (authType === AUTH_TYPE.WEB_AUTHN) {
      console.log("addWebauthnAccount...")
      AccountStorage.addWebauthnAccount(
        accountName,
        kernelAccount.getCompleteAddress().toString(),
        {
          credentialId: authKey.credentialId,
          pubkey: authKey.publicKey.toString("hex"),
        },
      )
    } else if (authType === AUTH_TYPE.DEV) {
      console.log("addDevAccount...")

      AccountStorage.addDevAccount(
        accountName,
        kernelAccount.getCompleteAddress().toString(),
        kernelAccount.getSecretKey().toString(),
      )
    }

    // Set the current index to the new account
    AccountStorage.setCurrentIndex(latestIndex)
  }

  const removeAccount = async () => {
    console.log("removeAccount...")
    setKernelAccount(undefined)

    // TODO: REMOVE ACCOUNT FROM ACCOUNT STORAGE
  }

  useEffect(() => {
    if (!obsidionRpcService || !kernelAccount) return

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue)

      if (queue.length === 0) {
        return
      }

      const latestRequest = queue[queue.length - 1]

      let extraParams: ExtraParams | null = null

      switch (latestRequest.rpcRequest.method) {
        // if method is aztec_call, handle it (this is the non-popup version)
        case "aztec_call":
          extraParams = {
            account: kernelAccount,
            pxe: pxe,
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
          kernelAccount.getAddress().toString(),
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
    kernelAccount,
    getConnectionForRequest,
    handleSendResponseToHost,
    getBridge,
  ])

  // When popup newly creates an account, this event listener is triggered
  // and reloads the account storage in the original page
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      console.log("Received event in useAccount: ", event)
      const isValid = await validateEvent(event)
      if (!isValid) {
        console.warn("Invalid message event in useAccount")
        return
      }

      const message: PopupMessage = event.data
      console.log("message in useAccount: ", message)

      // Handle specific message types
      switch (message.type) {
        case POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP:
          const secretKeyPayload = message.payload as PopupMessageSecretKey
          console.log("message.payload in useAccount: ", secretKeyPayload)
          if (secretKeyPayload && secretKeyPayload.secretKey !== "" && accountExists === false) {
            try {
              AccountStorage.refreshAccounts()
            } catch (error) {
              console.error("Error handling LOAD_REQ_FROM_POPUP:", error)
            }
          } else {
            console.warn(
              "secret key is invalid or accountExists is true",
              secretKeyPayload,
              accountExists,
            )
          }
          break

        case POPUP_MESSAGE_TYPES.FETCH_KEY_REQ_POPUP:
          console.log("Received FETCH_KEY_REQ_POPUP request")
          if (kernelAccount) {
            sendMessage({
              from: "original",
              type: POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
              payload: { secretKey: kernelAccount.getSecretKey().toString() },
            } as PopupMessage)
            console.log("Sent FETCH_KEY_RES_POPUP with kernelAccount")
          } else {
            console.warn("kernelAccount is undefined")
            sendMessage({
              from: "original",
              type: POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
              payload: null,
            } as PopupMessage)
          }
          break
        case POPUP_MESSAGE_TYPES.OBSIDION_LOAD_BRIDGE_REQ:
          console.log("Received OBSIDION_LOAD_BRIDGE_REQ request")
          if (obsidionRpcService) {
            loadBridge(obsidionRpcService)
          } else {
            console.warn("obsidionRpcService is undefined")
          }
          break
        case POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ACCOUNT_REQ:
          const indexPayload = message.payload as PopupMessageIndex
          console.log("message.payload in useAccount: ", indexPayload)
          if (indexPayload && indexPayload.index !== undefined) {
            await switchAccount(indexPayload.index)
          } else {
            console.warn("index is invalid", indexPayload)
          }
          break
        // Handle other message types if necessary
        default:
          console.warn("Unhandled message type in BroadcastChannel:", message.type)
      }
    }
    channelRef.current?.addEventListener("message", handleMessage)

    // Cleanup function to remove the event listener
    return () => {
      channelRef.current?.removeEventListener("message", handleMessage)
    }
  }, [accountExists, kernelAccount, obsidionRpcService])

  // Auto-close when account is created
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (accountCreated && autoCloseCallbackRef.current) {
      timer = setTimeout(() => {
        if (autoCloseCallbackRef.current) {
          autoCloseCallbackRef.current()
        }
      }, 10000)
    }
    return () => clearTimeout(timer)
  }, [accountCreated])

  // Auto-close when account exists (created in another window)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (accountExists && !accountCreated && autoCloseCallbackRef.current) {
      timer = setTimeout(() => {
        if (autoCloseCallbackRef.current) {
          autoCloseCallbackRef.current()
        }
      }, 1000)
    }
    return () => clearTimeout(timer)
  }, [accountExists, accountCreated])

  // Register auto-close callback
  const registerAutoCloseCallback = useCallback((callback: () => void) => {
    autoCloseCallbackRef.current = callback
    return () => {
      autoCloseCallbackRef.current = null
    }
  }, [])

  // Reset account created state
  const resetAccountCreated = useCallback(() => {
    setAccountCreated(false)
  }, [])

  return {
    showUnlockModal,
    accountExists,
    accountCreated,
    deploymentStatus,
    kernelAccount,
    createAccount,
    recoverAccountWithWebAuthn,
    removeAccount,
    switchAccount,
    queueId,
    registerAutoCloseCallback,
    resetAccountCreated,
  }
}

//0x1a35141ae38a4ffd9d1f8338c7f8fc1dae7b2e7163261b6af07d450513cce2a1
