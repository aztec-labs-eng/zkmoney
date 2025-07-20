import { KeyPair } from "@obsidion/bridge"
import { hexToBytes, bytesToHex } from "@noble/curves/abstract/utils"
import { AccountStorage } from "./AccountStorage"
import { compAddrToAztecAddrStr } from "src/utils"
import { StorageAdapter } from "./interfaces"
import { CONNECTION_STORAGE_KEY, GLOBAL_KEYPAIR_KEY } from "./constants"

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
  private static instance: ConnectionStorage | null = null
  private adapter: StorageAdapter
  private accountStorage: AccountStorage

  private constructor(adapter: StorageAdapter, accountStorage: AccountStorage) {
    this.adapter = adapter
    this.accountStorage = accountStorage
  }

  public static getInstance(
    adapter: StorageAdapter,
    accountStorage: AccountStorage,
  ): ConnectionStorage {
    if (!ConnectionStorage.instance) {
      ConnectionStorage.instance = new ConnectionStorage(adapter, accountStorage)
    }
    return ConnectionStorage.instance
  }

  // Global keyPair management
  getGlobalKeyPair(): KeyPair | null {
    const keyPairJson = this.adapter.getItem(GLOBAL_KEYPAIR_KEY)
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

  setGlobalKeyPair(keyPair: KeyPair): void {
    const serializedKeyPair = {
      privateKey: bytesToHex(keyPair.privateKey),
      publicKey: bytesToHex(keyPair.publicKey),
    }
    this.adapter.setItem(GLOBAL_KEYPAIR_KEY, JSON.stringify(serializedKeyPair))
  }

  removeGlobalKeyPair(): void {
    this.adapter.removeItem(GLOBAL_KEYPAIR_KEY)
  }

  /**
   * Store a connection state
   * @param connectionState The connection state to store
   */
  storeConnectionState(connectionState: ConnectionState): void {
    // Get current states
    const states = this.getAllConnectionStates()

    // Connection state no longer includes keyPair
    const serializedState: SerializedConnectionState = connectionState

    // Add/update the state with this ID
    states[connectionState.connectionString] = serializedState

    // Save back to storage
    this.adapter.setItem(CONNECTION_STORAGE_KEY, JSON.stringify(states))
  }

  /**
   * Get a connection state by ID
   * @param connectionString The connection string
   * @returns The connection state or null if not found
   */
  getConnectionState(connectionString: string): ConnectionState | null {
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
  getAllConnectionStates(): Record<string, SerializedConnectionState> {
    const statesJson = this.adapter.getItem(CONNECTION_STORAGE_KEY)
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
  removeConnectionState(connectionString: string): void {
    const states = this.getAllConnectionStates()

    if (states[connectionString]) {
      delete states[connectionString]
      this.adapter.setItem(CONNECTION_STORAGE_KEY, JSON.stringify(states))
    }
  }

  /**
   * Remove all connection states
   */
  removeAllConnectionStates(): void {
    this.adapter.removeItem(CONNECTION_STORAGE_KEY)
  }

  /**
   * Set the remote public key for a connection
   * @param connectionString The connection string
   * @param remotePublicKey The remote public key to set
   */
  async setRemotePublicKey(connectionString: string, remotePublicKey: string): Promise<void> {
    const currentAccount = this.accountStorage.getCurrentAccount()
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
  updateLastConnected(connectionString: string): void {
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
  removeRemotePublicKey(connectionString: string): void {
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
  async canResumeConnection(
    connectionString: string,
    maxAgeMs: number = 24 * 60 * 60 * 1000,
  ): Promise<boolean> {
    const currentAccount = this.accountStorage.getCurrentAccount()
    if (!currentAccount?.completeAddress) {
      return false
    }

    const state = this.getConnectionState(connectionString)

    if (!state || !state.remotePublicKey) {
      return false
    }

    const now = Date.now()
    const age = now - state.lastConnected

    if (age > maxAgeMs) {
      return false
    }

    // Check if the connection was created by the current account
    const currentAccountAddress = await compAddrToAztecAddrStr(currentAccount.completeAddress)
    return state.accountAddress === currentAccountAddress
  }

  /**
   * Get all resumable connections for the current account
   * @param maxAgeMs Maximum age in milliseconds for a connection to be considered recent
   * @returns Array of resumable connection strings
   */
  async getResumableConnections(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<string[]> {
    const currentAccount = this.accountStorage.getCurrentAccount()
    if (!currentAccount?.completeAddress) {
      return []
    }

    const currentAccountAddress = await compAddrToAztecAddrStr(currentAccount.completeAddress)
    const states = this.getAllConnectionStates()
    const now = Date.now()

    return Object.entries(states)
      .filter(([_, state]) => {
        const age = now - state.lastConnected
        return (
          age <= maxAgeMs && state.remotePublicKey && state.accountAddress === currentAccountAddress
        )
      })
      .map(([connectionString, _]) => connectionString)
  }

  /**
   * Get all connection strings for a specific account
   * @param accountAddress The account address
   * @returns Array of connection strings
   */
  getConnectionsForAccount(accountAddress: string): string[] {
    const states = this.getAllConnectionStates()

    return Object.entries(states)
      .filter(([_, state]) => state.accountAddress === accountAddress)
      .map(([connectionString, _]) => connectionString)
  }

  /**
   * Get all connection IDs
   * @returns Array of all connection strings
   */
  getAllConnectionIds(): string[] {
    const states = this.getAllConnectionStates()
    return Object.keys(states)
  }

  /**
   * Clean up expired connections
   * @param maxAgeMs Maximum age in milliseconds for a connection to be considered recent
   * @returns Array of removed connection strings
   */
  cleanupExpiredConnections(maxAgeMs: number = 24 * 60 * 60 * 1000): string[] {
    const states = this.getAllConnectionStates()
    const now = Date.now()
    const expiredConnections: string[] = []

    Object.entries(states).forEach(([connectionString, state]) => {
      const age = now - state.lastConnected
      if (age > maxAgeMs) {
        expiredConnections.push(connectionString)
        delete states[connectionString]
      }
    })

    if (expiredConnections.length > 0) {
      this.adapter.setItem(CONNECTION_STORAGE_KEY, JSON.stringify(states))
    }

    return expiredConnections
  }

  /**
   * Clean up all connections
   */
  cleanupAllConnections(): void {
    this.removeAllConnectionStates()
  }
}
