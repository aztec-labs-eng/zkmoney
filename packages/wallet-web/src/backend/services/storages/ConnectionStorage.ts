import { KeyPair } from "@obsidion/bridge"
import { hexToBytes, bytesToHex } from "@noble/curves/abstract/utils"

export type ConnectionState = {
  connectionString: string
  keyPair: KeyPair | null
  remotePublicKey: string | null
  lastConnected: number // Timestamp for tracking recency
  // TOADD: icon?
}

// Type for serialized version (to be stored in localStorage)
type SerializedConnectionState = Omit<ConnectionState, "keyPair"> & {
  keyPair: {
    privateKey: string
    publicKey: string
  } | null
}

export class ConnectionStorage {
  private static STORAGE_KEY = "obsidion-connection-states"
  private static CURRENT_CONNECTION_ID = "obsidion-current-connection-id"

  static getCurrentConnectionId(): string | null {
    return localStorage.getItem(this.CURRENT_CONNECTION_ID)
  }

  static setCurrentConnectionId(connectionString: string): void {
    localStorage.setItem(this.CURRENT_CONNECTION_ID, connectionString)
  }

  static removeCurrentConnectionId(): void {
    localStorage.removeItem(this.CURRENT_CONNECTION_ID)
  }

  /**
   * Store a connection state
   * @param connectionState The connection state to store
   */
  static storeConnectionState(connectionState: ConnectionState): void {
    // Get current states
    const states = this.getAllConnectionStates()

    // Serialize the keyPair for storage
    const serializedState: SerializedConnectionState = {
      ...connectionState,
      keyPair: connectionState.keyPair
        ? {
            privateKey: bytesToHex(connectionState.keyPair.privateKey),
            publicKey: bytesToHex(connectionState.keyPair.publicKey),
          }
        : null,
    }

    // Add/update the state with this ID
    states[connectionState.connectionString] = serializedState

    // Save back to localStorage
    localStorage.setItem(this.STORAGE_KEY, JSON.stringify(states))
  }

  /**
   * Get a connection state by ID
   * @param id The connection state ID
   * @returns The connection state or null if not found
   */
  static getConnectionState(connectionString: string): ConnectionState | null {
    const states = this.getAllConnectionStates()
    const serializedState = states[connectionString]

    if (!serializedState) return null

    // Deserialize the keyPair from hex strings to Uint8Arrays
    return {
      ...serializedState,
      keyPair: serializedState.keyPair
        ? {
            privateKey: hexToBytes(serializedState.keyPair.privateKey),
            publicKey: hexToBytes(serializedState.keyPair.publicKey),
          }
        : null,
    }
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
   * Set the key pair for a connection
   * @param connectionString The connection string
   * @param keyPair The key pair to set
   */
  static setKeyPair(connectionString: string, keyPair: KeyPair): void {
    const state = this.getConnectionState(connectionString)
    if (state) {
      state.keyPair = keyPair
      this.storeConnectionState(state)
    } else {
      this.storeConnectionState({
        connectionString,
        keyPair,
        remotePublicKey: null,
        lastConnected: Date.now(),
      })
    }
  }

  /**
   * Set the remote public key for a connection
   * @param connectionString The connection string
   * @param remotePublicKey The remote public key to set
   */
  static setRemotePublicKey(connectionString: string, remotePublicKey: string): void {
    const state = this.getConnectionState(connectionString)
    if (state) {
      state.remotePublicKey = remotePublicKey
      state.lastConnected = Date.now()
      this.storeConnectionState(state)
    } else {
      this.storeConnectionState({
        connectionString,
        keyPair: null,
        remotePublicKey,
        lastConnected: Date.now(),
      })
    }
  }

  /**
   * Update the last connected timestamp for a connection
   * @param id The connection ID
   */
  static updateLastConnected(connectionString: string): void {
    const state = this.getConnectionState(connectionString)
    if (state) {
      state.lastConnected = Date.now()
      this.storeConnectionState(state)
    }
  }

  /**
   * Remove the key pair for a connection
   * @param id The connection ID
   */
  static removeKeyPair(connectionString: string): void {
    const state = this.getConnectionState(connectionString)
    if (state) {
      // Since keyPair is required, we'll generate a new empty one
      state.keyPair = { privateKey: new Uint8Array(), publicKey: new Uint8Array() }
      this.storeConnectionState(state)
    }
  }

  /**
   * Remove the remote public key for a connection
   * @param id The connection ID
   */
  static removeRemotePublicKey(connectionString: string): void {
    const state = this.getConnectionState(connectionString)
    if (state) {
      state.remotePublicKey = null
      this.storeConnectionState(state)
    }
  }

  /**
   * Check if a connection can be resumed based on recency
   * @param id The connection ID
   * @param maxAgeMs Maximum age in milliseconds for a connection to be considered recent
   * @returns Whether the connection can be resumed
   */
  static canResumeConnection(
    connectionString: string,
    maxAgeMs: number = 24 * 60 * 60 * 1000,
  ): boolean {
    const state = this.getConnectionState(connectionString)

    if (!state || !state.remotePublicKey || !state.connectionString) {
      return false
    }

    const now = Date.now()
    const age = now - state.lastConnected

    return age < maxAgeMs
  }

  /**
   * Get a list of all connection IDs
   * @returns Array of connection IDs
   */
  static getAllConnectionIds(): string[] {
    return Object.keys(this.getAllConnectionStates())
  }
}
