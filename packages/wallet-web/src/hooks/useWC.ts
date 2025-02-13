import { useState, useEffect } from "react"
import { RpcService } from "src/backend/rpc/RpcService"
import { WCService } from "src/backend/services/WCService"
import { AccountStorage } from "src/backend/services/AccountStorage"
import { KernelAccountWalletWithKey } from "src/backend"
import { POPUP_MESSAGE_TYPES, PopupMessage, useBroadCastChannel } from "./useBroadCastChannel"

export function useWC(kernelAccount?: KernelAccountWalletWithKey) {
  const [rpcService, setRpcService] = useState<RpcService | null>(null)
  const [wcService, setWcService] = useState<WCService | null>(null)
  const [accountStorage, setAccountStorage] = useState<AccountStorage | null>(null)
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

  useEffect(() => {
    console.log("rpcService: ", rpcService)
    if (!rpcService || !accountStorage) return
    const wcServiceInstance = new WCService(rpcService, accountStorage, kernelAccount)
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
    const accountStorageInstance = new AccountStorage()
    const wcServiceInstance = new WCService(
      rpcServiceInstance,
      accountStorageInstance,
      kernelAccount,
    )
    await wcServiceInstance.getWeb3Wallet()
  }

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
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
    handleReownUri,
  }
}
