import { Bridge, type BridgeInterface } from "@obsidion/bridge"
import MasterKeyStore from "./keyStore.js"
import { getEmailHashFromJwt } from "@obsidion/kernel"
import { proveJwt } from "./services/proveJwt.js"

export class RecoveryBridgeServer {
  private bridge: BridgeInterface | null = null
  private connectedClients: Set<string> = new Set()
  private messageHandlers: Map<string, (message: any) => void> = new Map()

  async start() {
    console.log("🔗 Starting Recovery Bridge Server...")

    try {
      // Create bridge creator (acts as server)
      this.bridge = await Bridge.create({
        origin: "https://recovery-service",
      })

      console.log("✅ Bridge created successfully")
      console.log(`📋 Connection String: ${this.bridge.connectionString}`)
      console.log("📝 Copy this connection string to your tests/clients")

      // Handle incoming connections
      this.setupConnectionHandlers()

      return this.bridge.connectionString
    } catch (error) {
      console.error("❌ Failed to create bridge:", error)
      throw error
    }
  }

  private setupConnectionHandlers() {
    if (!this.bridge) return

    // Handle initial connection (before secure channel)
    this.bridge.onConnect(() => {
      console.log(`🔌 Client connected`)
      console.log(`Bridge connected status: ${this.bridge?.isBridgeConnected?.()}`)
    })

    // Handle secure channel establishment
    this.bridge.onSecureChannelEstablished(() => {
      console.log(`🔐 Secure channel established with client`)
      console.log(`Secure channel status: ${this.bridge?.isSecureChannelEstablished?.()}`)
    })

    // Handle secure messages (after secure channel is established)
    this.bridge.onSecureMessage(async (message: any) => {
      console.log(`📨 Received secure message:`, message)

      // Handle handshake messages - be more tolerant of duplicate handshakes
      if (message.method === "client_ready") {
        console.log(`👋 Client handshake received, type: ${message.params?.type}`)

        // Always respond to handshake, even if we've seen this client before
        // This is important for browser refresh scenarios
        try {
          await this.bridge!.sendMessage("server_ready", {
            status: "ready",
            teeId: MasterKeyStore.getTeeId(),
            timestamp: Date.now(),
            clientType: message.params?.type || "unknown",
          })
          console.log(
            `✅ Sent server_ready response to ${message.params?.type || "unknown"} client`,
          )
        } catch (error) {
          console.error(`❌ Failed to send server_ready:`, error)
          // Don't return here - we want to continue processing even if handshake response fails
        }
        return
      }

      // Handle browser ready messages for resumed connections
      if (message.method === "browser_ready") {
        console.log(`🔄 Browser resume message received, type: ${message.params?.type}`)

        // Acknowledge the resume
        try {
          await this.bridge!.sendMessage("server_ready", {
            status: "resumed",
            teeId: MasterKeyStore.getTeeId(),
            timestamp: Date.now(),
            clientType: message.params?.type || "unknown",
          })
          console.log(
            `✅ Sent server_ready resume response to ${message.params?.type || "unknown"} client`,
          )
        } catch (error) {
          console.error(`❌ Failed to send server_ready resume response:`, error)
        }
        return
      }

      // Handle wrapped RECOVERY_REQUEST messages (from tests and browser)
      if (message.method === "RECOVERY_REQUEST" && message.params) {
        console.log(`🔄 Processing wrapped RECOVERY_REQUEST:`, message.params)
        await this.handleRecoveryMessage(message.params)
        return
      }

      // Handle direct recovery messages (fallback)
      if (message.id && message.method) {
        console.log(`🔄 Processing direct recovery message:`, message)
        await this.handleRecoveryMessage(message)
        return
      }

      // Handle other secure messages
      console.log(`📝 Unhandled secure message: ${message.method || "unknown"}`)
    })

    // Handle disconnection
    this.bridge.onDisconnect(() => {
      console.log(`🔌 Client disconnected`)
      // Reset the bridge to allow new connections
      // This is important for browser refresh scenarios
      console.log(`🔄 Resetting bridge for new connections...`)
    })

    // Handle bridge errors - be more tolerant of handshake errors during reconnection
    this.bridge.onError((error: any) => {
      console.error(`❌ Bridge error:`, error)

      // Don't restart for handshake errors, as they're expected during reconnection attempts
      if (
        error &&
        typeof error === "string" &&
        (error.includes("Secure channel already established") ||
          error.includes("ignoring handshake"))
      ) {
        console.log(`🔄 Ignoring expected handshake error during reconnection: ${error}`)
        return
      }

      // For other errors, we might want to handle them differently
      console.log(`🚨 Unexpected bridge error that needs attention: ${error}`)
    })
  }

  private async handleRecoveryMessage(message: any) {
    const { id, method, params } = message

    console.log(`🎯 Handling recovery method: ${method} with id: ${id}`)

    try {
      let result: any

      switch (method) {
        case "ADD_RECOVERY":
          result = await this.addRecoveryMethod(params)
          break
        case "RECOVER_JWT":
          result = await this.recoverWithJWT(params)
          break
        case "RECOVER_EMAIL":
          result = await this.recoverWithEmail(params)
          break
        case "RECOVER_PASSPORT":
          result = await this.recoverWithPassport(params)
          break
        case "REVOKE_RECOVERY":
          result = await this.revokeRecovery(params)
          break
        case "GET_TEE_INFO":
          result = this.getTeeInfo()
          break
        case "CLEAR_DATA":
          result = this.clearAllData()
          break
        default:
          throw new Error(`Unknown recovery method: ${method}`)
      }

      // Send success response
      const response = {
        id,
        success: true,
        result,
      }

      console.log(`📤 Sending success response for ${method}:`, response)
      await this.bridge!.sendMessage("RECOVERY_RESPONSE", response)
      console.log(`✅ Successfully handled ${method}`)
    } catch (error) {
      console.error(`❌ Error handling ${method}:`, error)

      // Send error response
      const errorResponse = {
        id,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }

      console.log(`📤 Sending error response for ${method}:`, errorResponse)
      await this.bridge!.sendMessage("RECOVERY_RESPONSE", errorResponse)
    }
  }

  private async addRecoveryMethod(params: any) {
    const { accountId, masterKey, recoveryMethod, recoveryIdentifier, jwt, teeId, salt } = params

    if (!accountId || !masterKey || !recoveryMethod || !recoveryIdentifier || !teeId) {
      throw new Error(
        "Missing required fields: accountId, masterKey, recoveryMethod, recoveryIdentifier, teeId",
      )
    }

    //what is the best way to do all of this privately, ideally we dont have any client sensitive data
    //we can just verify the emailhash if what they commit to in the contract or something?

    // Validate TEE ID
    if (BigInt(teeId) !== BigInt(MasterKeyStore.getTeeId())) {
      throw new Error("TEE ID does not match the expected value")
    }

    // Validate JWT and email hash
    const emailHash = await getEmailHashFromJwt(jwt)
    if (emailHash !== BigInt(recoveryIdentifier)) {
      throw new Error("Email hash does not match the recovery identifier")
    }

    // Validate recovery method
    if (!["zkEmail", "zkPassport", "zkJWT"].includes(recoveryMethod)) {
      throw new Error("Invalid recovery method. Must be: zkEmail, zkPassport, or zkJWT")
    }

    MasterKeyStore.addMasterKey(accountId, masterKey, recoveryMethod, emailHash.toString(), salt)

    return {
      message: `Added ${recoveryMethod} recovery for account ${accountId}`,
      teeId: MasterKeyStore.getTeeId(),
    }
  }

  private async recoverWithJWT(params: any) {
    const { jwt, expectedNonce, processedJwt } = params

    if (!jwt) {
      throw new Error("JWT is required")
    }

    // Verify JWT proof
    const prover = new proveJwt()
    const proofValid = await prover.proveJwt(jwt, expectedNonce, processedJwt)

    if (!proofValid) {
      throw new Error("JWT proof validation failed")
    }

    // Get email hash and find record
    const emailHash = await getEmailHashFromJwt(jwt)
    const record = MasterKeyStore.recoverMasterKeyByJWT(emailHash.toString())

    if (!record) {
      throw new Error("No recovery method found for this JWT subject")
    }

    if (record.isRevoked) {
      throw new Error("This recovery method has been revoked")
    }

    return {
      masterKey: record.masterKey,
      salt: record.salt,
      recoveryMethod: record.recoveryMethod,
      addedAt: record.addedAt,
      hasBeenRecovered: record.hasBeenRecovered,
      teeId: MasterKeyStore.getTeeId(),
    }
  }

  private async recoverWithEmail(params: any) {
    const { email } = params

    if (!email) {
      throw new Error("Email is required")
    }

    const record = MasterKeyStore.recoverMasterKeyByEmail(email)

    if (!record) {
      throw new Error("No recovery method found for this email")
    }

    if (record.isRevoked) {
      throw new Error("This recovery method has been revoked")
    }

    return {
      masterKey: record.masterKey,
      recoveryMethod: record.recoveryMethod,
      addedAt: record.addedAt,
      hasBeenRecovered: record.hasBeenRecovered,
      teeId: MasterKeyStore.getTeeId(),
    }
  }

  private async recoverWithPassport(params: any) {
    const { firstName, lastName, dob } = params

    if (!firstName || !lastName || !dob) {
      throw new Error("firstName, lastName, and dob are required")
    }

    const record = MasterKeyStore.recoverMasterKeyByPassport(firstName, lastName, dob)

    if (!record) {
      throw new Error("No recovery method found for these passport details")
    }

    if (record.isRevoked) {
      throw new Error("This recovery method has been revoked")
    }

    return {
      masterKey: record.masterKey,
      recoveryMethod: record.recoveryMethod,
      addedAt: record.addedAt,
      hasBeenRecovered: record.hasBeenRecovered,
      teeId: MasterKeyStore.getTeeId(),
    }
  }

  private async revokeRecovery(params: any) {
    const { accountId, recoveryMethod } = params

    if (!accountId || !recoveryMethod) {
      throw new Error("accountId and recoveryMethod are required")
    }

    const success = MasterKeyStore.revokeRecoveryMethod(accountId, recoveryMethod)

    if (!success) {
      throw new Error("Recovery method not found")
    }

    return {
      message: `Revoked ${recoveryMethod} for account ${accountId}`,
    }
  }

  private getTeeInfo() {
    return {
      teeId: MasterKeyStore.getTeeId(),
      accounts: MasterKeyStore.getAllAccounts().length,
    }
  }

  private clearAllData() {
    MasterKeyStore.clearAll()
    return {
      message: "All recovery data cleared",
    }
  }

  async stop() {
    console.log("🛑 Stopping Recovery Bridge Server...")

    // Close main bridge
    if (this.bridge) {
      try {
        this.bridge.close()
        console.log("✅ Main bridge disconnected")
      } catch (error) {
        console.error("❌ Error disconnecting main bridge:", error)
      }
      this.bridge = null
    }

    // Clear client tracking
    this.connectedClients.clear()
    this.messageHandlers.clear()

    console.log("🔴 Recovery Bridge Server stopped")
  }
}

// For testing/development - can be run directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const recoveryServer = new RecoveryBridgeServer()

  const startServer = async () => {
    try {
      const connectionString = await recoveryServer.start()
      console.log("\n" + "=".repeat(60))
      console.log("🚀 Recovery Bridge Service is ready!")
      console.log("=".repeat(60))
      console.log(`Connection String: ${connectionString}`)
      console.log("=".repeat(60) + "\n")
    } catch (error) {
      console.error("Failed to start recovery server:", error)
      process.exit(1)
    }
  }

  // Handle graceful shutdown
  process.on("SIGINT", async () => {
    console.log("\n📡 Received SIGINT, shutting down gracefully...")
    await recoveryServer.stop()
    process.exit(0)
  })

  process.on("SIGTERM", async () => {
    console.log("\n📡 Received SIGTERM, shutting down gracefully...")
    await recoveryServer.stop()
    process.exit(0)
  })

  startServer()
}
