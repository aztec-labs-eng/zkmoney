import { useEffect } from "react"
import { AccountStorage, LoadAssetsOptions, useObsidionBridgeContext } from "@obsidion/front-core"
import { ObsidionAccountWalletWithKey, TokenService } from "@obsidion/sdk"
import {
  POPUP_MESSAGE_TYPES,
  PopupMessage,
  PopupMessageIndex,
  PopupMessageSecretKey,
  useBroadCastChannel,
} from "./useBroadCastChannel"

export function useCommunicator(params: {
  account?: ObsidionAccountWalletWithKey | undefined
  accountExists?: boolean | undefined
  tokenService?: TokenService | null
  switchAccount?: (index: number) => Promise<void>
  loadAssets?: (options: LoadAssetsOptions) => Promise<void>
}) {
  const {
    account: obsidionAccount,
    accountExists,
    tokenService,
    switchAccount,
    loadAssets,
  } = params

  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const {
    obsidionRpcService,
    loadBridge,
    getConnectionForRequest,
    handleSendResponseToHost,
    getBridge,
  } = useObsidionBridgeContext()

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
              await AccountStorage.get().refreshAccounts()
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
          if (obsidionAccount) {
            sendMessage({
              from: "original",
              type: POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
              payload: { secretKey: obsidionAccount.getSecretKey().toString() },
            } as PopupMessage)
            console.log("Sent FETCH_KEY_RES_POPUP with obsidionAccount")
          } else {
            console.warn("obsidionAccount is undefined")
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
            loadBridge()
          }
          break
        case POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ACCOUNT_REQ:
          const indexPayload = message.payload as PopupMessageIndex
          console.log("message.payload in useAccount: ", indexPayload)
          if (indexPayload && indexPayload.index !== undefined && switchAccount) {
            await switchAccount(indexPayload.index)
          } else {
            console.warn("index is invalid or switchAccount is undefined", indexPayload)
          }
          break

        case POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ASSET_REQ:
          console.log("Received OBSIDION_LOAD_ASSET_REQ request", tokenService, loadAssets)
          if (!tokenService) return

          if (loadAssets) {
            console.log("Loading assets")
            loadAssets({ bypassLoadingCheck: true })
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
  }, [accountExists, obsidionAccount, obsidionRpcService, tokenService, loadAssets])

  // useEffect(() => {
  //   if (!tokenService) return

  //   const handleMessage = async (event: MessageEvent) => {
  //     console.log("Received event in useAccount: ", event)
  //     const isValid = await validateEvent(event)
  //     if (!isValid) {
  //       console.warn("Invalid message event in useAccount")
  //       return
  //     }

  //     const message = event.data
  //     console.log("message in useAccount: ", message)

  //     // Handle specific message types
  //     switch (message.type) {
  //       case POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ASSET_REQ:
  //         console.log("Received OBSIDION_LOAD_ASSET_REQ request")
  //         if (loadAssets) {
  //           loadAssets({ bypassLoadingCheck: true })
  //         }
  //         break
  //       default:
  //         console.warn("Unhandled message type in BroadcastChannel:", message.type)
  //     }
  //   }
  //   channelRef.current?.addEventListener("message", handleMessage)

  //   // Cleanup function to remove the event listener
  //   return () => {
  //     channelRef.current?.removeEventListener("message", handleMessage)
  //   }
  // }, [tokenService, loadAssets, validateEvent, channelRef])

  return {
    obsidionRpcService,
    loadBridge,
    getConnectionForRequest,
    handleSendResponseToHost,
    getBridge,
  }
}
