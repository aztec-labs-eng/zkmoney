import { useState, useEffect, useMemo } from "react"
import { RpcService } from "src/backend/rpc/RpcService"
import { WCService } from "src/backend/services/WCService"
import { AccountStorage } from "src/backend/services/AccountStorage"
import { KernelAccountWalletWithKey } from "src/backend"
import { POPUP_MESSAGE_TYPES, PopupMessage, useBroadCastChannel } from "./useBroadCastChannel"

// const rpcService = new RpcService()
// const accountStorage = new AccountStorage()

export function useWC(kernelAccount?: KernelAccountWalletWithKey) {
  const [rpcService, setRpcService] = useState<RpcService | null>(null)
  const [accountStorage, setAccountStorage] = useState<AccountStorage | null>(null)
  const [wcService, setWcService] = useState<WCService | null>(null)

  const { sendMessage } = useBroadCastChannel()
  const [reownUri, setReownUri] = useState<string | null>(null)

  const handleReownUri = (uri: string) => {
    setReownUri(uri)
  }

  useEffect(() => {
    const rpcServiceInstance = new RpcService()
    setRpcService(rpcServiceInstance)
  }, [])

  useEffect(() => {
    const accountStorage = new AccountStorage()
    setAccountStorage(accountStorage)
  }, [])

  // const wcService = useMemo(() => {
  //   console.log("useWC useMemo, rpcService: ", rpcService, accountStorage, kernelAccount)
  //   console.log("rpcService: ", rpcService)
  //   if (!rpcService || !accountStorage) return
  //   const wcServiceInstance = new WCService(rpcService, kernelAccount)
  //   return wcServiceInstance
  // }, [rpcService, accountStorage, kernelAccount])

  useEffect(() => {
    console.log("useWC useMemo, rpcService: ", rpcService, accountStorage, kernelAccount)
    console.log("rpcService: ", rpcService)
    if (!rpcService || !accountStorage) return
    const wcServiceInstance = new WCService(rpcService, kernelAccount)
    setWcService(wcServiceInstance)
  }, [rpcService, accountStorage, kernelAccount])

  const sendWCLoadReq = async () => {
    if (!isPopup()) return
    const message = {
      from: "popup",
      type: POPUP_MESSAGE_TYPES.WC_LOAD_REQ,
      payload: "",
    } as PopupMessage
    sendMessage(message)
  }

  function isPopup() {
    return window.location.pathname === "/sign" // Adjust this condition based on your actual popup URL
  }

  const reloadWC = async (kernelAccount: KernelAccountWalletWithKey) => {
    if (isPopup()) return
    const rpcServiceInstance = new RpcService()
    const wcServiceInstance = new WCService(rpcServiceInstance, kernelAccount)
    await wcServiceInstance.getWeb3Wallet()
  }

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      console.log("handleMessage in useWC...")
      if (event.origin === window.location.origin) {
        console.warn("same origin")
        return
      }

      if (!event.source) {
        console.warn("no event source", event)
        return
      }

      const { data } = event
      if (data?.event === "SetReownUri" && data.reownUri) {
        setReownUri(data.reownUri)
      }
    }

    window.addEventListener("message", handleMessage)

    // Cleanup listener on unmount
    return () => {
      window.removeEventListener("message", handleMessage)
    }
  }, [])

  return {
    rpcService,
    wcService,
    sendWCLoadReq,
    isPopup,
    reloadWC,
    reownUri,
  }
}
