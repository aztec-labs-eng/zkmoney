import { hexToBytes, bytesToHex } from "@noble/curves/abstract/utils"
import {
  BridgeInterface,
  Bridge,
  generateECDHKeyPair,
  KeyPair,
  removeConnectionState,
} from "@obsidion/bridge"
import { useEffect, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { NetworkStorage, RpcResponse, UIManager, UIState } from "src/backend"
import { ObsidionRpcService, RpcRequest } from "src/backend/rpc/ObsidionRpcService"
import { useNetworkContext } from "src/contexts"

export function useObsidionBridge(isPopup: boolean) {
  const { pxe } = useNetworkContext()
  const [obsidionRpcService, setObsidionRpcService] = useState<ObsidionRpcService | null>(null)
  const [searchParams] = useSearchParams()
  const [connectionString, setConnectionString] = useState("")
  const [bridge, setBridge] = useState<BridgeInterface | null>(null)
  const [joinStatus, setJoinStatus] = useState<"idle" | "joining" | "connected">("idle")

  const [currentNetworkName, setCurrentNetworkName] = useState<string>("")
  const [uiState, setUiState] = useState<UIState>({ component: null })
  const [uiManager, setUiManager] = useState<UIManager | undefined>(undefined)
  const [hasAttemptedJoin, setHasAttemptedJoin] = useState(false)

  console.log("obsidionRpcService", obsidionRpcService)

  // useEffect(() => {
  //   if (isPopup) return
  //   console.log("useAccount useEffect...")
  //   const rpcService = new ObsidionRpcService()
  //   setObsidionRpcService(rpcService)

  //   // // Create a handler function for storage events
  //   // const handleStorageChange = (event: StorageEvent) => {
  //   //   // Check if the changed key is our connection URL
  //   //   if (event.key === "obsidion-connection-url") {
  //   //     console.log("Connection URL changed in storage, re-initializing RPC service")
  //   //     // Re-instantiate the RPC service with the new connection URL
  //   //     const newRpcService = new ObsidionBridgeService(false)
  //   //     setRpcService(newRpcService)
  //   //   }
  //   // }

  //   // // Add event listener for storage events
  //   // window.addEventListener("storage", handleStorageChange)

  //   // // Clean up the event listener when the component unmounts
  //   // return () => {
  //   //   window.removeEventListener("storage", handleStorageChange)
  //   // }
  // }, [isPopup])

  useEffect(() => {
    if (!isPopup) return

    setUiManager(new UIManager())
    const network = NetworkStorage.getNetworkSync()
    if (network) {
      const networkName = network.type.charAt(0).toUpperCase() + network.type.slice(1)
      setCurrentNetworkName(networkName)
    }
  }, [isPopup])

  useEffect(() => {
    if (obsidionRpcService) return
    setObsidionRpcService(new ObsidionRpcService(uiManager))
  }, [obsidionRpcService, uiManager])

  console.log("rpcService.queue:", obsidionRpcService?.queue)

  useEffect(() => {
    if (!uiManager) return
    uiManager.on("stateChanged", setUiState)
    return () => {
      uiManager.removeListener("stateChanged", setUiState)
    }
  }, [uiManager])

  useEffect(() => {
    if (hasAttemptedJoin || !obsidionRpcService || !pxe) return

    if (isPopup) {
      // Get URI from query parameters on page load
      const uriParam = searchParams.get("uri")
      console.log("uriParam", uriParam)
      if (uriParam) {
        setConnectionString(uriParam)
        console.log("Connection string:", uriParam)
        handleJoinBridge(obsidionRpcService, uriParam, true)
        setHasAttemptedJoin(true)
      } else {
        const storedConnectionString = localStorage.getItem("obsidion-connection-url")
        console.log("storedConnectionString", storedConnectionString)
        if (storedConnectionString) {
          handleJoinBridge(obsidionRpcService, storedConnectionString, false)
          setHasAttemptedJoin(true)
        }
      }
    } else {
      const storedConnectionString =
        connectionString !== "" ? connectionString : localStorage.getItem("obsidion-connection-url")
      console.log("storedConnectionString", storedConnectionString)
      if (!bridge && storedConnectionString) {
        handleJoinBridge(obsidionRpcService, storedConnectionString, false)
        setHasAttemptedJoin(true)
      }
    }
  }, [searchParams, obsidionRpcService, bridge, pxe, connectionString, isPopup])

  const handleJoinBridge = async (
    obsidionRpcService: ObsidionRpcService,
    connectionString: string,
    newConnection: boolean,
  ) => {
    console.log("handleJoinBridge", connectionString, "newConnection", newConnection)
    setJoinStatus("joining")
    // setIsSecureChannelEstablished(false)
    try {
      const connectionState = await getConnectionState("joiner")
      console.log("connectionState", connectionState)
      const willResume = connectionState.connected && isRefreshed() && !newConnection
      //  const willResume = connectionState.connected && isRefreshed()
      console.log("willResume", willResume)
      const bridge = await Bridge.join(connectionString, {
        keyPair: connectionState.keyPair,
        resume: willResume,
      })
      setBridge(bridge)
      console.log("Bridge joined successfully", bridge)
      setJoinStatus("connected")

      // Save remote public key. if not found, fetch it from local storage
      const remotePublicKey = bridge.getRemotePublicKey()
      if (remotePublicKey) {
        await saveRemotePublicKey(remotePublicKey, "joiner")
      }

      if (isPopup && willResume) {
        console.log("sending popup_ready")
        await bridge.sendMessage("popup_ready", undefined)
      }

      // Listen for messages
      bridge.onMessage(async (message) => {
        // setMessages((prev) => [...prev, `Received: ${JSON.stringify(message)}`])
        console.log("Message received:", message)

        if (message.method === "DISCONNECT") {
          console.log("Received DISCONNECT message")
          destroy()
          return
        }

        if (message.method === "WALLET_RPC" && message.params) {
          console.log("Received WALLET_RPC:", message.params)

          // Get the embedded RPC request
          const { id, method: rpcMethod, params } = message.params

          if (!rpcMethod) {
            console.error("Invalid WALLET_RPC format - missing method:", message)
            return
          }

          if ((isPopup && rpcMethod === "aztec_call") || (!isPopup && rpcMethod !== "aztec_call"))
            return

          // Create properly formatted RPC request
          const rpcRequest: RpcRequest = {
            id: id,
            method: rpcMethod,
            params: params || [],
          }

          const topic = remotePublicKey
          console.log(`Handling RPC request on topic ${topic}:`, remotePublicKey)

          await obsidionRpcService.handleRpcRequest(rpcRequest, topic)
        } else {
          console.log("Non-RPC message:", message)
        }
      })

      // Listen for connection events
      bridge.onConnect(() => {
        console.log("Connected to bridge")
        setJoinStatus("connected")
      })

      bridge.onSecureChannelEstablished(() => {
        console.log("Secure channel established")
        console.log(
          "Secure channel established",
          `Remote public key: ${bridge.getRemotePublicKey()}`,
          `Local public key: ${bridge.getPublicKey()}`,
        )
        // setIsSecureChannelEstablished(true)
      })

      bridge.onError((error) => {
        console.log("Bridge error:", error)
        setJoinStatus("idle")
      })
    } catch (error: unknown) {
      console.error("Failed to join bridge:", error)
      console.log(`Error: ${error instanceof Error ? error.message : "Unknown error"}`)
      setJoinStatus("idle")
    }
  }

  const handleSendResponseToHost = async (
    bridge: BridgeInterface,
    requestId: string,
    result: any,
  ) => {
    console.log("handleSendResponseToHost", requestId, result)
    // if (!obsidionRpcService || !bridge) return
    if (!bridge) {
      console.log("bridge not found")
      return
    }

    console.log(`Sending response to app for request ${requestId}:`, result)

    const params = {
      id: requestId,
      jsonrpc: "2.0",
      result,
    } satisfies RpcResponse

    const message = {
      method: "rpc_response",
      params,
    }

    console.log("message", message)

    try {
      // wait 60 seconds
      // await new Promise((resolve) => setTimeout(resolve, 60000))
      return await bridge.sendMessage(message.method, message.params)
    } catch (error) {
      console.error("Error sending response:", error)
      return false
    }
  }

  const destroy = () => {
    setBridge(null)
    removeConnectionState("joiner")
  }

  return {
    bridge,
    connectionString,
    obsidionRpcService,
    currentNetworkName,
    uiState,
    uiManager,
    setUiState,
    handleSendResponseToHost,
  }
}

const saveKeyPair = async (keyPair: KeyPair, role: "creator" | "joiner") => {
  const parsedKeyPair = {
    privateKey: bytesToHex(keyPair.privateKey),
    publicKey: bytesToHex(keyPair.publicKey),
  }

  localStorage.setItem(`keyPair_${role}`, JSON.stringify(parsedKeyPair))
}

const getKeyPair = async (role: "creator" | "joiner") => {
  const keyPair = localStorage.getItem(`keyPair_${role}`)
  if (keyPair) {
    const parsedKeyPair = JSON.parse(keyPair)
    return {
      privateKey: hexToBytes(parsedKeyPair.privateKey),
      publicKey: hexToBytes(parsedKeyPair.publicKey),
    }
  }
  const newKeyPair = await generateECDHKeyPair()
  window.alert("newKeyPair just created")
  await saveKeyPair(newKeyPair, role)
  return newKeyPair
}

const saveRemotePublicKey = async (publicKey: string, role: "creator" | "joiner") => {
  localStorage.setItem(`remotePublicKey_${role}`, publicKey)
}

const getRemotePublicKeyFromLS = async (role: "creator" | "joiner") => {
  const remotePublicKey = localStorage.getItem(`remotePublicKey_${role}`)
  if (remotePublicKey) {
    return hexToBytes(remotePublicKey)
  }
  return null
}

type ConnectionState = {
  role: "creator" | "joiner"
  keyPair: KeyPair
  remotePublicKey: string | null
  connected: boolean
}

const getConnectionState = async (role: "creator" | "joiner"): Promise<ConnectionState> => {
  const keyPair = await getKeyPair(role)
  const remotePublicKey = await getRemotePublicKeyFromLS(role)
  if (remotePublicKey) {
    return {
      role,
      keyPair,
      remotePublicKey: bytesToHex(remotePublicKey),
      connected: true,
    }
  }
  return {
    role,
    keyPair,
    remotePublicKey: null,
    connected: false,
  }
}

// todo: store remote pub key in local storage
let refreshed = true
const isRefreshed = () => {
  const result = refreshed
  console.log("isRefreshed", result)
  refreshed = false
  return result
}
