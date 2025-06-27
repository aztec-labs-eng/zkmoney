import { Bridge, type BridgeInterface } from "@obsidion/bridge"
import MasterKeyStore from "./keyStore.js"
import { getEmailHashFromJwt } from "@obsidion/kernel"
import { proveJwt } from "@obsidion/kernel"
import { Circuit } from "../../../aztec-contracts/src/identity/provezkPassport.js"
// import { ZKPassport } from "@zkpassport/sdk"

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

    // Only log non-TEE_INFO requests to reduce spam
    if (method !== "GET_TEE_INFO") {
      console.log("🔄 handleRecoveryMessage called with:", {
        id: message.id,
        method: message.method,
      })
    }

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

      // Only log non-TEE_INFO responses to reduce spam
      if (method !== "GET_TEE_INFO") {
        console.log(`📤 Sending success response for ${method}:`, response)
      }
      await this.bridge!.sendMessage("RECOVERY_RESPONSE", response)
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

  private async addZkJwtRecovery(params: any) {
    const { accountId, masterKey, recoveryIdentifier, jwt, teeId, salt } = params

    if (!jwt) {
      throw new Error("JWT is required for zkJWT recovery method")
    }

    // Validate and prepare recovery identifier
    const emailHash = await getEmailHashFromJwt(jwt)
    const emailHashHex = `0x${emailHash.toString(16).padStart(64, "0")}`
    if (emailHashHex !== recoveryIdentifier) {
      throw new Error("Email hash does not match the recovery identifier")
    }

    // TODO: Verify JWT proof here
    // const verifier = new proveJwt()
    // const proofValid = await verifier.verifyProof(jwtProof)
    // if (!proofValid) {
    //   throw new Error("JWT proof validation failed")
    // }

    MasterKeyStore.addMasterKey(accountId, masterKey, "zkJWT", emailHashHex, salt)

    return {
      message: `Added zkJWT recovery for account ${accountId}`,
      teeId: MasterKeyStore.getTeeId(),
    }
  }

  private async addZkPassportRecovery(params: any) {
    const { accountId, masterKey, recoveryIdentifier, teeId, salt, verification } = params
    console.log("🔄 addZkPassportRecovery called with:")
    console.log("  - recoveryIdentifier:", recoveryIdentifier)
    console.log("  - verification.proofs:", verification?.proofs ? "present" : "missing")

    // Placeholder validation
    if (!recoveryIdentifier) {
      throw new Error("Recovery identifier is required for zkPassport recovery method")
    }

    if (!verification || !verification.proofs) {
      throw new Error("Verification proofs are required for zkPassport recovery method")
    }

    console.log("🔐 Verifying zkPassport proofs...")
    console.log("📊 Number of proofs to verify:", verification.proofs?.length)

    let allVerified = true
    let verificationResults = []

    // Verify each proof with its own Circuit instance
    for (let i = 0; i < verification.proofs.length; i++) {
      const proof = verification.proofs[i]
      console.log(`🔍 Verifying proof ${i + 1}/${verification.proofs.length}:`)
      console.log("  - Proof name:", proof.name)
      console.log("  - Proof type:", typeof proof.proof)
      console.log("  - Proof length:", proof.proof?.length)
      console.log("  - VKey hash:", proof.vkeyHash)

      // Create a new Circuit instance for each proof
      const circuit = new Circuit()

      try {
        // Initialize the circuit with the proof
        await circuit.init(proof)
        console.log("  - Circuit initialized successfully")

        // Extract proof data
        const proofData = await circuit.getProofData(proof)
        console.log("  - ProofData extracted successfully")
        console.log("  - PublicInputs count:", proofData.publicInputs?.length)

        // Verify the proof - try BarretenbergVerifier first, fallback to UltraHonkBackend
        let verified = false
        let verificationMethod = "unknown"

        try {
          console.log(`  - 🔄 Attempting BarretenbergVerifier verification...`)
          verified = await circuit.verifyWithBarretenberg(proofData)
          verificationMethod = "BarretenbergVerifier"
          console.log(`  - ✅ BarretenbergVerifier succeeded: ${verified}`)
        } catch (barretenbergError) {
          console.log(`  - ⚠️ BarretenbergVerifier failed, trying UltraHonkBackend fallback...`)
          console.log(
            `  - BarretenbergVerifier error: ${
              barretenbergError instanceof Error
                ? barretenbergError.message
                : String(barretenbergError)
            }`,
          )

          try {
            verified = await circuit.verify(proofData)
            verificationMethod = "UltraHonkBackend"
            console.log(`  - ✅ UltraHonkBackend fallback succeeded: ${verified}`)
          } catch (ultrahonkError) {
            console.log(`  - ❌ Both verification methods failed`)
            console.log(
              `  - UltraHonkBackend error: ${
                ultrahonkError instanceof Error ? ultrahonkError.message : String(ultrahonkError)
              }`,
            )
            throw new Error(
              `All verification methods failed. BarretenbergVerifier: ${
                barretenbergError instanceof Error
                  ? barretenbergError.message
                  : String(barretenbergError)
              }. UltraHonkBackend: ${
                ultrahonkError instanceof Error ? ultrahonkError.message : String(ultrahonkError)
              }`,
            )
          }
        }

        console.log(
          `  - ✅ Proof ${i + 1} verification result: ${verified} (method: ${verificationMethod})`,
        )

        verificationResults.push({
          index: i,
          name: proof.name,
          verified,
          proofData: proofData,
        })

        if (!verified) {
          allVerified = false
          console.log(`  - ❌ Proof ${i + 1} failed verification`)
        }
      } catch (error) {
        console.error(`  - 💥 Error verifying proof ${i + 1}:`, error)
        allVerified = false
        verificationResults.push({
          index: i,
          name: proof.name,
          verified: false,
          error: error instanceof Error ? error.message : String(error),
        })
      } finally {
        // Always clean up the circuit backend to prevent memory leaks
        try {
          await circuit.destroy()
          console.log(`  - 🧹 Circuit ${i + 1} cleaned up successfully`)
        } catch (cleanupError) {
          console.error(`  - ⚠️ Error cleaning up circuit ${i + 1}:`, cleanupError)
        }
      }
    }

    const verified = allVerified
    console.log("📋 Verification Summary:")
    console.log("  - Total proofs:", verification.proofs.length)
    console.log("  - All verified:", verified)
    console.log("  - Results:", verificationResults)
    console.log("✅ Overall verification result:", verified)

    if (!verified) {
      throw new Error("zkPassport verification failed")
    }

    MasterKeyStore.addMasterKey(accountId, masterKey, "zkPassport", recoveryIdentifier, salt)

    return {
      message: `Added zkPassport recovery for account ${accountId}`,
      teeId: MasterKeyStore.getTeeId(),
    }
  }

  private async addRecoveryMethod(params: any) {
    console.log("🔄 addRecoveryMethod called with params:", params)
    const { accountId, masterKey, recoveryMethod, recoveryIdentifier, teeId } = params

    if (!accountId || !masterKey || !recoveryMethod || !recoveryIdentifier || !teeId) {
      throw new Error(
        "Missing required fields: accountId, masterKey, recoveryMethod, recoveryIdentifier, teeId",
      )
    }

    // Validate TEE ID
    if (BigInt(teeId) !== BigInt(MasterKeyStore.getTeeId())) {
      throw new Error("TEE ID does not match the expected value")
    }

    // Validate recovery method
    if (!["zkEmail", "zkPassport", "zkJWT"].includes(recoveryMethod)) {
      throw new Error("Invalid recovery method. Must be: zkEmail, zkPassport, or zkJWT")
    }

    // Route to specific recovery method handler
    switch (recoveryMethod) {
      case "zkJWT":
        return await this.addZkJwtRecovery(params)
      case "zkPassport":
        return await this.addZkPassportRecovery(params)
      case "zkEmail":
        // TODO: Implement zkEmail recovery helper
        throw new Error("zkEmail recovery method not yet implemented")
      default:
        throw new Error(`Unsupported recovery method: ${recoveryMethod}`)
    }
  }

  private async recoverWithJWT(params: any) {
    const { proof, expectedNonce } = params

    if (!proof) {
      throw new Error("JWT is required")
    }

    // Verify JWT proof
    const verifier = new proveJwt()
    const proofValid = await verifier.verifyProof(proof)

    if (!proofValid) {
      return {
        success: false,
        message: "JWT proof validation failed",
      }
    }
    const emailHash = proof.publicInputs[2].toString()

    const record = MasterKeyStore.recoverMasterKeyByJWT(emailHash)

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
