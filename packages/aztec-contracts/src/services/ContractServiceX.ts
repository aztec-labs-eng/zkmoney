//purpose of this class is to get all of the artifacts when they are needed within the app.

import {
  AccountManager,
  AztecNode,
  Fq,
  Fr,
  GrumpkinScalar,
  PXE,
  type NoirCompiledContract,
} from "@aztec/aztec.js"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import {
  computePartialAddress,
  ContractInstanceWithAddress,
  getContractClassFromArtifact,
} from "@aztec/stdlib/contract"
import { AztecAddress, ContractBase, AccountWallet, Contract } from "@aztec/aztec.js"
import { OBSIDION_DEPLOYER_SECRET_KEY } from "../fee/feeJuiceDeployer.js"
import { ObsidionDeployerFPCContractService } from "./ObsidionDeployerFPCService.js"
import assert from "assert"

//interface for the contract service
interface JsonRpcResponse {
  jsonrpc: string
  id: number
  result?: {
    originalContractClassId: string
    [key: string]: any
  }
  error?: {
    message: string
    [key: string]: any
  }
}

// Registry response interface
interface ContractRegistry {
  [network: string]: {
    obsidionDeployerFPC: string
    obsidionDeployerFPCSigningKey: string
    webauthnModule: string
    devModule: string
    tokens: {
      ETH: string
      DAI: string
      USDC: string
      [token: string]: string
    }
    fpcAddress: string
    emailRegistry: string
    identityRegistry: string
    burnerContract: boolean
    [key: string]: any
  }
}

type NetworkType = "testnet" | "sandbox"

const NODE_URL = "https://aztec-alpha-testnet-fullnode.zkv.xyz"
const SANDBOX_NODE_URL = "http://localhost:8080"
const REGISTRY_URL = "https://registry.obsidion.xyz/addresses"
const ARTIFACTS_URL = "https://artifacts.obsidion.xyz/contracts"

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  getArtifactCache(): Map<string, ContractArtifact>
  getContractAddressMap(): Map<string, AztecAddress>
  getContractAddress(name: string): AztecAddress | null
  getInstanceCache(): Map<string, ContractInstanceWithAddress>
  getClassIdCache(): Map<string, string>
  setArtifactCache(contract: string, artifact: ContractArtifact): void
  setContractAddress(name: string, address: AztecAddress): void
  setInstanceCache(name: string, instance: ContractInstanceWithAddress): void
  setClassIdCache(address: string, classId: string): void
  getRegistryData(network: NetworkType): ContractRegistry | null
  setRegistryData(network: NetworkType, data: ContractRegistry): void
  // getLocalAddresses(network: NetworkType): Record<string, any> | null
  // saveLocalAddresses(network: NetworkType, data: Record<string, any>): void
  clearContractAddressMap(): void
  clear(): void
}

// NodeContractServiceStorage.ts
export class NodeContractServiceStorage implements IContractServiceStorage {
  private artifactCache = new Map<string, ContractArtifact>()
  private contractAddressMap = new Map<string, AztecAddress>()
  private classIdCache = new Map<string, string>()
  private instanceCache = new Map<string, ContractInstanceWithAddress>()
  private registryData: Partial<Record<NetworkType, ContractRegistry>> = {}

  constructor(private network: NetworkType) {}

  getArtifactCache() {
    return this.artifactCache
  }
  getContractAddressMap() {
    return this.contractAddressMap
  }
  getContractAddress(name: string) {
    return this.contractAddressMap.get(name) ?? null
  }
  getInstanceCache() {
    return this.instanceCache
  }
  getClassIdCache() {
    return this.classIdCache
  }
  setArtifactCache(contract: string, artifact: ContractArtifact): void {
    this.artifactCache.set(contract, artifact)
  }
  setContractAddress(name: string, address: AztecAddress) {
    this.contractAddressMap.set(name, address)
  }
  setInstanceCache(name: string, instance: ContractInstanceWithAddress) {
    this.instanceCache.set(name, instance)
  }
  setClassIdCache(address: string, classId: string): void {
    this.classIdCache.set(address, classId)
  }
  getRegistryData(network: NetworkType) {
    return this.registryData[network] ?? null
  }
  setRegistryData(network: NetworkType, data: ContractRegistry) {
    this.registryData[network] = data
  }

  // getLocalAddresses(_network: NetworkType) {
  //   // Node has no persistent storage
  //   return null
  // }
  // saveLocalAddresses(_network: NetworkType, _data: Record<string, any>) {
  //   // No-op in node
  // }

  clearContractAddressMap() {
    this.contractAddressMap.clear()
  }
  clear() {
    this.artifactCache.clear()
    this.contractAddressMap.clear()
    this.classIdCache.clear()
    this.registryData = {}
  }
}

// BrowserContractServiceStorage.ts
export class BrowserContractServiceStorage implements IContractServiceStorage {
  private contractAddressMap: Map<string, AztecAddress> = new Map()
  private readonly STORAGE_KEY_BASE = "obsidion_contracts_"
  private readonly STORAGE_KEYS = {
    ADDRESSES: this.STORAGE_KEY_BASE + "addresses",
    REGISTRY: this.STORAGE_KEY_BASE + "registry",
    ARTIFACTS: this.STORAGE_KEY_BASE + "artifacts",
    CLASS_IDS: this.STORAGE_KEY_BASE + "class_ids",
    INSTANCES: this.STORAGE_KEY_BASE + "instances",
  }

  constructor(private network: NetworkType) {}

  getContractAddressMap() {
    return this.contractAddressMap
  }

  getArtifactCache() {
    const artifactCache = new Map<string, ContractArtifact>()
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.ARTIFACTS)
      if (raw) {
        const serializedArtifacts = JSON.parse(raw)
        for (const [key, value] of Object.entries(serializedArtifacts)) {
          artifactCache.set(key, value as ContractArtifact)
        }
      }
    } catch (error) {
      console.warn("Error loading artifacts from localStorage:", error)
    }
    return artifactCache
  }

  setArtifactCache(contract: string, artifact: ContractArtifact): void {
    try {
      const serializableArtifacts: Record<string, any> = {}
      serializableArtifacts[contract] = artifact
      localStorage.setItem(this.STORAGE_KEYS.ARTIFACTS, JSON.stringify(serializableArtifacts))
    } catch (error) {
      console.warn("Error saving artifacts to localStorage:", error)
    }
  }

  getContractAddress(name: string) {
    return this.contractAddressMap.get(name) ?? null
  }

  setContractAddress(name: string, address: AztecAddress) {
    this.contractAddressMap.set(name, address)
  }

  getInstanceCache() {
    const instanceCache = new Map<string, ContractInstanceWithAddress>()
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.INSTANCES)
      if (raw) {
        const serializedInstances = JSON.parse(raw)
        for (const [key, value] of Object.entries(serializedInstances)) {
          instanceCache.set(key, value as ContractInstanceWithAddress)
        }
      }
    } catch (error) {
      console.warn("Error loading instances from localStorage:", error)
    }
    return instanceCache
  }

  setInstanceCache(name: string, instance: ContractInstanceWithAddress) {
    try {
      const serializableInstances: Record<string, any> = {}
      serializableInstances[name] = instance
      localStorage.setItem(this.STORAGE_KEYS.INSTANCES, JSON.stringify(serializableInstances))
    } catch (error) {
      console.warn("Error saving instances to localStorage:", error)
    }
  }

  getClassIdCache() {
    const classIdCache = new Map<string, string>()
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.CLASS_IDS)
      if (raw) {
        const serializedClassIds = JSON.parse(raw)
        for (const [key, value] of Object.entries(serializedClassIds)) {
          if (typeof value === "string") {
            classIdCache.set(key, value)
          }
        }
      }
    } catch (error) {
      console.warn("Error loading class IDs from localStorage:", error)
    }
    return classIdCache
  }

  setClassIdCache(address: string, classId: string): void {
    try {
      const serializableClassIds: Record<string, string> = {}
      serializableClassIds[address] = classId
      localStorage.setItem(this.STORAGE_KEYS.CLASS_IDS, JSON.stringify(serializableClassIds))
    } catch (error) {
      console.warn("Error saving class IDs to localStorage:", error)
    }
  }

  getRegistryData(network: NetworkType) {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.REGISTRY)
      if (!raw) return null
      const all = JSON.parse(raw) as Record<NetworkType, ContractRegistry>
      return all[network] ?? null
    } catch (error) {
      console.warn("Error loading registry data from localStorage:", error)
      return null
    }
  }

  setRegistryData(network: NetworkType, data: ContractRegistry) {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.REGISTRY)
      const all = raw ? JSON.parse(raw) : {}
      all[network] = data
      localStorage.setItem(this.STORAGE_KEYS.REGISTRY, JSON.stringify(all))
    } catch (error) {
      console.warn("Error saving registry data to localStorage:", error)
    }
  }

  // getLocalAddresses(network: NetworkType) {
  //   try {
  //     const raw = localStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
  //     if (!raw) return null
  //     const all = JSON.parse(raw) as Record<NetworkType, Record<string, any>>
  //     return all[network] ?? null
  //   } catch (error) {
  //     console.warn("Error loading local addresses from localStorage:", error)
  //     return null
  //   }
  // }

  // saveLocalAddresses(network: NetworkType, data: Record<string, any>) {
  //   try {
  //     const raw = localStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
  //     const all = raw ? JSON.parse(raw) : {}
  //     all[network] = data
  //     localStorage.setItem(this.STORAGE_KEYS.ADDRESSES, JSON.stringify(all))
  //   } catch (error) {
  //     console.warn("Error saving local addresses to localStorage:", error)
  //   }
  // }

  clearContractAddressMap() {
    this.contractAddressMap.clear()
  }

  clear() {
    try {
      localStorage.removeItem(this.STORAGE_KEYS.ARTIFACTS)
      localStorage.removeItem(this.STORAGE_KEYS.REGISTRY)
      localStorage.removeItem(this.STORAGE_KEYS.CLASS_IDS)
      localStorage.removeItem(this.STORAGE_KEYS.INSTANCES)
    } catch (error) {
      console.warn("Error clearing localStorage:", error)
    }
  }
}

/**
 * Simplified service for managing contract artifacts and instances
 */
export class ContractService {
  // private artifactCache: Map<string, ContractArtifact> = new Map()
  // private contractAddressMap: Map<string, AztecAddress> = new Map()
  // private classIdCache: Map<string, string> = new Map() // Cache for contract class IDs
  // private registryData: ContractRegistry | null = null
  private node: AztecNode
  private pxe: PXE
  private network: NetworkType
  private nodeUrl: string
  // private readonly LOCAL_STORAGE_KEY = "obsidion_addresses"
  private storage: IContractServiceStorage

  // Singleton instance
  private static instance: ContractService | null = null

  /**
   * Get the singleton instance of ContractService
   */
  public static getInstance(
    storage: IContractServiceStorage,
    node?: AztecNode,
    pxe?: PXE,
    network?: NetworkType,
  ): ContractService {
    if (!ContractService.instance) {
      if (!node || !pxe) {
        throw new Error("First call to getInstance requires node and pxe parameters")
      }
      ContractService.instance = new ContractService(storage, node, pxe, network)
      console.log("ContractService instance created")
    }
    return ContractService.instance
  }

  /**
   * Reset the singleton instance (primarily for testing)
   */
  public static resetInstance(): void {
    ContractService.instance = null
  }

  private constructor(
    storage: IContractServiceStorage,
    node: AztecNode,
    pxe: PXE,
    network: NetworkType = "testnet",
  ) {
    this.node = node
    this.pxe = pxe
    this.network = network
    this.storage = storage

    // Set node URL based on network
    this.nodeUrl = network === "sandbox" ? SANDBOX_NODE_URL : NODE_URL

    console.log(`ContractService initialized with network: ${network}, node URL: ${this.nodeUrl}`)

    // Update the node if needed
    this.updateNodeUrlIfNeeded()
  }

  /**
   * Helper method to update the node instance with the correct URL
   */
  private async updateNodeUrlIfNeeded(): Promise<void> {
    const expectedUrl = this.network === "sandbox" ? SANDBOX_NODE_URL : NODE_URL

    // If node URL doesn't match expected URL, create a new node instance
    if (this.nodeUrl !== expectedUrl) {
      console.log(`Creating new AztecNode with URL: ${expectedUrl}`)
      try {
        // Import dynamically to avoid circular dependencies
        const { createAztecNodeClient } = await import("@aztec/aztec.js")
        this.node = await createAztecNodeClient(expectedUrl)
        this.nodeUrl = expectedUrl
        console.log(`Successfully created new AztecNode with URL: ${expectedUrl}`)
      } catch (error) {
        console.error(`Failed to create new AztecNode with URL ${expectedUrl}:`, error)
      }
    }
  }

  /**
   * Set the active network
   */
  public async setActiveNetwork(network: NetworkType): Promise<void> {
    this.network = network
    this.nodeUrl = network === "sandbox" ? SANDBOX_NODE_URL : NODE_URL

    // Update the node with the correct URL
    await this.updateNodeUrlIfNeeded()

    // Clear both address and artifact caches
    // this.contractAddressMap.clear()
    // this.artifactCache.clear()
    // this.classIdCache.clear()
    this.storage.clear()
  }

  /**
   * Get the currently active network
   */
  public getActiveNetwork(): NetworkType {
    return this.network
  }

  public getNodeUrl(): string {
    return this.nodeUrl
  }

  /**
   * Fetch registry data from the Obsidion registry
   */
  public async fetchRegistry(): Promise<any> {
    try {
      // Check if we already have cached data for this network
      // if (this.registryData && this.registryData[this.network]) {
      //   console.log(`Using cached registry data for ${this.network}`)
      //   return this.registryData[this.network]
      // }
      const registryData = this.storage.getRegistryData(this.network)
      if (registryData) {
        console.log(`Using cached registry data for ${this.network}`)
        return registryData
      }

      console.log(`Fetching registry data from ${REGISTRY_URL}`)
      const response = await fetch(REGISTRY_URL)

      if (!response.ok) {
        throw new Error(`Failed to fetch registry: ${response.statusText}`)
      }

      const data = (await response.json()) as ContractRegistry
      // this.registryData = data
      this.storage.setRegistryData(this.network, data)

      // Return only the data for the active network
      const networkData = data[this.network]
      if (!networkData) {
        throw new Error(`No data found for network ${this.network} in registry`)
      }

      return networkData
    } catch (error) {
      console.error("Error fetching contract registry:", error)
      throw error
    }
  }

  public async fetchSpecificContractAddress(contract: string): Promise<AztecAddress> {
    // Try to use cached data first
    // if (this.registryData && this.registryData[this.network]) {
    //   const cachedData = this.registryData[this.network]
    //   return this.extractPropertyFromData(cachedData, contract)
    // }
    const registryData = this.storage.getRegistryData(this.network)
    if (registryData) {
      return this.extractPropertyFromData(registryData, contract)
    }

    // If no cache, fetch the data
    const networkData = await this.fetchRegistry()
    if (!networkData) {
      throw new Error(`No data found for network ${this.network} in registry`)
    }

    return this.extractPropertyFromData(networkData, contract)
  }

  /**
   * Helper method to extract a property from data using dot notation
   */
  private extractPropertyFromData(data: any, propertyPath: string): any {
    // Handle dot notation for nested properties
    if (propertyPath.includes(".")) {
      const parts = propertyPath.split(".")
      let result: any = data
      for (const part of parts) {
        if (result && typeof result === "object") {
          result = result[part]
        } else {
          return undefined
        }
      }
      return result
    }

    return data[propertyPath]
  }

  /**
   * Load contract addresses from registry or localStorage
   */
  public async loadContractAddresses(): Promise<any> {
    try {
      // Check if we already have data in the registryData cache
      // if (this.registryData && this.registryData[this.network]) {
      //   const cachedData = this.registryData[this.network]
      //   console.log("Using cached network addresses")

      //   // Make sure the addresses are processed into the map
      //   if (this.contractAddressMap.size === 0) {
      //     await this.processAddressData(cachedData)
      //   }

      //   return cachedData
      // }
      const registryData = this.storage.getRegistryData(this.network)
      if (registryData) {
        console.log("Using cached network addresses")
        // if (this.contractAddressMap.size === 0) {
        //   await this.processAddressData(registryData)
        // }
        return registryData
      }

      // For sandbox, try to load from localStorage
      if (this.network === "sandbox") {
        // const localAddresses = this.getLocalAddresses()
        // const localAddresses = this.storage.getLocalAddresses(this.network)
        // if (localAddresses && Object.keys(localAddresses).length > 0) {
        //   await this.processAddressData(localAddresses)
        //   console.log("Using addresses from localStorage")

        // Cache the data
        // if (!this.registryData) {
        //   this.registryData = {} as ContractRegistry
        // }
        // this.registryData[this.network] = localAddresses as any
        // this.storage.setRegistryData(this.network, localAddresses as any)

        // return localAddresses
        // }
        return null
      } else if (this.network === "testnet") {
        // Fetch from registry
        console.log(`Fetching registry data from ${REGISTRY_URL}`)
        const response = await fetch(REGISTRY_URL)

        if (!response.ok) {
          throw new Error(`Failed to fetch registry: ${response.statusText}`)
        }

        const data = (await response.json()) as ContractRegistry
        // this.registryData = data

        if (data[this.network]) {
          const networkData = data[this.network]
          await this.processAddressData(networkData)
          console.log(`Loaded addresses from registry for ${this.network}`)
          this.storage.setRegistryData(this.network, data)
          return networkData
        } else {
          throw new Error(`No data found for network ${this.network} in registry`)
        }
      } else {
        throw new Error(`Unsupported network ${this.network}`)
      }
    } catch (error) {
      console.error("Error loading contract addresses:", error)
      throw error
    }
  }

  /**
   * Helper method to get token address from symbol
   * Used to help with TypeScript issues in other methods
   */
  private async getTokenAddressBySymbol(tokenSymbol: string): Promise<string | undefined> {
    // Check the cache first
    // const tokenAddress = this.contractAddressMap.get(tokenSymbol)
    // if (tokenAddress) {
    //   console.log(`Found token address in cache: ${tokenAddress.toString()}`)
    //   return tokenAddress.toString()
    // }
    const registryData = this.storage.getRegistryData(this.network)
    if (registryData) {
      return this.extractPropertyFromData(registryData, `tokens.${tokenSymbol}`)
    }

    // Check registry
    const networkData = await this.fetchRegistry()
    const tokens = networkData.tokens as Record<string, string>

    if (tokens && typeof tokens === "object" && tokens[tokenSymbol]) {
      const tokenAddressStr = tokens[tokenSymbol]
      if (typeof tokenAddressStr === "string") {
        console.log(`Found token address in registry: ${tokenAddressStr}`)
        // Cache for future use
        const address = AztecAddress.fromString(tokenAddressStr)
        // this.contractAddressMap.set(tokenSymbol, address)
        this.storage.setContractAddress(tokenSymbol, address)
        return tokenAddressStr
      }
    }

    return undefined
  }

  public async loadSpecificContractAddress(contract: string): Promise<any> {
    // Handle dot notation for tokens (e.g., "tokens.ETH")
    if (contract.startsWith("tokens.")) {
      const parts = contract.split(".")
      if (parts.length === 2) {
        const tokenSymbol = parts[1]
        if (!tokenSymbol) {
          return undefined
        }

        // Make sure addresses are loaded
        // if (this.contractAddressMap.size === 0) {
        //   await this.loadContractAddresses()
        // }
        if (this.storage.getContractAddressMap().size === 0) {
          await this.loadContractAddresses()
        }

        return await this.getTokenAddressBySymbol(tokenSymbol)
      }
    }

    // For non-token addresses
    const contractAddresses = await this.loadContractAddresses()
    return contractAddresses[contract]
  }

  /**
   * Process address data into the address map
   */
  private async processAddressData(data: any): Promise<void> {
    console.log("Processing address data:", JSON.stringify(data, null, 2))

    // Clear existing addresses
    // this.contractAddressMap.clear()
    this.storage.clearContractAddressMap()

    // Add non-token addresses
    for (const [key, value] of Object.entries(data)) {
      if (key !== "tokens" && typeof value === "string") {
        // Skip empty addresses
        if (!value || value.trim() === "") {
          console.warn(`Skipping empty address for ${key}`)
          continue
        }

        try {
          const address = AztecAddress.fromString(value)
          // this.contractAddressMap.set(key, address)
          this.storage.setContractAddress(key, address)
          console.log(`Added address for ${key}: ${address.toString()}`)
        } catch (error) {
          console.warn(`Skipping invalid address for ${key}: ${value} - ${error}`)
        }
      }
    }

    // Add token addresses
    if (data.tokens && typeof data.tokens === "object") {
      for (const [symbol, address] of Object.entries(data.tokens)) {
        if (typeof address === "string") {
          // Skip empty addresses
          if (!address || address.trim() === "") {
            console.warn(`Skipping empty token address for ${symbol}`)
            continue
          }

          try {
            const aztecAddress = AztecAddress.fromString(address)
            // this.contractAddressMap.set(symbol, aztecAddress)
            this.storage.setContractAddress(symbol, aztecAddress)
            console.log(`Added token address for ${symbol}: ${aztecAddress.toString()}`)
          } catch (error) {
            console.warn(`Skipping invalid token address for ${symbol}: ${address} - ${error}`)
          }
        }
      }
    }

    // console.log(`Successfully processed ${this.contractAddressMap.size} valid addresses`)
    // console.log(`Available contracts: ${Array.from(this.contractAddressMap.keys()).join(", ")}`)
    const contractAddressMap = this.storage.getContractAddressMap()
    console.log(`Successfully processed ${contractAddressMap.size} valid addresses`)
    console.log(`Available contracts: ${Array.from(contractAddressMap.keys()).join(", ")}`)
  }

  /**
   * Get addresses from localStorage for sandbox environment
   */
  // private getLocalAddresses(): Record<string, any> | null {
  //   try {
  //     const storedData = localStorage.getItem(this.LOCAL_STORAGE_KEY)
  //     if (!storedData) return null

  //     const parsedData = JSON.parse(storedData)
  //     return parsedData[this.network] || null
  //   } catch (error) {
  //     console.warn("Error reading from localStorage:", error)
  //     return null
  //   }
  // }

  /**
   * Store contract addresses
   */
  // public async saveContractAddresses(
  //   addressData: Record<string, any>,
  //   persist: boolean = false,
  // ): Promise<void> {
  //   try {
  //     await this.processAddressData(addressData)

  //     // Optionally persist to localStorage (only for sandbox)
  //     if (persist && this.network === "sandbox") {
  //       let storedData = localStorage.getItem(this.LOCAL_STORAGE_KEY)
  //       let parsedData = storedData ? JSON.parse(storedData) : {}

  //       parsedData[this.network] = {
  //         ...(parsedData[this.network] || {}),
  //         ...addressData,
  //       }

  //       localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(parsedData))
  //     }
  //   } catch (error: any) {
  //     console.error("Error saving contract addresses:", error)
  //     throw error
  //   }
  // }

  /**
   * Register a local contract address directly in the contract map
   * This is useful during tests when contracts are deployed on-the-fly
   * and need to be immediately available to other services
   */
  public registerLocalContract(name: string, address: AztecAddress): void {
    console.log(`Registering local contract "${name}" at address ${address.toString()}`)

    // Store in the contract address map
    // this.contractAddressMap.set(name, address)
    this.storage.setContractAddress(name, address)

    // If this is a token contract, also add it to tokens map for convenience
    if (name.startsWith("token:") || name === "ETH" || name === "DAI" || name === "USDC") {
      const tokenSymbol = name.startsWith("token:") ? name.split(":")[1] : name
      assert(tokenSymbol, `Invalid token format: ${name}`)
      // this.contractAddressMap.set(tokenSymbol, address)
      this.storage.setContractAddress(tokenSymbol, address)
      console.log(`Also registered as token "${tokenSymbol}"`)
    }
  }

  /**
   * Get a contract address by name
   */
  public async getContractAddress(contract: string): Promise<AztecAddress> {
    // Make sure addresses are loaded
    // if (this.contractAddressMap.size === 0) {
    //   console.log(`Contract address map is empty, loading addresses first...`)
    //   await this.loadContractAddresses()
    // }
    if (this.storage.getContractAddressMap().size === 0) {
      console.log(`Contract address map is empty, loading addresses first...`)
      await this.loadContractAddresses()
    }

    // console.log(`Looking for contract ${contract} in map of size ${this.contractAddressMap.size}`)
    const contractAddressMap = this.storage.getContractAddressMap()
    console.log(`Looking for contract ${contract} in map of size ${contractAddressMap.size}`)

    // Debug: Log all available contract names
    console.log(`Available contracts: ${Array.from(contractAddressMap.keys()).join(", ")}`)

    // Handle token contracts with dot notation (e.g., "tokens.ETH")
    if (contract.startsWith("tokens.")) {
      const parts = contract.split(".")
      if (parts.length === 2) {
        const tokenSymbol = parts[1]
        if (!tokenSymbol) {
          throw new Error(`Invalid token format: ${contract}`)
        }

        // Try to get the token address
        // const tokenAddress = this.contractAddressMap.get(tokenSymbol)
        const tokenAddress = this.storage.getContractAddress(tokenSymbol)
        if (tokenAddress) {
          return tokenAddress
        }

        // Try registry
        const addressStr = await this.getTokenAddressBySymbol(tokenSymbol)
        if (addressStr) {
          return AztecAddress.fromString(addressStr)
        }

        throw new Error(`Token ${tokenSymbol} not found for network ${this.network}`)
      }
    }

    // Rest of the method remains the same
    if (contract.startsWith("token:")) {
      const tokenSymbol = contract.split(":")[1]
      if (!tokenSymbol) {
        throw new Error(`Token symbol not found for contract ${contract}`)
      }
      // const address = this.contractAddressMap.get(tokenSymbol)
      // if (address) {
      //   return address
      // }
      const address = this.storage.getContractAddress(tokenSymbol)
      if (address) {
        return address
      }
      throw new Error(`Token ${tokenSymbol} not found for network ${this.network}`)
    }

    // Handle other contracts
    // const address = this.contractAddressMap.get(contract)
    // if (address) {
    //   console.log(`Found address for ${contract}: ${address.toString()}`)
    //   return address
    // }
    const address = this.storage.getContractAddress(contract)
    if (address) {
      console.log(`Found address for ${contract}: ${address.toString()}`)
      return address
    }

    // Try fetching from registry directly as fallback
    // Probably no need.
    // try {
    //   console.log(`Address not found in map, trying to fetch from registry directly...`)
    //   const networkData = await this.fetchRegistry()
    //   const value = networkData[contract]

    //   if (value && typeof value === "string") {
    //     const aztecAddress = AztecAddress.fromString(value)
    //     // Cache for future use
    //     // this.contractAddressMap.set(contract, aztecAddress)
    //     this.storage.setContractAddress(contract, aztecAddress)
    //     console.log(`Found address in registry: ${aztecAddress.toString()}`)
    //     return aztecAddress
    //   }
    // } catch (error) {
    //   console.error(`Error fetching from registry: ${error}`)
    // }

    throw new Error(`Contract ${contract} not found for network ${this.network}`)
  }

  /**
   * Get a contract instance
   */
  public async getArtifact(contract: string): Promise<ContractArtifact> {
    // Check cache first
    // const cachedArtifact = this.artifactCache.get(contract)
    // if (cachedArtifact) {
    //   console.log(`Returning cached artifact for ${contract}`)
    //   return cachedArtifact
    // }
    const cachedArtifact = this.storage.getArtifactCache().get(contract)
    if (cachedArtifact) {
      console.log(`Returning cached artifact for ${contract}`)
      return cachedArtifact
    }

    try {
      // Try the getArtifactForContract method which includes better handling
      return await this.getArtifactForContract(contract)
    } catch (error) {
      console.error(`Error in getArtifact for contract ${contract}:`, error)
      throw error
    }
  }

  public async getArtifactForContract(contract: string): Promise<ContractArtifact> {
    try {
      // Check if already cached
      // if (this.artifactCache.has(contract)) {
      //   console.log(`Using cached artifact for ${contract}`)
      //   return this.artifactCache.get(contract)!
      // }
      const cachedArtifact = this.storage.getArtifactCache().get(contract)
      if (cachedArtifact) {
        console.log(`Using cached artifact for ${contract}`)
        return cachedArtifact
      }

      // Save current network to restore later
      const currentNetwork = this.network

      try {
        // Temporarily switch to testnet for artifact fetching
        if (this.network !== "testnet") {
          console.log(`Temporarily using testnet to fetch artifact for ${contract}`)
          // Only change network variable, don't clear caches or change node
          this.network = "testnet"
        }

        // Make sure addresses are loaded for testnet
        // if (this.contractAddressMap.size === 0) {
        //   await this.loadContractAddresses()
        // }
        if (this.storage.getContractAddressMap().size === 0) {
          await this.loadContractAddresses()
        }

        // Get the address (from testnet)
        const address = await this.getContractAddress(contract)
        console.log(`Got testnet address for ${contract}: ${address.toString()}`)

        // Get the class ID and download artifact from testnet
        const noirArtifact = await this.downloadArtifactForAddress(address.toString())

        // Convert and cache
        const contractArtifact = loadContractArtifact(noirArtifact) as unknown as ContractArtifact
        // this.artifactCache.set(contract, contractArtifact)
        this.storage.setArtifactCache(contract, contractArtifact)

        return contractArtifact
      } finally {
        // Restore original network
        if (currentNetwork !== "testnet") {
          console.log(`Restoring network to ${currentNetwork}`)
          this.network = currentNetwork

          // Clear the contractAddressMap if we're in a different network
          // but keep the artifact (which is now cached)
          // this.contractAddressMap.clear()
          this.storage.clearContractAddressMap()
        }
      }
    } catch (error) {
      console.error(`Error getting artifact for contract ${contract}:`, error)
      throw error
    }
  }

  /**
   * Download the artifact for a specific address
   * Always uses the common artifacts repository regardless of current network
   */
  private async downloadArtifactForAddress(address: string): Promise<NoirCompiledContract> {
    try {
      console.log(`Getting class ID for contract at ${address}`)

      // First get the class ID for the contract address
      const classId = await this.getClassIdForContractAddress(address)

      if (!classId) {
        throw new Error(`Could not get class ID for contract at ${address}`)
      }

      // All artifacts for all networks are stored in the same repository
      console.log(
        `Downloading artifact for class ID ${classId} from ${ARTIFACTS_URL}/${classId}.json`,
      )
      const response = await fetch(`${ARTIFACTS_URL}/${classId}.json`)

      if (!response.ok) {
        throw new Error(`Failed to fetch artifact for class ID ${classId}: ${response.statusText}`)
      }

      const data = (await response.json()) as NoirCompiledContract
      console.log(`Successfully downloaded artifact for class ID ${classId}`)

      // Convert to NoirCompiledContract
      const noirArtifact = loadContractArtifact(data) as unknown as NoirCompiledContract
      return noirArtifact
    } catch (error) {
      console.error(`Error downloading artifact for address ${address}:`, error)
      throw error
    }
  }

  public async getArtifactForClassId(classId: string): Promise<ContractArtifact> {
    const response = await fetch(`${ARTIFACTS_URL}/${classId}.json`)
    const data = await response.json()
    return loadContractArtifact(data) as unknown as ContractArtifact
  }

  /**
   * Get the class ID for a contract
   */
  public async getClassIdForContract(contract: string): Promise<string> {
    // First get the address
    const address = await this.getContractAddress(contract)
    const addressStr = address.toString()

    // Check if we have a cached class ID for this address
    // if (this.classIdCache.has(addressStr)) {
    //   console.log(`Using cached class ID for ${contract} at ${addressStr}`)
    //   return this.classIdCache.get(addressStr)!
    // }
    const cachedClassId = this.storage.getClassIdCache().get(addressStr)
    if (cachedClassId) {
      console.log(`Using cached class ID for ${contract} at ${addressStr}`)
      return cachedClassId
    }

    // Otherwise fetch the class ID
    const classId = await this.getClassIdForContractAddress(addressStr)

    // Cache the result
    // this.classIdCache.set(addressStr, classId)
    this.storage.setClassIdCache(addressStr, classId)

    return classId
  }

  /**
   * Get the class ID for a contract address
   */
  private async getClassIdForContractAddress(address: string): Promise<string> {
    // Check if we have a cached class ID for this address
    // if (this.classIdCache.has(address)) {
    //   console.log(`Using cached class ID for contract at ${address}`)
    //   return this.classIdCache.get(address)!
    // }
    const cachedClassId = this.storage.getClassIdCache().get(address)
    if (cachedClassId) {
      console.log(`Using cached class ID for contract at ${address}`)
      return cachedClassId
    }

    try {
      // Always use testnet node URL for getting class IDs
      const apiUrl = NODE_URL
      console.log(`Fetching class ID for contract at ${address} from node ${apiUrl}`)
      const response = await fetch(apiUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 10 ** 10),
          method: "node_getContract",
          params: [address],
        }),
      })

      const data = await response.json()
      if (data.error) {
        throw new Error(`Failed to get contract: ${data.error.message}`)
      }
      if (!data.result) {
        throw new Error("No result returned from the API")
      }

      const classId = data.result.originalContractClassId
      console.log(`Found class ID for contract at ${address}: ${classId}`)

      // Cache the result
      // this.classIdCache.set(address, classId)
      this.storage.setClassIdCache(address, classId)

      return classId
    } catch (error) {
      console.error(`Failed to get class ID for contract at ${address}:`, error)
      throw error
    }
  }

  /**
   * Get a contract instance for a specific contract by name
   */
  public async getContract(contract: string, account: AccountWallet): Promise<ContractBase> {
    try {
      // Get the contract address
      const contractAddress = await this.getContractAddress(contract)

      // Get the artifact
      const artifact = await this.getArtifact(contract)

      // Create the contract instance
      return (await Contract.at(contractAddress, artifact, account)) as unknown as ContractBase
    } catch (error) {
      console.error(`Error getting contract ${contract}:`, error)
      throw error
    }
  }

  public async getContractWithArtifactandAddress(
    contractAddress: AztecAddress,
    account: AccountWallet,
    artifact: ContractArtifact,
  ): Promise<any> {
    return (await Contract.at(contractAddress, artifact, account)) as unknown as ContractBase
  }

  public async registerContractWithAddress(contractAddress: AztecAddress): Promise<AztecAddress> {
    try {
      console.log(`Registering contract at address ${contractAddress.toString()}`)

      // Check if already registered
      try {
        const metadata = await this.pxe.getContractMetadata(contractAddress)
        if (metadata && metadata.contractInstance) {
          console.log(`Contract at ${contractAddress.toString()} is already registered`)

          // Special case for obsidionDeployerFPC - check if this is the deployer address
          // if (
          //   this.contractAddressMap.has("obsidionDeployerFPC") &&
          //   this.contractAddressMap.get("obsidionDeployerFPC")?.equals(contractAddress)
          // ) {
          //   await this.registerObsidionDeployerAccount()
          // }

          const cachedAddress = this.storage.getContractAddress("obsidionDeployerFPC")
          if (cachedAddress && cachedAddress.equals(contractAddress)) {
            await this.registerObsidionDeployerAccount()
          }
          return contractAddress
        }
      } catch (e) {
        // Contract not registered yet, continue
      }

      // Get contract instance
      const contractInstance = await this.node.getContract(contractAddress)
      if (!contractInstance) {
        throw new Error(`Contract instance not found for ${contractAddress.toString()}`)
      }

      // Get the artifact for this address
      try {
        // Download the artifact for this address
        const noirArtifact = await this.downloadArtifactForAddress(contractAddress.toString())
        const artifact = loadContractArtifact(noirArtifact) as unknown as ContractArtifact

        // Register the contract with PXE
        await this.pxe.registerContract({
          instance: contractInstance,
          artifact: artifact,
        })

        // Special case for obsidionDeployerFPC - check if this is the deployer address
        // if (
        //   this.contractAddressMap.has("obsidionDeployerFPC") &&
        //   this.contractAddressMap.get("obsidionDeployerFPC")?.equals(contractAddress)
        // ) {
        //   await this.registerObsidionDeployerAccountWithAddressAndInstance(
        //     contractAddress,
        //     contractInstance,
        //   )
        // }

        const cachedAddress = this.storage.getContractAddress("obsidionDeployerFPC")
        if (cachedAddress && cachedAddress.equals(contractAddress)) {
          await this.registerObsidionDeployerAccountWithAddressAndInstance(
            contractAddress,
            contractInstance,
          )
        }
        console.log(`Successfully registered contract at ${contractAddress.toString()}`)
      } catch (error) {
        console.error(`Error registering contract at ${contractAddress.toString()}:`, error)

        // For testnet, don't fail if we can't get the artifact
        if (this.network === "testnet") {
          console.warn(`Error registering contract on testnet, continuing despite error`)
        } else {
          throw error
        }
      }

      return contractAddress
    } catch (error) {
      console.error(`Error registering contract at ${contractAddress.toString()}:`, error)
      throw error
    }
  }

  /**
   * Register a contract with PXE
   */
  public async registerContractWithName(contract: string): Promise<AztecAddress | undefined> {
    try {
      // Get contract address
      const contractAddress = await this.getContractAddress(contract)
      if (!contractAddress) {
        console.warn(`No address found for contract ${contract}, skipping registration`)
        return undefined
      }

      console.log(`Registering contract ${contract} at address ${contractAddress.toString()}`)

      // Check if already registered
      try {
        const metadata = await this.pxe.getContractMetadata(contractAddress)
        if (metadata && metadata.contractInstance) {
          console.log(`Contract ${contract} is already registered`)

          // Special case for obsidionDeployerFPC
          if (contract === "obsidionDeployerFPC") {
            await this.registerObsidionDeployerAccount()
          }

          return contractAddress
        }
      } catch (e) {
        // Contract not registered yet, continue
        console.log(`Contract ${contract} not yet registered, proceeding with registration`)
      }

      // Get contract instance
      let contractInstance: ContractInstanceWithAddress | undefined
      if (this.storage.getInstanceCache().has(contract)) {
        contractInstance = this.storage.getInstanceCache().get(contract)
      }

      if (!contractInstance) {
        contractInstance = await this.node.getContract(contractAddress)

        if (contractInstance) {
          this.storage.setInstanceCache(contract, contractInstance)
        }
      }

      if (!contractInstance) {
        console.warn(`Contract instance not found for ${contract}, skipping registration`)
        return undefined
      }

      // Special handling for testnet
      if (this.network === "testnet") {
        // For obsidionDeployerFPC, just register the account
        if (contract === "obsidionDeployerFPC") {
          await this.registerObsidionDeployerAccountWithAddressAndInstance(
            contractAddress,
            contractInstance,
          )
          return contractAddress
        }

        // For other contracts on testnet, try to get artifact but don't fail if we can't
        try {
          const artifact = await this.getArtifact(contract)
          await this.pxe.registerContract({
            instance: contractInstance,
            artifact: artifact,
          })
        } catch (error) {
          console.warn(`Error registering contract ${contract} on testnet:`, error)
          // Continue despite the error for testnet
        }
      } else {
        // For sandbox, require the artifact
        const artifact = await this.getArtifact(contract)
        await this.pxe.registerContract({
          instance: contractInstance,
          artifact: artifact,
        })

        // For obsidionDeployerFPC, also register the account
        if (contract === "obsidionDeployerFPC") {
          await this.registerObsidionDeployerAccountWithAddressAndInstance(
            contractAddress,
            contractInstance,
          )
        }
      }

      return contractAddress
    } catch (error) {
      console.error(`Error registering contract ${contract}:`, error)
      throw error
    }
  }

  /**
   * Register the obsidion deployer account
   */
  public async registerObsidionDeployerAccount(): Promise<void> {
    try {
      // Check if we're in sandbox mode - don't register in sandbox
      if (this.network === "sandbox") {
        console.log("Skipping obsidion deployer registration in sandbox mode")
        return
      }

      const address = await this.getContractAddress("obsidionDeployerFPC")
      console.log("address", address)

      // Check if the account is already registered
      try {
        const metadata = await this.pxe.getContractMetadata(address)
        if (metadata && metadata.contractInstance) {
          console.log("Obsidion deployer account is already registered")
          return
        }
      } catch (e) {
        // Contract not registered yet, continue
      }

      let instance: ContractInstanceWithAddress | undefined
      if (this.storage.getInstanceCache().has("obsidionDeployerFPC")) {
        instance = this.storage.getInstanceCache().get("obsidionDeployerFPC")
      } else {
        instance = await this.node.getContract(address)
        if (instance) {
          this.storage.setInstanceCache("obsidionDeployerFPC", instance)
        }
      }

      if (!instance) {
        throw new Error(`Contract instance not found for ${address.toString()}`)
      }

      console.log("instance", instance)
      await this.registerObsidionDeployerAccountWithAddressAndInstance(address, instance)
    } catch (error) {
      console.error("Error in registerObsidionDeployerAccount:", error)
      // Don't throw - this is not critical for sandbox mode
    }
  }

  /**
   * Helper to register the obsidion deployer account
   */
  public async registerObsidionDeployerAccountWithAddressAndInstance(
    address: AztecAddress,
    instance?: ContractInstanceWithAddress,
  ): Promise<void> {
    try {
      // Check if we're in sandbox mode - don't register in sandbox
      if (this.network === "sandbox") {
        console.log("Skipping obsidion deployer registration in sandbox mode")
        return
      }

      // Check if the account is already registered
      try {
        const metadata = await this.pxe.getContractMetadata(address)
        if (metadata && metadata.contractInstance) {
          console.log("Obsidion deployer account is already registered")
          return
        }
      } catch (e) {
        // Contract not registered yet, continue
      }

      // Get instance if not provided
      if (!instance) {
        const contractInstance = await this.node.getContract(address)
        if (!contractInstance) {
          throw new Error(`Contract instance not found for ${address.toString()}`)
        }
        instance = contractInstance
      }

      const obsidionDeployerFPCWallet = await (
        await AccountManager.create(
          this.pxe,
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          new ObsidionDeployerFPCContractService(
            GrumpkinScalar.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
            this.node,
          ),
          instance.salt,
        )
      ).getWallet()

      if (instance) {
        await this.pxe.registerAccount(
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          await computePartialAddress(instance),
        )

        await this.pxe.registerContract({
          instance: instance,
          artifact: await this.getArtifact("obsidionDeployerFPC"),
        })

        console.log(`Successfully registered obsidion deployer account`)
      }
    } catch (error) {
      console.error(`Error registering obsidion deployer account:`, error)
      // Don't throw - this is not critical for sandbox mode
    }
  }

  /**
   * Register all contracts for the current network
   */
  public async registerAllContracts(): Promise<void> {
    console.log(
      `Starting contract registration for ${this.network} using node URL: ${this.nodeUrl}`,
    )

    // Make sure we have the right node URL set
    await this.updateNodeUrlIfNeeded()

    // Make sure addresses are loaded
    // if (this.contractAddressMap.size === 0) {
    //   await this.loadContractAddresses()
    // }

    const cachedAddresses = this.storage.getContractAddressMap()
    if (cachedAddresses.size === 0) {
      await this.loadContractAddresses()
    }

    // Register main contracts first
    const mainContracts = [
      "obsidionDeployerFPC",
      "webauthnModule",
      "devModule",
      "emailRegistry",
      "identityRegistry",
    ]

    for (const contract of mainContracts) {
      // if (this.contractAddressMap.has(contract)) {
      //   try {
      //     await this.registerContractWithName(contract)
      //     console.log(`Successfully registered ${contract}`)
      //   } catch (error) {
      //     console.error(`Error registering ${contract}:`, error)
      //   }
      // }
      const cachedAddress = this.storage.getContractAddress(contract)
      if (cachedAddress) {
        console.log(`Using cached address for ${contract}`)
        await this.registerContractWithName(contract)
        console.log(`Successfully registered ${contract}`)
      }
    }

    // Register tokens
    const tokenSymbols = ["ETH", "DAI", "USDC"]
    for (const symbol of tokenSymbols) {
      // if (this.contractAddressMap.has(symbol)) {
      if (this.storage.getContractAddress(symbol)) {
        try {
          // For tokens, we need to get the address and register directly
          // const tokenAddress = this.contractAddressMap.get(symbol)!
          const tokenAddress = this.storage.getContractAddress(symbol)
          if (!tokenAddress) {
            console.warn(`Token address not found for ${symbol}`)
            continue
          }

          // Get contract instance
          const tokenInstance = await this.node.getContract(tokenAddress)
          if (!tokenInstance) {
            console.warn(`Token instance not found for ${symbol}`)
            continue
          }

          // Try to get artifact and register
          try {
            const noirArtifact = await this.downloadArtifactForAddress(tokenAddress.toString())
            const tokenArtifact = loadContractArtifact(noirArtifact)

            await this.pxe.registerContract({
              instance: tokenInstance,
              artifact: tokenArtifact,
            })

            console.log(`Successfully registered token ${symbol}`)
          } catch (error) {
            console.error(`Error registering token ${symbol}:`, error)

            // For testnet, continue despite errors
            if (this.network === "testnet") {
              console.log(`Skipping artifact registration for token ${symbol} on testnet`)
            }
          }
        } catch (error) {
          console.error(`Error processing token ${symbol}:`, error)
        }
      }
    }

    console.log(`Completed contract registration for ${this.network}`)
  }

  /**
   * Register a user account contract
   */
  public async registerUserAccount(
    address: AztecAddress,
    secretKey: string,
    artifact: ContractArtifact,
  ): Promise<void> {
    try {
      // Get the contract instance
      const instance = await this.node.getContract(address)
      if (!instance) {
        throw new Error(`Account contract not found at ${address.toString()}`)
      }

      // Register the contract
      await this.pxe.registerContract({
        instance: instance,
        artifact: artifact,
      })

      // Register the account with the private key
      const partialAddress = await computePartialAddress(instance)
      await this.pxe.registerAccount(Fr.fromString(secretKey), partialAddress)

      console.log(`Successfully registered user account at ${address.toString()}`)
    } catch (error) {
      console.error(`Error registering user account:`, error)
      throw error
    }
  }

  // /**
  //  * Import contract addresses from localStorage
  //  * Used primarily for sandbox environment
  //  */
  // public async importLocalContractAddresses(persist: boolean = false): Promise<boolean> {
  //   try {
  //     // Check if we have addresses in localStorage
  //     // const localAddresses = this.getLocalAddresses()
  //     const localAddresses = this.storage.getLocalAddresses(this.network)
  //     if (localAddresses && Object.keys(localAddresses).length > 0) {
  //       // Process the addresses
  //       await this.processAddressData(localAddresses)
  //       console.log(
  //         `Imported ${Object.keys(localAddresses).length} contract addresses from localStorage`,
  //       )
  //       return true
  //     }
  //     console.log("No addresses found in localStorage to import")
  //     return false
  //   } catch (error) {
  //     console.error("Error importing contract addresses from localStorage:", error)
  //     return false
  //   }
  // }
}
