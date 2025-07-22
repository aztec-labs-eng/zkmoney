import {
  POPUP_MESSAGE_TYPES,
  PopupMessage,
  PopupMessageSecretKey,
  useAuthenticator,
  useBroadCastChannel,
} from "src/hooks"
import {
  ObsidionAccountService,
  ObsidionAccountWalletWithKey,
  AccountStorage,
  NetworkStorage,
  AUTH_TYPE,
  ContractService,
} from "src/backend"
import { ACCOUNT_ADDRESS_SALT } from "src/utils"
import { useNetworkContext } from "src/contexts"
import { assert } from "ts-essentials"
import { CompleteAddress, createAztecNodeClient, Fr, type PXE } from "@aztec/aztec.js"
import { useEffect, useState } from "react"

// TODO: when VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true and user tiggers popup
// even though the main site is not opened, the secret key should be restored calling webauthn.
// but lets postpone this for now, as priority is not that high.

let handleGetAccountInProgress = false

export const popupAccountManager = () => {
  const { pxe, initializePXE, currentNetwork } = useNetworkContext()
  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const { getAuthenticatorService } = useAuthenticator()
  const [fetchSecretKeyTimeout, setFetchSecretKeyTimeout] = useState<boolean>(false)
  const [pxeInitPromise, setPxeInitPromise] = useState<Promise<PXE | undefined> | null>(null)

  // Start PXE initialization as soon as component mounts
  useEffect(() => {
    if (!pxe && !pxeInitPromise && currentNetwork) {
      console.time("initPopup")
      const uri = window.location.search
        ? new URLSearchParams(window.location.search).get("uri")
        : null
      console.log("uri: ", uri)
      if (uri) return
      const promise = initializePXE()
      setPxeInitPromise(promise)
    }
  }, [pxe, pxeInitPromise, initializePXE, currentNetwork])

  const recoverObsidionAccount = async (
    secretKey: string,
    pxeInitPromise: Promise<PXE | undefined>,
  ) => {
    try {
      console.log("pxeInitPromise in recoverObsidionAccount: ", pxeInitPromise)
      let currentPXE
      if (pxeInitPromise) {
        currentPXE = await pxeInitPromise
      }

      console.log("currentPXE in recoverObsidionAccount: ", currentPXE)
      assert(currentPXE, "PXE not found")

      assert(secretKey, "Secret key not found")

      const accountState = AccountStorage.getCurrentAccount()
      assert(accountState, "Current account not found")

      // const nodeURL = NetworkStorage.getNetworkSync().nodeUrl
      const network = NetworkStorage.getNetworkSync()
      const aztecNode = createAztecNodeClient(network.nodeUrl)

      ContractService.getInstance(aztecNode, currentPXE, network.type as any)

      const authenticatorService = await getAuthenticatorService(
        accountState.signKeyConfig.type,
        currentPXE,
        aztecNode,
      )
      assert(authenticatorService, "Authenticator service not found")

      const obsidionAuthenticator = await authenticatorService.getAuthenticator()
      assert(obsidionAuthenticator, "obsidionAuthenticator not found")

      const obsidionAccountService = new ObsidionAccountService(currentPXE, aztecNode)

      const account = await obsidionAccountService.getObsidionAccountWallet(
        Fr.fromString(secretKey),
        obsidionAuthenticator,
        ACCOUNT_ADDRESS_SALT,
        {
          completeAddress: await CompleteAddress.fromString(accountState.completeAddress),
        },
      )

      console.log("obsidion account recovered: ", account.getAddress().toString())
      return account
    } catch (e) {
      console.error("Error in recoverObsidionAccount: ", e)
      throw e
    }
  }

  const fetchSecretKeyFromLocalStorage = () => {
    const account = AccountStorage.getCurrentAccount()
    if (!account) {
      return null
    }
    if (account.signKeyConfig.type === AUTH_TYPE.DEV) {
      return account.signKeyConfig.devKey
    } else if (account.signKeyConfig.type === AUTH_TYPE.WEB_AUTHN) {
      const credentialId = account.signKeyConfig.webauthnData.credentialId
      // return getSecretKeyFromLocalStorage(credentialId)
      // TOODO: store secret key in account state
      return account.signKeyConfig.webauthnData.secretKey
    } else {
      return undefined
    }
  }

  // const handleSendSecretKey = async (secretKey: string) => {
  //   console.log("handleLogin...")
  //   if (secretKey === "") {
  //     console.error("secret key is empty")
  //     return
  //   }

  //   // Prepare the message
  //   const message = {
  //     from: "popup",
  //     type: POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
  //     payload: { secretKey },
  //   } as PopupMessageSecretKey

  //   console.log("message in handleLogin: ", message)
  //   sendMessage(message)

  //   AccountStorage.refreshAccounts()
  // }

  const handleGetAccount = async (pxeInitPromise: Promise<PXE | undefined>) => {
    console.log("handleFetchSecretKey...")
    if (handleGetAccountInProgress) {
      console.log("handleGetAccount already in progress")
      return
    }
    handleGetAccountInProgress = true

    console.log("pxeInitPromise in handleGetAccount: ", pxeInitPromise)

    // Create a timeout that will trigger after 10 seconds
    let timeoutId: NodeJS.Timeout

    return new Promise<ObsidionAccountWalletWithKey>((resolve, reject) => {
      try {
        // First try to get the secret key from localStorage
        const secretKeyFromLocalStorage = fetchSecretKeyFromLocalStorage()

        if (secretKeyFromLocalStorage) {
          console.log("Secret key found in localStorage, recovering account...")
          const account = recoverObsidionAccount(secretKeyFromLocalStorage, pxeInitPromise)
          if (account) {
            resolve(account)
            return
          }
          console.log(
            "Failed to recover account with localStorage key, falling back to broadcast channel",
          )
        }

        // If we don't have a valid secret key from localStorage, use the broadcast channel
        // Set 10 second timeout
        timeoutId = setTimeout(() => {
          // If this executes, the secret key fetch is taking too long
          setFetchSecretKeyTimeout(true)
          // Note: We don't reject the promise here as we still want to wait for the response
          console.log("Secret key fetch timeout reached (10s)")
        }, 10000)

        // Set up message handler for the response
        const messageHandler = async (event: MessageEvent) => {
          const isValid = await validateEvent(event)
          if (!isValid) return

          const message: PopupMessage = event.data
          if (message.type === POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP) {
            channelRef.current?.removeEventListener("message", messageHandler)

            // Clear the timeout since we got a response
            clearTimeout(timeoutId)

            const payload = message.payload as PopupMessageSecretKey
            if (payload && payload.secretKey !== "") {
              try {
                const account = await recoverObsidionAccount(payload.secretKey, pxeInitPromise)
                if (!account) {
                  console.log("account not found")
                  return
                }
                resolve(account)
              } catch (error) {
                reject(error)
              }
            } else {
              reject(new Error("Invalid secret key received"))
            }
          }
        }

        // Add temporary message handler
        channelRef.current?.addEventListener("message", messageHandler)

        // Send the FETCH_KEY_REQ_POPUP message
        const message = {
          from: "popup",
          type: POPUP_MESSAGE_TYPES.FETCH_KEY_REQ_POPUP,
          payload: "",
        } as PopupMessage

        sendMessage(message)
        console.log("Sent FETCH_KEY_REQ_POPUP request")
      } catch (error) {
        reject(error)
      } finally {
        // Note: handleGetAccountInProgress is now set to false in the finally block below
      }
    }).finally(() => {
      // Ensure timeout is cleared if promise resolves or rejects quickly
      clearTimeout(timeoutId)
      handleGetAccountInProgress = false
    })
  }

  return {
    pxeInitPromise,
    fetchSecretKeyTimeout,
    // handleSendSecretKey,
    handleGetAccount,
  }
}
