// import { useEffect, useState } from "react"
// import { PXE } from "@aztec/pxe/client/lazy"
// import { Fr } from "@aztec/aztec.js/fields"
// import {
//   POPUP_MESSAGE_TYPES,
//   PopupMessage,
//   PopupMessageSecretKey,
//   useAuthenticator,
//   useBroadCastChannel,
// } from "src/hooks"
// import { ObsidionWallet, ObsidionAccount, ContractService } from "@obsidion/sdk"
// import { useAztecContext, AccountStorage, NetworkStorage } from "@obsidion/front-core"
// import { assert } from "ts-essentials"
// import { useHardcodedArtifact } from "src/utils"
// import { createAztecNodeClient } from "@aztec/aztec.js/node"
// import { CompleteAddress } from "@aztec/aztec.js/addresses"
// import { BrowserContractServiceStorage } from "src/backend"

// // TODO: when VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE = true and user tiggers popup
// // even though the main site is not opened, the secret key should be restored calling webauthn.
// // but lets postpone this for now, as priority is not that high.

// let handleGetAccountInProgress = false

// export const usePopupAccount = () => {
//   // const { pxe, initializePXE, currentNetwork } = useAztecContext()
//   const { obsidionWallet, initializePXE, currentNetwork } = useAztecContext()
//   const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
//   const { getAuthenticatorService } = useAuthenticator()
//   const [fetchSecretKeyTimeout, setFetchSecretKeyTimeout] = useState<boolean>(false)
//   const [pxeInitPromise, setPxeInitPromise] = useState<Promise<PXE | undefined> | null>(null)

//   // Start PXE initialization as soon as component mounts
//   useEffect(() => {
//     if (!obsidionWallet && !pxeInitPromise && currentNetwork) {
//       // console.time("initPopup")
//       const promise = initializePXE()
//       setPxeInitPromise(promise)
//     }
//   }, [obsidionWallet, pxeInitPromise, initializePXE, currentNetwork])

//   const recoverObsidionAccount = async (
//     pxeInitPromise: Promise<PXE | undefined>,
//     _secretKey?: string,
//   ) => {
//     try {
//       let currentPXE
//       if (pxeInitPromise) {
//         currentPXE = await pxeInitPromise
//       }

//       assert(currentPXE, "PXE not found")
//       const accountState = await AccountStorage.get().getCurrentAccount()
//       assert(accountState, "Current account not found")

//       const network = await NetworkStorage.get().getNetwork()
//       const aztecNode = createAztecNodeClient(network.nodeUrl)

//       const storage = new BrowserContractServiceStorage(network.type)

//       console.log("isHardcodedArtifact: ", useHardcodedArtifact)
//       ContractService.getInstance(storage, aztecNode, currentPXE, network.type as any, {
//         useHardcodedArtifact: useHardcodedArtifact,
//         useLocalArtifactForToken: useHardcodedArtifact,
//       })

//       const obsidionWallet = new ObsidionWallet(currentPXE, aztecNode)

//       const authenticatorService = await getAuthenticatorService(
//         accountState.signKeyConfig.type,
//         obsidionWallet,
//       )
//       assert(authenticatorService, "Authenticator service not found")

//       const secretKey = _secretKey
//         ? Fr.fromString(_secretKey)
//         : await authenticatorService.getSecretKey()
//       console.log("secretKey from authenticatorService: ", secretKey)
//       assert(secretKey, "Secret key not found")

//       const obsidionAuthenticator = await authenticatorService.getAuthenticator()
//       assert(obsidionAuthenticator, "obsidionAuthenticator not found")

//       const salt = await obsidionAuthenticator.getSalt()
//       const account = await obsidionWallet.getObsidionAccountWallet(
//         secretKey,
//         obsidionAuthenticator,
//         salt,
//         {
//           completeAddress: await CompleteAddress.fromString(accountState.completeAddress),
//           register: false,
//         },
//       )

//       console.log("obsidion account recovered: ", account.getAddress().toString())
//       return account
//     } catch (e) {
//       console.error("Error in recoverObsidionAccount: ", e)
//       throw e
//     }
//   }

//   const handleGetAccount = async (pxeInitPromise: Promise<PXE | undefined>) => {
//     console.log("handleFetchSecretKey...")
//     if (handleGetAccountInProgress) {
//       console.log("handleGetAccount already in progress")
//       return
//     }
//     handleGetAccountInProgress = true

//     // Create a timeout that will trigger after 10 seconds
//     let timeoutId: NodeJS.Timeout

//     return new Promise<ObsidionAccount>((resolve, reject) => {
//       try {
//         console.log("Secret key found in localStorage, recovering account...")
//         const account = recoverObsidionAccount(pxeInitPromise)
//         if (account) {
//           resolve(account)
//           return
//         }
//         console.log(
//           "Failed to recover account with localStorage key, falling back to broadcast channel",
//         )

//         // If we don't have a valid secret key from localStorage, use the broadcast channel
//         // Set 10 second timeout
//         timeoutId = setTimeout(() => {
//           // If this executes, the secret key fetch is taking too long
//           setFetchSecretKeyTimeout(true)
//           // Note: We don't reject the promise here as we still want to wait for the response
//           console.log("Secret key fetch timeout reached (10s)")
//         }, 10000)

//         // Set up message handler for the response
//         const messageHandler = async (event: MessageEvent) => {
//           const isValid = await validateEvent(event)
//           if (!isValid) return

//           const message: PopupMessage = event.data
//           if (message.type === POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP) {
//             channelRef.current?.removeEventListener("message", messageHandler)

//             // Clear the timeout since we got a response
//             clearTimeout(timeoutId)

//             const payload = message.payload as PopupMessageSecretKey
//             if (payload && payload.secretKey !== "") {
//               try {
//                 const account = await recoverObsidionAccount(pxeInitPromise, payload.secretKey)
//                 if (!account) {
//                   console.log("account not found")
//                   return
//                 }
//                 resolve(account)
//               } catch (error) {
//                 reject(error)
//               }
//             } else {
//               reject(new Error("Invalid secret key received"))
//             }
//           }
//         }

//         // Add temporary message handler
//         channelRef.current?.addEventListener("message", messageHandler)

//         // Send the FETCH_KEY_REQ_POPUP message
//         const message = {
//           from: "popup",
//           type: POPUP_MESSAGE_TYPES.FETCH_KEY_REQ_POPUP,
//           payload: "",
//         } as PopupMessage

//         sendMessage(message)
//         console.log("Sent FETCH_KEY_REQ_POPUP request")
//       } catch (error) {
//         reject(error)
//       } finally {
//         // Note: handleGetAccountInProgress is now set to false in the finally block below
//       }
//     }).finally(() => {
//       // Ensure timeout is cleared if promise resolves or rejects quickly
//       clearTimeout(timeoutId)
//       handleGetAccountInProgress = false
//     })
//   }

//   return {
//     pxeInitPromise,
//     fetchSecretKeyTimeout,
//     handleGetAccount,
//   }
// }
