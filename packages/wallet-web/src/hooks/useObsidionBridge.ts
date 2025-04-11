import { hexToBytes, bytesToHex } from "@noble/curves/abstract/utils"
import { BridgeInterface, Bridge, generateECDHKeyPair, KeyPair } from "@obsidion/bridge"
import { useEffect, useState } from "react"
import { useSearchParams } from "react-router-dom"
import {
  NetworkStorage,
  UIManager,
  UIState,
  ObsidionRpcService,
  RpcRequest,
  RpcResponse,
} from "src/backend"
import { useNetworkContext } from "src/contexts"

let hasAttemptedJoin = false

export function useObsidionBridge(isPopup: boolean) {
  const { pxe } = useNetworkContext()
  const [obsidionRpcService, setObsidionRpcService] = useState<ObsidionRpcService | null>(null)
  const [searchParams] = useSearchParams()
  const [connectionString, setConnectionString] = useState("")
  const [bridge, setBridge] = useState<BridgeInterface | null>(null)

  const [currentNetworkName, setCurrentNetworkName] = useState<string>("")
  const [uiState, setUiState] = useState<UIState>({ component: null })
  const [uiManager, setUiManager] = useState<UIManager | undefined>(undefined)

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
    if (!obsidionRpcService || !pxe || bridge) return

    // Get URI from query parameters on page load
    const uriParam = searchParams.get("uri")
    console.log("uriParam", uriParam)

    if (isPopup && uriParam) {
      setConnectionString(uriParam)
      console.log("Connection string:", uriParam)
      handleJoinBridge(obsidionRpcService, uriParam, true)
    } else {
      loadBridge(obsidionRpcService)
    }
  }, [searchParams, obsidionRpcService, bridge, pxe, connectionString, isPopup])

  const loadBridge = async (obsidionRpcService?: ObsidionRpcService) => {
    if (!obsidionRpcService) {
      obsidionRpcService = new ObsidionRpcService()
      setObsidionRpcService(obsidionRpcService)
    }

    const storedConnectionString =
      connectionString !== "" ? connectionString : localStorage.getItem("obsidion-connection-url")
    console.log("storedConnectionString", storedConnectionString)
    if (storedConnectionString) {
      handleJoinBridge(obsidionRpcService, storedConnectionString, false)
    }
  }

  const handleJoinBridge = async (
    obsidionRpcService: ObsidionRpcService,
    connectionString: string,
    newConnection: boolean,
  ) => {
    console.log("handleJoinBridge", connectionString, "newConnection", newConnection)
    try {
      if (hasAttemptedJoin) return
      hasAttemptedJoin = true
      const connectionState = await getConnectionState("joiner")
      console.log("connectionState", connectionState)
      const resume = connectionState.connected && !newConnection
      console.log("resume", resume)
      const bridgeJoinner = await Bridge.join(connectionString, {
        keyPair: connectionState.keyPair,
        resume,
      })
      setBridge(bridgeJoinner)
      console.log("Bridge joined successfully", bridgeJoinner)

      // Save remote public key. if not found, fetch it from local storage
      const remotePublicKey = bridgeJoinner.getRemotePublicKey()
      if (remotePublicKey) {
        await saveRemotePublicKey(remotePublicKey, "joiner")
      }

      // Listen for messages
      bridgeJoinner.onMessage(async (message) => {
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
      bridgeJoinner.onConnect(async () => {
        console.log("Connected to bridge")
        if (isPopup && resume) {
          console.log("sending popup_ready")
          await bridgeJoinner.sendMessage("popup_ready", undefined)
        }
      })

      bridgeJoinner.onSecureChannelEstablished(() => {
        console.log("Secure channel established")
      })

      bridgeJoinner.onError((error) => {
        console.log("Bridge error:", error)
      })
    } catch (error: unknown) {
      console.error("Failed to join bridge:", error)
      console.log(`Error: ${error instanceof Error ? error.message : "Unknown error"}`)
    } finally {
      hasAttemptedJoin = false
    }
  }

  const handleSendResponseToHost = async (
    bridge: BridgeInterface,
    requestId: string,
    result: any,
  ) => {
    console.log("handleSendResponseToHost", requestId, result)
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
      return await bridge.sendMessage(message.method, message.params)
    } catch (error) {
      console.error("Error sending response:", error)
      return false
    }
  }

  const destroy = () => {
    setBridge(null)
    obsidionRpcService?.destroy()
    localStorage.removeItem("obsidion-connection-url")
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
    loadBridge,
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

export const removeConnectionState = async (role: "creator" | "joiner") => {
  localStorage.removeItem(`keyPair_${role}`)
  localStorage.removeItem(`remotePublicKey_${role}`)
}
