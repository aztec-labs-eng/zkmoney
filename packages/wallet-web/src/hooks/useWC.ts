// import { useState, useEffect } from "react"
// import { RpcService } from "src/backend/rpc/RpcService"
// import { WCService } from "src/backend/services/WCService"
// import { KernelAccountWalletWithKey } from "src/backend"
// import { POPUP_MESSAGE_TYPES, PopupMessage, useBroadCastChannel } from "./useBroadCastChannel"
// import { useNetworkContext } from "src/contexts"
// import { PXEService } from "@aztec/pxe/client/lazy"
// export function useWC(kernelAccount?: KernelAccountWalletWithKey) {
//   const { pxe } = useNetworkContext()
//   const [rpcService, setRpcService] = useState<RpcService | null>(null)
//   const [wcService, setWcService] = useState<WCService | null>(null)

//   const { sendMessage } = useBroadCastChannel()
//   const [reownUri, setReownUri] = useState<string | null>(null)

//   useEffect(() => {
//     // not used in popup but main
//     const rpcServiceInstance = new RpcService()
//     setRpcService(rpcServiceInstance)
//   }, [])

//   useEffect(() => {
//     console.log("useWC useEffect, rpcService: ", rpcService, kernelAccount)
//     console.log("rpcService: ", rpcService)
//     console.log("kernelAccount: ", kernelAccount)
//     if (!rpcService) return

//     // Check if we're in the main tab or popup
//     const isMainTab = !isPopup()

//     // In main tab, we must have kernelAccount
//     if (isMainTab && (!kernelAccount || !pxe)) {
//       console.log("Main tab requires pxe and kernelAccount for WCService")
//       return
//     }

//     // in popup, kernelAccount is not needed
//     // in main, kernelAccount is needed
//     const wcServiceInstance = new WCService(rpcService, pxe as PXEService, kernelAccount)
//     console.log("wcServiceInstance: ", wcServiceInstance)
//     setWcService(wcServiceInstance)
//   }, [rpcService, pxe, kernelAccount])

//   const sendWCLoadReq = async () => {
//     if (!isPopup()) return
//     const message = {
//       from: "popup",
//       type: POPUP_MESSAGE_TYPES.WC_LOAD_REQ,
//       payload: "",
//     } as PopupMessage
//     sendMessage(message)
//   }

//   function isPopup() {
//     return window.location.pathname === "/sign" // Adjust this condition based on your actual popup URL
//   }

//   const reloadWC = async (pxe: PXEService, kernelAccount: KernelAccountWalletWithKey) => {
//     if (isPopup()) return
//     const rpcServiceInstance = new RpcService()
//     const wcServiceInstance = new WCService(rpcServiceInstance, pxe, kernelAccount)
//     await wcServiceInstance.getWeb3Wallet()
//   }

//   useEffect(() => {
//     function handleMessage(event: MessageEvent) {
//       console.log("handleMessage in useWC...")
//       if (event.origin === window.location.origin) {
//         console.warn("same origin")
//         return
//       }

//       if (!event.source) {
//         console.warn("no event source", event)
//         return
//       }

//       const { data } = event
//       if (data?.event === "SetReownUri" && data.reownUri) {
//         setReownUri(data.reownUri)
//       }
//     }

//     window.addEventListener("message", handleMessage)

//     // Cleanup listener on unmount
//     return () => {
//       window.removeEventListener("message", handleMessage)
//     }
//   }, [])

//   return {
//     rpcService,
//     wcService,
//     sendWCLoadReq,
//     isPopup,
//     reloadWC,
//     reownUri,
//   }
// }
