import { useState, useCallback, useRef, useEffect } from "react"
import { useAccountContext } from "src/contexts"
import { useEmail } from "./useEmail"
import { CredentialResponse } from "@react-oauth/google"
import { getEmailHashFromJwt, proveJwt } from "@obsidion/kernel"
import { ACCOUNT_ADDRESS_SALT } from "src/utils"
import { Bridge, BridgeInterface } from "@obsidion/bridge"
import { ConnectionStorage } from "src/backend"

// Default bridge connection string - update this when you start the bridge server
// Copy the connection string from the server console output
//TODO: make this not have the to be hardcoded
const DEFAULT_RECOVERY_BRIDGE_CONNECTION_STRING =
  "obsidion:0215e467835a4601e0ef30ab634e9608b442f587a20f050e4e83ec46fb7b69e2bc?d=https://recovery-service"

interface RecoveryResult {
  success: boolean
  message: string
  masterKey?: string
  salt?: number | string
  recoveryMethod?: string
  error?: string
}

interface AddRecoveryResult {
  success: boolean
  message: string
  teeId?: string
  error?: string
}

// Global flag to prevent multiple simultaneous join attempts (like useObsidionBridge)
let hasAttemptedRecoveryJoin = false

// Global bridge storage to persist across component mounts/unmounts
let globalRecoveryBridges: Map<string, BridgeInterface> = new Map()
let globalSecureChannels: Map<string, boolean> = new Map()

// Utility function to clear all recovery-related connection storage
const clearRecoveryConnectionStorage = () => {
  const allStates = ConnectionStorage.getAllConnectionStates()
  const recoveryConnections = Object.keys(allStates).filter(
    (conn) => conn.includes("recovery-service") || conn.includes("localhost"),
  )

  recoveryConnections.forEach((connectionString) => {
    ConnectionStorage.removeConnectionState(connectionString)
  })

  // Also clear global keypair to force fresh start
  ConnectionStorage.removeGlobalKeyPair()
}

export const useRecoveryBridge = () => {
  const [isProcessing, setIsProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [isConnected, setIsConnected] = useState(false)
  const [isConnecting, setIsConnecting] = useState(false)
  const { kernelAccount } = useAccountContext()
  const { processGoogleCredential } = useEmail()

  // Use Map pattern like useObsidionBridge for multiple connection support
  // Initialize with global state to maintain connections across component unmounts
  const [bridges, setBridges] = useState<Map<string, BridgeInterface>>(
    () => new Map(globalRecoveryBridges),
  )
  const [secureChannels, setSecureChannels] = useState<Map<string, boolean>>(
    () => new Map(globalSecureChannels),
  )
  const initialLoadComplete = useRef<boolean>(false)

  // Sync local state with global state
  useEffect(() => {
    globalRecoveryBridges = new Map(bridges)
  }, [bridges])

  useEffect(() => {
    globalSecureChannels = new Map(secureChannels)
  }, [secureChannels])

  // Update connection status based on bridges and secure channels
  useEffect(() => {
    const hasActiveBridge = bridges.size > 0
    const hasActiveSecureChannel = Array.from(secureChannels.values()).some((ready) => ready)
    setIsConnected(hasActiveBridge && hasActiveSecureChannel)
  }, [bridges, secureChannels])

  // Helper function to wait for callback resolution
  const waitForCallback = <T = any,>(callback: (fn: (value?: T) => void) => void): Promise<T> => {
    return new Promise<T>((resolve) => {
      callback((value?: T) => resolve(value!))
    })
  }

  // Helper function for bridge communication with timeout
  const sendBridgeMessage = (
    connectionString: string | null,
    method: string,
    params: any,
  ): Promise<any> => {
    return new Promise((resolve, reject) => {
      // If no specific connection string provided, use the first available one
      let targetConnectionString = connectionString
      if (!targetConnectionString) {
        const availableConnections = Array.from(bridges.keys()).filter(
          (conn) => secureChannels.get(conn) === true,
        )
        if (availableConnections.length === 0) {
          reject(new Error("No active bridge connections available"))
          return
        }
        targetConnectionString = availableConnections[0]
      }

      const bridge = bridges.get(targetConnectionString)
      const isSecureChannelReady = secureChannels.get(targetConnectionString)

      if (!bridge) {
        reject(new Error("Bridge not found for connection"))
        return
      }

      if (!isSecureChannelReady) {
        reject(new Error("Secure channel not ready"))
        return
      }

      const messageId = Math.random().toString(36).substring(7)

      const timeout = setTimeout(() => {
        reject(new Error("Bridge message timeout"))
      }, 60000) // 15 second timeout

      const cleanup = bridge.onSecureMessage((response: any) => {
        // Handle RECOVERY_RESPONSE messages with nested response structure
        if (response.method === "RECOVERY_RESPONSE" && response.params?.id === messageId) {
          clearTimeout(timeout)
          if (typeof cleanup === "function") {
            cleanup() // Remove the listener
          }
          resolve(response.params) // Return the params which contains the actual response
        } else {
          console.log(`⏭️ Ignoring non-matching response for ${messageId}:`, response)
        }
      })

      try {
        bridge.sendMessage("RECOVERY_REQUEST", {
          id: messageId,
          method,
          params,
        })
      } catch (error) {
        clearTimeout(timeout)
        if (typeof cleanup === "function") {
          cleanup()
        }
        reject(error)
      }
    })
  }

  // Enhanced bridge connection using ConnectionStorage patterns (Map-based like useObsidionBridge)
  const handleJoinRecoveryBridge = useCallback(
    async (connectionString: string, newConnection: boolean = false): Promise<boolean> => {
      // Check if already connected to this specific connection string
      if (bridges.has(connectionString) && secureChannels.get(connectionString)) {
        return true
      }

      // Also check if this connection exists globally but not in local state
      const globalBridge = globalRecoveryBridges.get(connectionString)
      const globalSecure = globalSecureChannels.get(connectionString)
      if (globalBridge && globalSecure) {
        setBridges((prev) => new Map(prev).set(connectionString, globalBridge))
        setSecureChannels((prev) => new Map(prev).set(connectionString, globalSecure))
        return true
      }

      // Check if a connection attempt is already in progress (global flag like useObsidionBridge)
      if (hasAttemptedRecoveryJoin) {
        return false
      }

      // Additional check: if we're already connecting, don't start another attempt
      if (isConnecting) {
        return false
      }

      try {
        hasAttemptedRecoveryJoin = true
        setIsConnecting(true)

        // Small delay to prevent rapid-fire connection attempts
        await new Promise((resolve) => setTimeout(resolve, 100))

        // Get connection state and key pair from storage
        const connectionState = ConnectionStorage.getConnectionState(connectionString)
        let keyPair = ConnectionStorage.getGlobalKeyPair()

        // Resume logic: always try to resume if we have connection state
        // This handles the case where browser refreshed but server still has the connection
        const resume = connectionState?.remotePublicKey !== null && !newConnection

        const bridge = await Bridge.join(connectionString, {
          keyPair: keyPair ?? undefined,
          resume,
        })

        console.log("✅ Bridge.join completed for recovery service")

        // Add bridge to map
        setBridges((prev) => new Map(prev).set(connectionString, bridge))

        // Setup bridge event handlers
        bridge.onConnect(async () => {
          console.log("🔌 Recovery bridge connected")

          // If we're resuming an existing connection, send a ready message
          if (resume) {
            console.log("📤 Sending browser_ready for resumed connection")
            try {
              await bridge.sendMessage("browser_ready", { type: "recovery_resume" })
            } catch (error) {
              console.error("❌ Failed to send browser_ready:", error)
            }
          }
        })

        bridge.onSecureChannelEstablished(async () => {
          console.log("🔐 Recovery bridge secure channel established for:", connectionString)

          // For resumed connections, the secure channel might already be established
          // In that case, we might get this event immediately or not at all
          if (!resume) {
            // New connection - send client_ready handshake
            try {
              await bridge.sendMessage("client_ready", { type: "recovery_browser" })
              console.log("📤 Sent client_ready handshake for new connection")
            } catch (error) {
              console.error("❌ Failed to send client_ready handshake:", error)
            }
          } else {
            console.log("🔄 Resumed connection - secure channel may already be established")
            // For resumed connections, we might need to send a different message
            // or the secure channel might already be ready
          }

          // Store global key pair if we don't have one
          if (!ConnectionStorage.getGlobalKeyPair()) {
            ConnectionStorage.setGlobalKeyPair(bridge.getKeyPair())
          }

          // Store/update connection state
          await ConnectionStorage.setRemotePublicKey(
            bridge.connectionString,
            bridge.getRemotePublicKey(),
          )

          // Update our state
          setSecureChannels((prev) => new Map(prev).set(connectionString, true))
          setIsConnecting(false)

          console.log("✅ Recovery bridge fully connected and ready!")
        })

        bridge.onSecureMessage(async (message: any) => {
          console.log("📨 Recovery bridge secure message:", message)

          // Handle server handshake response
          if (message.method === "server_ready") {
            console.log("👋 Server handshake confirmed:", message.params)
            return
          }

          // Other secure messages are handled by sendBridgeMessage promises
        })

        bridge.onError((error: any) => {
          console.error("❌ Recovery bridge error:", error)

          // Don't treat handshake errors as fatal - they're expected during reconnection
          if (
            error &&
            typeof error === "string" &&
            (error.includes("Secure channel already established") ||
              error.includes("ignoring handshake") ||
              (error.includes("Origin") && error.includes("does not match")))
          ) {
            console.log("🔄 Ignoring expected reconnection error:", error)
            // Don't remove the bridge from state for these errors
            return
          }

          // For other errors, clean up the bridge
          setError("Recovery bridge connection error")

          // Remove from maps
          setBridges((prev) => {
            const newMap = new Map(prev)
            newMap.delete(connectionString)
            return newMap
          })
          setSecureChannels((prev) => {
            const newMap = new Map(prev)
            newMap.delete(connectionString)
            return newMap
          })

          setIsConnecting(false)
        })

        bridge.onDisconnect(() => {
          console.log("🔌 Recovery bridge disconnected")

          // Remove from maps
          setBridges((prev) => {
            const newMap = new Map(prev)
            newMap.delete(connectionString)
            return newMap
          })
          setSecureChannels((prev) => {
            const newMap = new Map(prev)
            newMap.delete(connectionString)
            return newMap
          })

          setIsConnecting(false)
        })

        // Wait for connection first
        await waitForCallback(bridge.onConnect)
        console.log("🔌 Recovery bridge connected, checking secure channel...")

        // For resumed connections, the secure channel might already be ready
        // Check if it's already established
        if (bridge.isSecureChannelEstablished && bridge.isSecureChannelEstablished()) {
          console.log("✅ Secure channel already established for resumed connection")

          // Update our state immediately
          setSecureChannels((prev) => new Map(prev).set(connectionString, true))
          setIsConnecting(false)

          // Store connection info
          if (!ConnectionStorage.getGlobalKeyPair()) {
            ConnectionStorage.setGlobalKeyPair(bridge.getKeyPair())
          }
          await ConnectionStorage.setRemotePublicKey(
            bridge.connectionString,
            bridge.getRemotePublicKey(),
          )

          console.log("✅ Recovery bridge fully reconnected!")
          return true
        } else {
          // Wait for secure channel establishment with timeout
          try {
            await Promise.race([
              waitForCallback(bridge.onSecureChannelEstablished),
              new Promise((_, reject) =>
                setTimeout(
                  () => reject(new Error("Secure channel timeout - is recovery service running?")),
                  10000,
                ),
              ),
            ])

            return true
          } catch (error) {
            console.error("❌ Secure channel failed:", error)
            bridge.close()
            throw new Error(
              "Secure channel required for recovery service - ensure bridge server is running",
            )
          }
        }
      } catch (error) {
        console.error("❌ Failed to join recovery bridge:", error)
        setError("Failed to connect to recovery service - ensure bridge server is running")
        setIsConnecting(false)
        return false
      } finally {
        hasAttemptedRecoveryJoin = false
      }
    },
    [bridges, secureChannels],
  )

  // Load existing recovery bridge connections on mount (like useObsidionBridge)
  useEffect(() => {
    if (initialLoadComplete.current) {
      console.log("⏭️ Initial load already complete, skipping loadRecoveryBridges")
      return
    }

    const loadRecoveryBridges = async () => {
      // Clean up expired connections first
      const cleanedUpConnections = ConnectionStorage.cleanupExpiredConnections()
      console.log("🧹 Cleaned up expired connections:", cleanedUpConnections)

      // Clean up any bridge state for the expired connections
      cleanedUpConnections.forEach((connectionString) => {
        if (bridges.has(connectionString)) {
          console.log(`Removing bridge state for expired connection: ${connectionString}`)
          setBridges((prev) => {
            const newMap = new Map(prev)
            newMap.delete(connectionString)
            return newMap
          })
        }
      })

      // Get resumable recovery connections
      const resumableConnections = await ConnectionStorage.getResumableConnections()
      const recoveryConnections = resumableConnections.filter((conn) =>
        conn.includes("recovery-service"),
      )

      // If we have multiple recovery connections, clean up older ones and keep only the most recent
      if (recoveryConnections.length > 1) {
        const sortedConnections = recoveryConnections
          .map((conn) => ({
            connectionString: conn,
            state: ConnectionStorage.getConnectionState(conn),
          }))
          .filter((item) => item.state)
          .sort((a, b) => b.state!.lastConnected - a.state!.lastConnected)

        // Clean up older connections (keep only the most recent)
        sortedConnections.slice(1).forEach((item) => {
          console.log("🧹 Cleaning up old recovery connection:", item.connectionString)
          ConnectionStorage.removeConnectionState(item.connectionString)
        })

        // Use only the most recent connection
        const mostRecentConnection = sortedConnections[0]?.connectionString
        if (mostRecentConnection) {
          console.log("🔄 Resuming most recent recovery connection...")
          try {
            const success = await handleJoinRecoveryBridge(mostRecentConnection, false) // false = resume existing
            console.log("✅ Recovery connection resume result:", success)
          } catch (error) {
            console.error("❌ Failed to resume recovery connection:", error)
          }
        }
      } else if (recoveryConnections.length === 1) {
        console.log("🔄 Resuming existing recovery connection...")
        try {
          const success = await handleJoinRecoveryBridge(recoveryConnections[0], false) // false = resume existing
          console.log("✅ Recovery connection resume result:", success)
        } catch (error) {
          console.error("❌ Failed to resume recovery connection:", error)
        }
      } else {
        console.log("📋 No existing recovery connections to resume")
      }

      initialLoadComplete.current = true
    }

    loadRecoveryBridges()
  }, [])

  // Cleanup on unmount - bridges persist in global storage
  useEffect(() => {
    return () => {
      // Bridges persist in global storage for resumption
      // Just reset component-specific state
      setIsConnecting(false)
      // Reset the global flag when component unmounts
      hasAttemptedRecoveryJoin = false
    }
  }, [])

  // Connect to the recovery bridge
  const connectToBridge = useCallback(
    async (connectionString?: string): Promise<boolean> => {
      const bridgeConnectionString = connectionString || DEFAULT_RECOVERY_BRIDGE_CONNECTION_STRING

      // Check if already connected to this specific connection string
      if (bridges.has(bridgeConnectionString) && secureChannels.get(bridgeConnectionString)) {
        console.log("✅ Recovery bridge already connected and ready")
        return true
      }

      // Check if currently connecting
      if (isConnecting) {
        console.log("⏳ Recovery bridge connection already in progress")
        return false
      }

      return await handleJoinRecoveryBridge(bridgeConnectionString, true)
    },
    [handleJoinRecoveryBridge, isConnecting, bridges, secureChannels],
  )

  // Disconnect from bridge
  const disconnectFromBridge = useCallback(
    (connectionString?: string) => {
      if (connectionString) {
        // Disconnect specific bridge
        const bridge = bridges.get(connectionString)
        if (bridge) {
          console.log("🔌 Disconnecting recovery bridge:", connectionString)
          ConnectionStorage.removeConnectionState(connectionString)
          bridge.close()

          setBridges((prev) => {
            const newMap = new Map(prev)
            newMap.delete(connectionString)
            globalRecoveryBridges.delete(connectionString)
            return newMap
          })
          setSecureChannels((prev) => {
            const newMap = new Map(prev)
            newMap.delete(connectionString)
            globalSecureChannels.delete(connectionString)
            return newMap
          })

          console.log("✅ Recovery bridge disconnected")
        }
      } else {
        // Disconnect all bridges
        console.log("🔌 Disconnecting all recovery bridges...")
        bridges.forEach((bridge, connStr) => {
          ConnectionStorage.removeConnectionState(connStr)
          bridge.close()
        })
        setBridges(new Map())
        setSecureChannels(new Map())
        globalRecoveryBridges.clear()
        globalSecureChannels.clear()
        console.log("✅ All recovery bridges disconnected")
      }

      setIsConnecting(false)
    },
    [bridges],
  )

  // Recover account using JWT
  const recoverWithJWT = useCallback(
    async (
      credentialResponse: CredentialResponse,
      expectedNonce?: string,
    ): Promise<RecoveryResult> => {
      if (!credentialResponse.credential) {
        return { success: false, message: "No credential received", error: "No credential" }
      }

      // Ensure bridge is connected and secure channel is ready
      if (!isConnected || !Array.from(secureChannels.values()).some((ready) => ready)) {
        if (!(await connectToBridge())) {
          return {
            success: false,
            message: "Failed to connect to recovery service - ensure bridge server is running",
            error: "Connection failed",
          }
        }
      }

      setIsProcessing(true)
      setError(null)
      setSuccess(null)

      try {
        // Process the Google JWT
        const processedJwt = await processGoogleCredential(credentialResponse.credential)
        if (!processedJwt || !expectedNonce) {
          throw new Error("Failed to process Google credential")
        }
        //prove the jwt
        const prover = new proveJwt()
        const proof = await prover.proveJwt(credentialResponse.credential, expectedNonce)
        console.log("proof", proof)
        if (!proof) {
          throw new Error("Failed to prove JWT")
        }

        const result = await sendBridgeMessage(null, "RECOVER_JWT", {
          proof: proof.proofData,
          expectedNonce,
        })

        if (!result.success) {
          throw new Error(result.error || "Failed to recover account")
        }

        setSuccess("Account recovered successfully!")
        return {
          success: true,
          message: "Account recovered successfully!",
          masterKey: result.result.masterKey,
          salt: result.result.salt,
          recoveryMethod: result.result.recoveryMethod,
        }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : "Unknown error"
        setError(errorMessage)
        return { success: false, message: errorMessage, error: errorMessage }
      } finally {
        setIsProcessing(false)
      }
    },
    [processGoogleCredential, isConnected, connectToBridge],
  )

  // Get recovery service info (TESTING ONLY)
  const getRecoveryServiceInfo = useCallback(async () => {
    // Only work if already connected - don't auto-connect to prevent race conditions
    if (!isConnected || !Array.from(secureChannels.values()).some((ready) => ready)) {
      console.log(
        "❌ getRecoveryServiceInfo - Not connected, returning null instead of auto-connecting",
      )
      return null // Return null instead of throwing to avoid auto-connect race conditions
    }

    try {
      console.log("📤 getRecoveryServiceInfo - Sending GET_TEE_INFO request")
      const result = await sendBridgeMessage(null, "GET_TEE_INFO", {})
      if (!result.success) {
        throw new Error(result.error || "Failed to get TEE info")
      }
      console.log("✅ getRecoveryServiceInfo - Success:", result.result)
      return result.result
    } catch (err) {
      console.error("❌ getRecoveryServiceInfo - Failed:", err)
      throw err
    }
  }, [isConnected, bridges.size, secureChannels])

  // Clear recovery service data (TESTING ONLY)
  const clearRecoveryData = useCallback(async () => {
    // Ensure bridge is connected and secure channel is ready
    if (!isConnected || !Array.from(secureChannels.values()).some((ready) => ready)) {
      if (!(await connectToBridge())) {
        throw new Error("Failed to connect to recovery service - ensure bridge server is running")
      }
    }

    try {
      const result = await sendBridgeMessage(null, "CLEAR_DATA", {})
      if (!result.success) {
        throw new Error(result.error || "Failed to clear data")
      }
      return result.result
    } catch (err) {
      console.error("Failed to clear recovery data:", err)
      throw err
    }
  }, [isConnected, connectToBridge, secureChannels])

  const resetState = useCallback(() => {
    setError(null)
    setSuccess(null)
  }, [])

  // Development helper to force clear recovery connections
  const clearAllRecoveryConnections = useCallback(() => {
    if (import.meta.env.DEV) {
      clearRecoveryConnectionStorage()
      // Also clear from current state
      setBridges(new Map())
      setSecureChannels(new Map())
      setIsConnecting(false)
      console.log("✅ Cleared all recovery connections")
    }
  }, [])

  // Recover account using ZKPassport
  const recoverWithZKPassport = useCallback(
    async (firstName: string, lastName: string, dob: string): Promise<RecoveryResult> => {
      if (!firstName || !lastName || !dob) {
        return {
          success: false,
          message: "First name, last name, and date of birth are required",
          error: "Missing data",
        }
      }

      // Ensure bridge is connected and secure channel is ready
      if (!isConnected || !Array.from(secureChannels.values()).some((ready) => ready)) {
        if (!(await connectToBridge())) {
          return {
            success: false,
            message: "Failed to connect to recovery service - ensure bridge server is running",
            error: "Connection failed",
          }
        }
      }

      setIsProcessing(true)
      setError(null)
      setSuccess(null)

      try {
        const result = await sendBridgeMessage(null, "RECOVER_PASSPORT", {
          firstName,
          lastName,
          dob,
        })

        if (!result.success) {
          throw new Error(result.error || "Failed to recover account with ZKPassport")
        }

        setSuccess("Account recovered successfully with ZKPassport!")
        return {
          success: true,
          message: "Account recovered successfully with ZKPassport!",
          masterKey: result.result.masterKey,
          salt: result.result.salt,
          recoveryMethod: result.result.recoveryMethod,
        }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : "Unknown error"
        setError(errorMessage)
        return { success: false, message: errorMessage, error: errorMessage }
      } finally {
        setIsProcessing(false)
      }
    },
    [isConnected, connectToBridge],
  )

  // Internal function for adding zkJWT recovery - no useCallback needed since it's internal
  const addRecoveryZKJWT = async (
    credentialResponse: CredentialResponse,
  ): Promise<AddRecoveryResult> => {
    if (!kernelAccount) {
      return { success: false, message: "No account logged in", error: "No account" }
    }

    if (!credentialResponse.credential) {
      return { success: false, message: "No credential received", error: "No credential" }
    }

    try {
      // Process the Google JWT
      console.log("🔄 Processing Google credential...")
      const processedJwt = await processGoogleCredential(credentialResponse.credential)
      if (!processedJwt) {
        throw new Error("Failed to process Google credential")
      }

      const recoveryIdentifier = await getEmailHashFromJwt(credentialResponse.credential)
      const recoveryIdentifierHex = `0x${recoveryIdentifier.toString(16).padStart(64, "0")}`

      const teeInfoResult = await sendBridgeMessage(null, "GET_TEE_INFO", {})
      if (!teeInfoResult.success) {
        throw new Error("Failed to get TEE info")
      }
      console.log("✅ TEE info obtained:", teeInfoResult.result.teeId)

      const accountId = kernelAccount.getAddress().toString()
      const masterKey = kernelAccount.getSecretKey().toString()
      const recoveryMethod = "zkJWT"

      console.log("🔄 Sending ADD_RECOVERY request for zkJWT...")
      const result = await sendBridgeMessage(null, "ADD_RECOVERY", {
        accountId,
        masterKey,
        recoveryMethod,
        recoveryIdentifier: recoveryIdentifierHex,
        jwt: credentialResponse.credential,
        teeId: teeInfoResult.result.teeId,
        salt: ACCOUNT_ADDRESS_SALT,
      })
      console.log("📥 ADD_RECOVERY response:", result)

      if (!result.success) {
        throw new Error(result.error || "Failed to add zkJWT recovery method")
      }

      return { success: true, message: result.result.message, teeId: result.result.teeId }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Unknown error"
      throw new Error(errorMessage)
    }
  }

  // Internal function for adding ZKPassport recovery
  const addRecoveryZKPassport = async (
    contractProofData: any,
    zkID: bigint,
  ): Promise<AddRecoveryResult> => {
    if (!kernelAccount) {
      return { success: false, message: "No account logged in", error: "No account" }
    }

    if (!contractProofData) {
      return {
        success: false,
        message: "No contract proof data provided",
        error: "No proof data",
      }
    }

    try {
      const teeInfoResult = await sendBridgeMessage(null, "GET_TEE_INFO", {})
      if (!teeInfoResult.success) {
        throw new Error("Failed to get TEE info")
      }
      console.log("✅ TEE info obtained:", teeInfoResult.result.teeId)

      const accountId = kernelAccount.getAddress().toString()
      const masterKey = kernelAccount.getSecretKey().toString()
      const recoveryMethod = "zkPassport"

      console.log("🔄 Sending ADD_RECOVERY request for ZKPassport...")
      const result = await sendBridgeMessage(null, "ADD_RECOVERY", {
        accountId,
        masterKey,
        recoveryMethod,
        recoveryIdentifier: zkID.toString(), // Using zkID as identifier for now
        jwt: null, // No JWT for ZKPassport
        teeId: teeInfoResult.result.teeId,
        salt: ACCOUNT_ADDRESS_SALT,
        verification: {
          proofs: contractProofData.proofs,
        },
      })
      console.log("📥 ADD_RECOVERY response:", result)

      if (!result.success) {
        throw new Error(result.error || "Failed to add ZKPassport recovery method")
      }

      return { success: true, message: result.result.message, teeId: result.result.teeId }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Unknown error"
      throw new Error(errorMessage)
    }
  }

  // Main dispatcher function for adding recovery methods
  const addRecoveryMethod = useCallback(
    async (
      recoveryType: "zkJWT" | "zkPassport",
      params: { credentialResponse?: CredentialResponse; contractProofData?: any; zkID?: bigint },
    ): Promise<AddRecoveryResult> => {
      console.log(`🚀 Starting addRecoveryMethod for ${recoveryType}...`)

      if (!kernelAccount) {
        return { success: false, message: "No account logged in", error: "No account" }
      }

      // Ensure bridge is connected and secure channel is ready
      if (!isConnected || !Array.from(secureChannels.values()).some((ready) => ready)) {
        console.log("addRecoveryMethod - Calling connectToBridge")
        if (!(await connectToBridge())) {
          console.log(" Failed to connect to bridge")
          return {
            success: false,
            message: "Failed to connect to recovery service - ensure bridge server is running",
            error: "Connection failed",
          }
        }
      } else {
        console.log("✅ addRecoveryMethod - Bridge already ready, skipping connection")
      }

      console.log("✅ Bridge ready, processing recovery method...")
      setIsProcessing(true)
      setError(null)
      setSuccess(null)

      try {
        let result: AddRecoveryResult

        switch (recoveryType) {
          case "zkJWT":
            if (!params.credentialResponse) {
              throw new Error("Credential response is required for zkJWT recovery")
            }
            result = await addRecoveryZKJWT(params.credentialResponse)
            break

          case "zkPassport":
            if (!params.contractProofData || !params.zkID) {
              throw new Error("Contract proof data and zkID are required for zkPassport recovery")
            }
            result = await addRecoveryZKPassport(params.contractProofData, params.zkID)
            break

          default:
            throw new Error(`Unsupported recovery type: ${recoveryType}`)
        }

        if (result.success) {
          setSuccess(result.message)
        }
        return result
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : "Unknown error"
        setError(errorMessage)
        return { success: false, message: errorMessage, error: errorMessage }
      } finally {
        setIsProcessing(false)
      }
    },
    [kernelAccount, isConnected, connectToBridge, addRecoveryZKJWT, addRecoveryZKPassport],
  )

  return {
    isProcessing,
    error,
    success,
    isConnected,
    isConnecting,
    connectToBridge,
    disconnectFromBridge,
    addRecoveryMethod,
    recoverWithJWT,
    recoverWithZKPassport,
    getRecoveryServiceInfo,
    clearRecoveryData,
    resetState,
    clearAllRecoveryConnections, // Development helper
  }
}
