import { KeyPair } from "@obsidion/bridge"
import { hexToBytes, bytesToHex } from "@noble/curves/abstract/utils"
import { AccountStorage } from "./AccountStorage"
import { compAddrToAztecAddrStr } from "src/utils"

export type ConnectionState = {
  connectionString: string
  accountAddress: string // Aztec address string of the account that created this connection
  remotePublicKey: string | null
  lastConnected: number // Timestamp for tracking recency
  // TOADD: icon?
}

// Type for serialized version (to be stored in localStorage) - no longer needs keyPair
type SerializedConnectionState = ConnectionState

export class ConnectionStorage {
  private static STORAGE_KEY = "obsidion-connection-states"
  private static GLOBAL_KEYPAIR_KEY = "obsidion-global-keypair"

  // Global keyPair management
  static getGlobalKeyPair(): KeyPair | null {
    const keyPairJson = localStorage.getItem(this.GLOBAL_KEYPAIR_KEY)
    if (!keyPairJson) return null

    try {
      const serializedKeyPair = JSON.parse(keyPairJson)
      return {
        privateKey: hexToBytes(serializedKeyPair.privateKey),
        publicKey: hexToBytes(serializedKeyPair.publicKey),
      }
    } catch (error) {
      console.error("Error parsing global keyPair:", error)
      return null
    }
  }

  static setGlobalKeyPair(keyPair: KeyPair): void {
    const serializedKeyPair = {
      privateKey: bytesToHex(keyPair.privateKey),
      publicKey: bytesToHex(keyPair.publicKey),
    }
    localStorage.setItem(this.GLOBAL_KEYPAIR_KEY, JSON.stringify(serializedKeyPair))
  }

  static removeGlobalKeyPair(): void {
    localStorage.removeItem(this.GLOBAL_KEYPAIR_KEY)
  }

  /**
   * Store a connection state
   * @param connectionState The connection state to store
   */
  static storeConnectionState(connectionState: ConnectionState): void {
    // Get current states
    const states = this.getAllConnectionStates()

    // Connection state no longer includes keyPair
    const serializedState: SerializedConnectionState = connectionState

    // Add/update the state with this ID
    states[connectionState.connectionString] = serializedState

    // Save back to localStorage
    localStorage.setItem(this.STORAGE_KEY, JSON.stringify(states))
  }

  /**
   * Get a connection state by ID
   * @param connectionString The connection string
   * @returns The connection state or null if not found
   */
  static getConnectionState(connectionString: string): ConnectionState | null {
    const states = this.getAllConnectionStates()
    const serializedState = states[connectionString]

    if (!serializedState) return null

    // Return the connection state directly (no keyPair deserialization needed)
    return serializedState
  }

  /**
   * Get all connection states as a map
   * @returns Map of all connection states
   */
  static getAllConnectionStates(): Record<string, SerializedConnectionState> {
    const statesJson = localStorage.getItem(this.STORAGE_KEY)
    if (!statesJson) return {}

    try {
      return JSON.parse(statesJson)
    } catch (error) {
      console.error("Error parsing connection states:", error)
      return {}
    }
  }

  /**
   * Remove a specific connection state
   * @param connectionString The connection string
   */
  static removeConnectionState(connectionString: string): void {
    const states = this.getAllConnectionStates()

    if (states[connectionString]) {
      delete states[connectionString]
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(states))
    }
  }

  /**
   * Remove all connection states
   */
  static removeAllConnectionStates(): void {
    localStorage.removeItem(this.STORAGE_KEY)
  }

  /**
   * Set the remote public key for a connection
   * @param connectionString The connection string
   * @param remotePublicKey The remote public key to set
   */
  static async setRemotePublicKey(
    connectionString: string,
    remotePublicKey: string,
  ): Promise<void> {
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount?.completeAddress) {
      console.error("No current account found when setting remote public key")
      return
    }

    const currentAccountAddress = await compAddrToAztecAddrStr(currentAccount.completeAddress)
    const state = this.getConnectionState(connectionString)

    if (state) {
      state.remotePublicKey = remotePublicKey
      state.lastConnected = Date.now()
      // DON'T update account address for existing connections - it should remain tied to the original account
      this.storeConnectionState(state)
    } else {
      // Only set account address for new connections
      this.storeConnectionState({
        connectionString,
        accountAddress: currentAccountAddress,
        remotePublicKey,
        lastConnected: Date.now(),
      })
    }
  }

  /**
   * Update the last connected timestamp for a connection
   * @param connectionString The connection string
   */
  static updateLastConnected(connectionString: string): void {
    const state = this.getConnectionState(connectionString)
    if (state) {
      state.lastConnected = Date.now()
      this.storeConnectionState(state)
    }
  }

  /**
   * Remove the remote public key for a connection
   * @param connectionString The connection string
   */
  static removeRemotePublicKey(connectionString: string): void {
    const state = this.getConnectionState(connectionString)
    if (state) {
      state.remotePublicKey = null
      this.storeConnectionState(state)
    }
  }

  /**
   * Check if a connection can be resumed based on recency and current account
   * @param connectionString The connection string
   * @param maxAgeMs Maximum age in milliseconds for a connection to be considered recent
   * @returns Whether the connection can be resumed
   */
  static async canResumeConnection(
    connectionString: string,
    maxAgeMs: number = 24 * 60 * 60 * 1000,
  ): Promise<boolean> {
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount?.completeAddress) {
      return false
    }

    const state = this.getConnectionState(connectionString)

    if (!state || !state.remotePublicKey) {
      return false
    }

    const now = Date.now()
    const age = now - state.lastConnected

    return age < maxAgeMs
  }

  /**
   * Get a list of connection IDs that can be resumed (have remotePublicKey and belong to current account)
   * @param maxAgeMs Maximum age in milliseconds for a connection to be considered recent
   * @returns Array of resumable connection IDs for current account
   */
  static async getResumableConnections(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<string[]> {
    const allStates = this.getAllConnectionStates()
    const originToLatestConnection = new Map<
      string,
      { connectionString: string; lastConnected: number }
    >()

    // First pass: collect all resumable connections and track latest per origin
    for (const [connectionString, state] of Object.entries(allStates)) {
      if (await this.canResumeConnection(connectionString, maxAgeMs)) {
        // Extract origin from connection string
        const originMatch = connectionString.match(/\?d=(.+)$/)
        const origin = originMatch ? originMatch[1] : connectionString

        // Update latest connection for this origin if this one is newer
        const existing = originToLatestConnection.get(origin)
        if (!existing || state.lastConnected > existing.lastConnected) {
          originToLatestConnection.set(origin, {
            connectionString,
            lastConnected: state.lastConnected,
          })
        }
      }
    }

    // Second pass: remove older connections for same origins
    for (const [connectionString, state] of Object.entries(allStates)) {
      const originMatch = connectionString.match(/\?d=(.+)$/)
      const origin = originMatch ? originMatch[1] : connectionString
      const latest = originToLatestConnection.get(origin)

      if (latest && latest.connectionString !== connectionString) {
        // This is an older connection for the same origin, remove it
        this.removeConnectionState(connectionString)
      }
    }

    // Return only the latest connections
    return Array.from(originToLatestConnection.values()).map((v) => v.connectionString)
  }

  /**
   * Get all connection IDs for a specific account
   * @param accountAddress The aztec address string of the account
   * @returns Array of connection IDs for the specified account
   */
  static getConnectionsForAccount(accountAddress: string): string[] {
    const allStates = this.getAllConnectionStates()
    const connections: string[] = []

    for (const [connectionString, state] of Object.entries(allStates)) {
      if (state.accountAddress === accountAddress) {
        connections.push(connectionString)
      }
    }

    return connections
  }

  /**
   * Get a list of all connection IDs
   * @returns Array of connection IDs
   */
  static getAllConnectionIds(): string[] {
    return Object.keys(this.getAllConnectionStates())
  }

  /**
   * Clean up expired connections based on their lastConnected timestamp
   * @param maxAgeMs Maximum age in milliseconds before a connection is considered expired (default 24 hours)
   * @returns Array of connection strings that were cleaned up
   */
  static cleanupExpiredConnections(maxAgeMs: number = 24 * 60 * 60 * 1000): string[] {
    const allStates = this.getAllConnectionStates()
    const now = Date.now()
    const expiredConnections: string[] = []

    for (const [connectionString, state] of Object.entries(allStates)) {
      const age = now - state.lastConnected

      if (age > maxAgeMs) {
        console.log(
          `Cleaning up expired connection: ${connectionString} (age: ${Math.round(
            age / (60 * 60 * 1000),
          )} hours)`,
        )
        this.removeConnectionState(connectionString)
        expiredConnections.push(connectionString)
      }
    }

    if (expiredConnections.length > 0) {
      console.log(`Cleaned up ${expiredConnections.length} expired connections`)
    }

    return expiredConnections
  }

  /**
   * Clean up all connections
   */
  static cleanupAllConnections(): void {
    localStorage.removeItem(this.STORAGE_KEY)
  }
}
