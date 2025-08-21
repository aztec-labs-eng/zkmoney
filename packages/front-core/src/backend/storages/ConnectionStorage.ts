import { KeyPair } from "@obsidion/bridge"
import { hexToBytes, bytesToHex } from "@noble/curves/abstract/utils"
import { AccountStorage } from "./AccountStorage"
import { compAddrToAztecAddrStr } from "src/utils"
import { CONNECTION_STORAGE_KEY, GLOBAL_KEYPAIR_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"

export type ConnectionState = {
  connectionString: string
  accountAddress: string // Aztec address string of the account that created this connection
  remotePublicKey: string | null
  lastConnected: number // Timestamp for tracking recency
  // TOADD: icon?
}

// Type for serialized version (to be stored in storage) - no longer needs keyPair
type SerializedConnectionState = ConnectionState

export class ConnectionStorage {
  private static instance: ConnectionStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): ConnectionStorage {
    if (!ConnectionStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      ConnectionStorage.instance = new ConnectionStorage(storage)
      console.log("ConnectionStorage instance created")
    }
    return ConnectionStorage.instance
  }

  // Global keyPair management
  async getGlobalKeyPair(): Promise<KeyPair | null> {
    const keyPairJson = await this.storage.getItem(GLOBAL_KEYPAIR_KEY)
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

  async setGlobalKeyPair(keyPair: KeyPair): Promise<void> {
    const serializedKeyPair = {
      privateKey: bytesToHex(keyPair.privateKey),
      publicKey: bytesToHex(keyPair.publicKey),
    }
    await this.storage.setItem(GLOBAL_KEYPAIR_KEY, JSON.stringify(serializedKeyPair))
  }

  async removeGlobalKeyPair(): Promise<void> {
    await this.storage.removeItem(GLOBAL_KEYPAIR_KEY)
  }

  /**
   * Store a connection state
   * @param connectionState The connection state to store
   */
  async storeConnectionState(connectionState: ConnectionState): Promise<void> {
    // Get current states
    const states = await this.getAllConnectionStates()

    // Connection state no longer includes keyPair
    const serializedState: SerializedConnectionState = connectionState

    // Add/update the state with this ID
    states[connectionState.connectionString] = serializedState

    // Save back to storage
    await this.storage.setItem(CONNECTION_STORAGE_KEY, JSON.stringify(states))
  }

  /**
   * Get a connection state by ID
   * @param connectionString The connection string
   * @returns The connection state or null if not found
   */
  async getConnectionState(connectionString: string): Promise<ConnectionState | null> {
    const states = await this.getAllConnectionStates()
    const serializedState = states[connectionString]

    if (!serializedState) return null

    // Return the connection state directly (no keyPair deserialization needed)
    return serializedState
  }

  /**
   * Get all connection states as a map
   * @returns Map of all connection states
   */
  async getAllConnectionStates(): Promise<Record<string, SerializedConnectionState>> {
    const statesJson = await this.storage.getItem(CONNECTION_STORAGE_KEY)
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
  async removeConnectionState(connectionString: string): Promise<void> {
    const states = await this.getAllConnectionStates()

    if (states[connectionString]) {
      delete states[connectionString]
      await this.storage.setItem(CONNECTION_STORAGE_KEY, JSON.stringify(states))
    }
  }

  /**
   * Remove all connection states
   */
  async removeAllConnectionStates(): Promise<void> {
    await this.storage.removeItem(CONNECTION_STORAGE_KEY)
  }

  /**
   * Set the remote public key for a connection
   * @param connectionString The connection string
   * @param remotePublicKey The remote public key to set
   */
  async setRemotePublicKey(connectionString: string, remotePublicKey: string): Promise<void> {
    const currentAccount = await AccountStorage.get().getCurrentAccount()
    if (!currentAccount?.completeAddress) {
      console.error("No current account found when setting remote public key")
      return
    }

    const currentAccountAddress = await compAddrToAztecAddrStr(currentAccount.completeAddress)
    const state = await this.getConnectionState(connectionString)

    if (state) {
      state.remotePublicKey = remotePublicKey
      state.lastConnected = Date.now()
      // DON'T update account address for existing connections - it should remain tied to the original account
      await this.storeConnectionState(state)
    } else {
      // Only set account address for new connections
      await this.storeConnectionState({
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
  async updateLastConnected(connectionString: string): Promise<void> {
    const state = await this.getConnectionState(connectionString)
    if (state) {
      state.lastConnected = Date.now()
      await this.storeConnectionState(state)
    }
  }

  /**
   * Remove the remote public key for a connection
   * @param connectionString The connection string
   */
  async removeRemotePublicKey(connectionString: string): Promise<void> {
    const state = await this.getConnectionState(connectionString)
    if (state) {
      state.remotePublicKey = null
      await this.storeConnectionState(state)
    }
  }

  /**
   * Check if a connection can be resumed based on recency and current account
   * @param connectionString The connection string
   * @param maxAgeMs Maximum age in milliseconds for a connection to be considered recent
   * @returns Whether the connection can be resumed
   */
  async canResumeConnection(
    connectionString: string,
    maxAgeMs: number = 24 * 60 * 60 * 1000,
  ): Promise<boolean> {
    const currentAccount = await AccountStorage.get().getCurrentAccount()
    if (!currentAccount?.completeAddress) {
      return false
    }

    const state = await this.getConnectionState(connectionString)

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
  async getResumableConnections(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<string[]> {
    const allStates = await this.getAllConnectionStates()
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
        await this.removeConnectionState(connectionString)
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
  async getConnectionsForAccount(accountAddress: string): Promise<string[]> {
    const allStates = await this.getAllConnectionStates()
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
  async getAllConnectionIds(): Promise<string[]> {
    const states = await this.getAllConnectionStates()
    return Object.keys(states)
  }

  /**
   * Clean up expired connections based on their lastConnected timestamp
   * @param maxAgeMs Maximum age in milliseconds before a connection is considered expired (default 24 hours)
   * @returns Array of connection strings that were cleaned up
   */
  async cleanupExpiredConnections(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<string[]> {
    const allStates = await this.getAllConnectionStates()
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
        await this.removeConnectionState(connectionString)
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
  async cleanupAllConnections(): Promise<void> {
    await this.storage.removeItem(CONNECTION_STORAGE_KEY)
  }
}
