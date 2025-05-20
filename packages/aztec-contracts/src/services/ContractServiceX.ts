//purpose of this class is to get all of the artifacts when they are needed within the app.

import {
  AccountManager,
  AztecNode,
  Fr,
  GrumpkinScalar,
  PXE,
  AztecAddress,
  ContractBase,
  AccountWallet,
  Contract,
} from "@aztec/aztec.js"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { computePartialAddress, ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { OBSIDION_DEPLOYER_SECRET_KEY } from "../fee/feeJuiceDeployer.js"
import { ObsidionDeployerFPCContractService } from "./ObsidionDeployerFPCService.js"
import { ADDRESS_REGISTRY_URL, ARTIFACT_REGISTRY_URL } from "../utils/constants.js"

// Registry response interface
interface ContractRegistry {
  [network: string]: {
    obsidionDeployerFPC: string
    obsidionDeployerFPCSigningKey: string
    webauthnModule: string
    devModule: string
    ETH: string
    DAI: string
    USDC: string
    fpcAddress: string
    emailRegistry: string
    identityRegistry: string
    burnerContract: boolean
    [key: string]: any
  }
}

type NetworkType = "testnet" | "sandbox"

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  getArtifactCache(): Map<ContractName, ContractArtifact>
  getContractAddressMap(): Map<ContractName, AztecAddress>
  getContractAddress(name: ContractName): AztecAddress | null
  getInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress>
  setArtifactCache(contract: ContractName, artifact: ContractArtifact): void
  setContractAddress(name: ContractName, address: AztecAddress): void
  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): void
  getAddressesFromRegistry(): ContractRegistry | null
  setAddressesToRegistry(data: ContractRegistry): void
  clearContractAddressMap(): void
  clear(): void
}

// NodeContractServiceStorage.ts
export class NodeContractServiceStorage implements IContractServiceStorage {
  // top‐level maps, keyed by network
  private artifactCache = new Map<NetworkType, Map<ContractName, ContractArtifact>>()
  private contractAddressMap = new Map<NetworkType, Map<ContractName, AztecAddress>>()
  private instanceCache = new Map<NetworkType, Map<AztecAddress, ContractInstanceWithAddress>>()
  private addressRegistryData = new Map<NetworkType, ContractRegistry>()

  constructor(private network: NetworkType) {}

  //––– Helpers to lazily initialize per-network maps –––
  private ensureArtifactCache(): Map<ContractName, ContractArtifact> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
  }

  private ensureAddressMap(): Map<ContractName, AztecAddress> {
    if (!this.contractAddressMap.has(this.network)) {
      this.contractAddressMap.set(this.network, new Map())
    }
    return this.contractAddressMap.get(this.network)!
  }

  private ensureInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress> {
    if (!this.instanceCache.has(this.network)) {
      this.instanceCache.set(this.network, new Map())
    }
    return this.instanceCache.get(this.network)!
  }

  //––– Artifact cache –––
  getArtifactCache(): Map<ContractName, ContractArtifact> {
    return this.ensureArtifactCache()
  }
  setArtifactCache(name: ContractName, artifact: ContractArtifact): void {
    this.ensureArtifactCache().set(name, artifact)
  }

  //––– Address map –––
  getContractAddressMap(): Map<ContractName, AztecAddress> {
    return this.ensureAddressMap()
  }
  getContractAddress(name: ContractName): AztecAddress | null {
    return this.ensureAddressMap().get(name) ?? null
  }
  setContractAddress(name: ContractName, address: AztecAddress): void {
    this.ensureAddressMap().set(name, address)
  }
  clearContractAddressMap(): void {
    this.ensureAddressMap().clear()
  }

  //––– Instance cache –––
  getInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress> {
    return this.ensureInstanceCache()
  }
  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): void {
    this.ensureInstanceCache().set(address, instance)
  }

  //––– Registry data –––
  getAddressesFromRegistry(): ContractRegistry | null {
    return this.addressRegistryData.get(this.network) ?? null
  }
  setAddressesToRegistry(data: ContractRegistry): void {
    this.addressRegistryData.set(this.network, data)
  }

  //––– Clear everything for *this* network –––
  clear(): void {
    this.ensureArtifactCache().clear()
    this.ensureAddressMap().clear()
    this.ensureInstanceCache().clear()
    this.addressRegistryData.delete(this.network)
  }
}

// BrowserContractServiceStorage.ts
type NetworkMap<T> = Record<NetworkType, Record<string, T>>

export class BrowserContractServiceStorage implements IContractServiceStorage {
  private contractAddressMap: Map<NetworkType, Map<ContractName, AztecAddress>> = new Map()
  private artifactCache = new Map<NetworkType, Map<ContractName, ContractArtifact>>()
  private readonly STORAGE_KEYS = {
    INSTANCES: "obsidion_contracts_instances",
    ADDRESSES: "obsidion_contracts_addresses",
  }

  constructor(private network: NetworkType) {}

  //––– Generic helpers to load/save a network-map from localStorage –––
  private loadMap<T>(key: keyof typeof this.STORAGE_KEYS): Record<string, T> {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS[key])
      if (!raw) return {}
      const all = JSON.parse(raw) as NetworkMap<T>
      return (all[this.network] as Record<string, T>) ?? {}
    } catch (e) {
      console.warn(`Error loading ${key} for ${this.network}:`, e)
      return {}
    }
  }

  private saveMap<T>(
    key: keyof typeof this.STORAGE_KEYS,
    mapForThisNetwork: Record<string, T>,
  ): void {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS[key])
      const all = raw ? (JSON.parse(raw) as NetworkMap<T>) : ({} as NetworkMap<T>)
      all[this.network] = mapForThisNetwork
      localStorage.setItem(this.STORAGE_KEYS[key], JSON.stringify(all))
    } catch (e) {
      console.warn(`Error saving ${key} for ${this.network}:`, e)
    }
  }

  private ensureAddressMap(): Map<ContractName, AztecAddress> {
    if (!this.contractAddressMap.has(this.network)) {
      this.contractAddressMap.set(this.network, new Map())
    }
    return this.contractAddressMap.get(this.network)!
  }

  private ensureArtifactCache(): Map<ContractName, ContractArtifact> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
  }

  //––– Artifact cache –––
  getArtifactCache(): Map<ContractName, ContractArtifact> {
    return this.ensureArtifactCache()
  }
  setArtifactCache(name: ContractName, artifact: ContractArtifact): void {
    this.ensureArtifactCache().set(name, artifact)
  }

  //––– Address map –––
  getContractAddressMap(): Map<ContractName, AztecAddress> {
    return this.ensureAddressMap()
  }
  getContractAddress(name: ContractName): AztecAddress | null {
    return this.ensureAddressMap().get(name) ?? null
  }
  setContractAddress(name: ContractName, address: AztecAddress): void {
    this.ensureAddressMap().set(name, address)
  }
  clearContractAddressMap(): void {
    this.ensureAddressMap().clear()
  }

  //––– Instances –––
  getInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress> {
    const obj = this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    return new Map(
      Object.entries(obj).map(([address, instance]) => [
        AztecAddress.fromString(address),
        instance,
      ]),
    )
  }

  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): void {
    const obj = this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    obj[address.toString()] = instance
    this.saveMap("INSTANCES", obj)
  }

  //––– Registry Data –––
  getAddressesFromRegistry(): ContractRegistry | null {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
      if (!raw) return null
      const all = JSON.parse(raw) as Record<NetworkType, ContractRegistry>
      return all[this.network] ?? null
    } catch (e) {
      console.warn("Error loading addresses data:", e)
      return null
    }
  }

  setAddressesToRegistry(data: ContractRegistry): void {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
      const all = raw
        ? (JSON.parse(raw) as Record<NetworkType, ContractRegistry>)
        : ({} as Record<NetworkType, ContractRegistry>)
      all[this.network] = data
      localStorage.setItem(this.STORAGE_KEYS.ADDRESSES, JSON.stringify(all))
    } catch (e) {
      console.warn("Error saving addresses data:", e)
    }
  }

  clear() {
    try {
      this.saveMap<ContractInstanceWithAddress>("INSTANCES", {})
      try {
        const raw = localStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
        const all = raw
          ? (JSON.parse(raw) as Record<NetworkType, ContractRegistry>)
          : ({} as Record<NetworkType, ContractRegistry>)
        delete all[this.network]
        localStorage.setItem(this.STORAGE_KEYS.ADDRESSES, JSON.stringify(all))
      } catch (e) {
        console.warn("Error clearing addresses data:", e)
      }
      this.contractAddressMap.clear()
      this.artifactCache.clear()
    } catch (error) {
      console.warn("Error clearing localStorage:", error)
    }
  }
}

const DEFAULT_CONTRACTS_NAME = [
  "obsidionDeployerFPC",
  "webauthnModule",
  "devModule",
  "emailRegistry",
  "identityRegistry",
  "burnerContract",
  "ETH",
  "DAI",
  "USDC",
] as const

type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]

/**
 * Simplified service for managing contract artifacts and instances
 */
export class ContractService {
  private node: AztecNode
  private pxe: PXE
  private network: NetworkType
  private storage: IContractServiceStorage
  private addressRegistryURL: string
  private artifactRegistryURL: string
  private contracts: ContractName[]
  // Singleton instance
  private static instance: ContractService | null = null

  /**
   * Get the singleton instance of ContractService
   */
  public static getInstance(
    node: AztecNode,
    pxe: PXE,
    network: NetworkType,
    addressRegistryURL: string = ADDRESS_REGISTRY_URL,
    artifactRegistryURL: string = ARTIFACT_REGISTRY_URL,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
  ): ContractService {
    if (!ContractService.instance) {
      let storage: IContractServiceStorage
      if (typeof window !== "undefined") {
        storage = new BrowserContractServiceStorage(network)
      } else {
        storage = new NodeContractServiceStorage(network)
      }
      ContractService.instance = new ContractService(
        storage,
        node,
        pxe,
        network,
        addressRegistryURL,
        artifactRegistryURL,
        contracts,
      )
      console.log("ContractService instance created")
    }
    console.log("using existing ContractService instance")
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
    network: NetworkType,
    addressRegistryURL: string,
    artifactRegistryURL: string,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
  ) {
    this.storage = storage
    this.node = node
    this.pxe = pxe
    this.network = network
    this.addressRegistryURL = addressRegistryURL
    this.artifactRegistryURL = artifactRegistryURL
    this.contracts = contracts
  }

  /**
   * Get the currently active network
   */
  public getActiveNetwork(): NetworkType {
    return this.network
  }

  public getAddressRegistryURL(): string {
    return this.addressRegistryURL
  }

  public getArtifactRegistryURL(): string {
    return this.artifactRegistryURL
  }

  public getContracts(): ContractName[] {
    return this.contracts
  }

  /**
   * Set the active network
   */
  public async setActiveNetwork(node: AztecNode, pxe: PXE, network: NetworkType): Promise<void> {
    // TODO: network validation by fetching chain id from both node and pxe
    this.node = node
    this.pxe = pxe
    this.network = network
  }

  public setAddressRegistryURL(url: string): void {
    this.addressRegistryURL = url
  }

  public setArtifactRegistryURL(url: string): void {
    this.artifactRegistryURL = url
  }

  public setContracts(contracts: ContractName[]): void {
    this.contracts = contracts
  }

  /**
   * Fetch registry data from the Obsidion registry
   */
  public async fetchAddressesForRegistry(): Promise<ContractRegistry | null> {
    try {
      // Check if we already have cached data for this network
      const registryData = this.storage.getAddressesFromRegistry()
      if (registryData) {
        console.log(`Using cached registry data for ${this.network}`)
        return registryData
      }

      console.log(`Fetching registry data from ${this.addressRegistryURL}`)
      const response = await fetch(this.addressRegistryURL)

      if (!response.ok) {
        throw new Error(`Failed to fetch registry: ${response.statusText}`)
      }

      const data = (await response.json()) as ContractRegistry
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

  /**
   * Process address data into the address map
   */
  private async processAddressData(data: ContractRegistry[NetworkType]): Promise<void> {
    console.log("Processing address data:", JSON.stringify(data, null, 2))

    // Clear existing addresses
    this.storage.clearContractAddressMap()

    // Add non-token addresses
    for (const [key, value] of Object.entries(data) as [ContractName, string][]) {
      if (typeof value === "string") {
        // Skip empty addresses
        if (!value || value.trim() === "") {
          console.warn(`Skipping empty address for ${key}`)
          continue
        }

        try {
          const address = AztecAddress.fromString(value)
          this.storage.setContractAddress(key, address)
          console.log(`Added address for ${key}: ${address.toString()}`)
        } catch (error) {
          console.warn(`Skipping invalid address for ${key}: ${value} - ${error}`)
        }
      }
    }

    const contractAddressMap = this.storage.getContractAddressMap()
    console.log(`Successfully processed ${contractAddressMap.size} valid addresses`)
    console.log(`Available contracts: ${Array.from(contractAddressMap.keys()).join(", ")}`)
  }

  /**
   * Register a local contract address directly in the contract map
   * This is useful during tests when contracts are deployed on-the-fly
   * and need to be immediately available to other services
   */
  public registerLocalContract(name: ContractName, address: AztecAddress): void {
    console.log(`Registering local contract "${name}" at address ${address.toString()}`)
    // Store in the contract address map
    this.storage.setContractAddress(name, address)
  }

  private async loadContractsIfNeeded(): Promise<void> {
    if (this.storage.getContractAddressMap().size === 0) {
      console.log(`Contract address map is empty, loading addresses first...`)
      await this.fetchAddressesForRegistry()
    }
  }

  /**
   * Get a contract address by name
   */
  public async getContractAddress(contract: ContractName): Promise<AztecAddress> {
    // Make sure addresses are loaded
    await this.loadContractsIfNeeded()

    // Handle other contracts
    const address = this.storage.getContractAddress(contract)
    if (address) {
      console.log(`Found address for ${contract}: ${address.toString()}`)
      return address
    }

    throw new Error(`Contract ${contract} not found for network ${this.network}`)
  }

  public async fetchSpecificContractAddress(contract: ContractName): Promise<AztecAddress> {
    await this.loadContractsIfNeeded()

    const contractAddress = this.storage.getContractAddress(contract)
    if (contractAddress) {
      return contractAddress
    }

    // Try to use cached data first
    const registryData = this.storage.getAddressesFromRegistry()
    const registryDataMap = registryData?.[this.network]
    if (registryDataMap) {
      const rawAddress = registryDataMap[contract]
      if (rawAddress && typeof rawAddress === "string") {
        const address = AztecAddress.fromString(rawAddress)
        this.storage.setContractAddress(contract, address)
        return address
      }
    }

    // If no cache, fetch the data
    const networkData = await this.fetchAddressesForRegistry()
    if (networkData) {
      const rawAddress = networkData[contract]
      if (rawAddress && typeof rawAddress === "string") {
        const address = AztecAddress.fromString(rawAddress)
        this.storage.setContractAddress(contract, address)
        return address
      }
    }

    throw new Error(`No address found for contract ${contract}`)
  }

  /**
   * Get a contract instance for a specific contract by name
   */
  public async getContract(contract: ContractName, account: AccountWallet): Promise<ContractBase> {
    try {
      // Get the contract address
      const contractAddress = await this.getContractAddress(contract)

      // Get the artifact
      const artifact = await this.getArtifactForContract(contract)

      // Create the contract instance
      return (await Contract.at(contractAddress, artifact, account)) as unknown as ContractBase
    } catch (error) {
      console.error(`Error getting contract ${contract}:`, error)
      throw error
    }
  }

  public async getContractWithArtifactAndAddress(
    contractAddress: AztecAddress,
    account: AccountWallet,
    artifact: ContractArtifact,
  ): Promise<any> {
    return (await Contract.at(contractAddress, artifact, account)) as unknown as ContractBase
  }

  public async getContractInstance(contract: ContractName): Promise<ContractInstanceWithAddress> {
    const address = await this.getContractAddress(contract)
    if (!address) {
      throw new Error(`Could not get contract address for contract ${contract}`)
    }

    return this.getContractInstanceWithAddress(address)
  }

  private async getContractInstanceWithAddress(
    address: AztecAddress,
  ): Promise<ContractInstanceWithAddress> {
    const cachedInstance = this.storage.getInstanceCache().get(address)
    if (cachedInstance) {
      console.log(`Using cached instance for contract at ${address}`)
      return cachedInstance
    }

    try {
      const instance = await this.node.getContract(address)

      if (!instance) {
        throw new Error(`Could not get contract instance for contract at ${address.toString()}`)
      }

      this.storage.setInstanceCache(address, instance)
      return instance
    } catch (error) {
      console.error(`Error getting contract instance for contract ${address.toString()}:`, error)
      throw error
    }
  }

  /**
   * Get the class ID for a contract
   */
  public async getClassIdForContract(contract: ContractName): Promise<Fr> {
    // First get the address
    const address = await this.getContractAddress(contract)
    return await this.getClassIdForContractAddress(address)
  }

  /**
   * Get the class ID for a contract address
   */
  private async getClassIdForContractAddress(address: AztecAddress): Promise<Fr> {
    try {
      const instance = await this.getContractInstanceWithAddress(address)

      const classId = instance?.currentContractClassId || undefined
      console.log("classId", classId)

      if (!classId) {
        throw new Error(`Could not get class ID for contract at ${address}`)
      }

      return classId
    } catch (error) {
      console.error(`Failed to get class ID for contract at ${address}:`, error)
      throw error
    }
  }

  public async getArtifactForContract(contract: ContractName): Promise<ContractArtifact> {
    try {
      // Check if already cached
      const cachedArtifact = this.storage.getArtifactCache().get(contract)
      if (cachedArtifact) {
        console.log(`Using cached artifact for ${contract}`)
        return cachedArtifact
      }

      // Make sure addresses are loaded for testnet
      await this.loadContractsIfNeeded()

      // Get the address (from testnet)
      const address = await this.getContractAddress(contract)
      console.log(`Got testnet address for ${contract}: ${address.toString()}`)

      // // Get the class ID and download artifact from testnet
      // const contractArtifact = await this.getArtifactForAddress(address)
      const classId = await this.getClassIdForContract(contract)
      const contractArtifact = await this.getArtifactForClassId(classId)

      this.storage.setArtifactCache(contract, contractArtifact)

      return contractArtifact
    } catch (error) {
      console.error(`Error getting artifact for contract ${contract}:`, error)
      throw error
    }
  }

  public async getArtifactForClassId(classId: Fr): Promise<ContractArtifact> {
    console.log(
      `Downloading artifact for class ID ${classId} from ${this.artifactRegistryURL}/${classId}.json`,
    )
    try {
      const response = await fetch(`${this.artifactRegistryURL}/${classId}.json`)
      const data = await response.json()
      return loadContractArtifact(data) as unknown as ContractArtifact
    } catch (error) {
      console.error(`Error getting artifact for class ID ${classId}:`, error)
      throw error
    }
  }

  /**
   * Register all contracts for the current network
   */
  public async registerAllContracts(): Promise<void> {
    // Make sure addresses are loaded
    await this.loadContractsIfNeeded()

    for (const contract of this.contracts) {
      const cachedAddress = this.storage.getContractAddress(contract)
      if (cachedAddress) {
        try {
          console.log(`Using cached address for ${contract}`)
          await this.registerContractWithName(contract)
          console.log(`Successfully registered ${contract}`)
        } catch (error) {
          console.error(`Error registering ${contract}:`, error)
        }
      }
    }
  }

  /**
   * Register a contract with PXE
   */
  public async registerContractWithName(contract: ContractName): Promise<AztecAddress | undefined> {
    try {
      // Get contract address
      const contractAddress = await this.getContractAddress(contract)
      if (!contractAddress) {
        console.warn(`No address found for contract ${contract}, skipping registration`)
        return undefined
      }

      const artifact = await this.getArtifactForContract(contract)

      return await this.registerContractWithAddress(contractAddress, artifact)
    } catch (error) {
      console.error(`Error registering contract ${contract}:`, error)
      throw error
    }
  }

  public async registerContractWithAddress(
    contractAddress: AztecAddress,
    contractArtifact?: ContractArtifact,
  ): Promise<AztecAddress> {
    try {
      const obsidionDeployerFPCAddress = this.storage.getContractAddress("obsidionDeployerFPC")
      console.log(`Registering contract at address ${contractAddress.toString()}`)

      // Check if already registered
      let isObsidionDeployerFPCRegistered = false
      try {
        const metadata = await this.pxe.getContractMetadata(contractAddress)
        if (metadata && metadata.contractInstance) {
          if (obsidionDeployerFPCAddress && obsidionDeployerFPCAddress === contractAddress) {
            isObsidionDeployerFPCRegistered = true
          } else {
            return contractAddress
          }
        }
      } catch (e) {
        // Contract not registered yet, continue
        console.log(`Contract not registered yet, continuing despite error`)
      }

      const contractInstance = await this.getContractInstanceWithAddress(contractAddress)

      if (isObsidionDeployerFPCRegistered) {
        // Special case for obsidionDeployerFPC - register account additionally
        await this.registerObsidionDeployerAccount(contractAddress, contractInstance)
        return contractAddress
      }

      // Get the artifact for this address
      try {
        const artifact =
          contractArtifact ??
          (await this.getArtifactForClassId(contractInstance.currentContractClassId))
        // Register the contract with PXE
        await this.pxe.registerContract({
          instance: contractInstance,
          artifact: artifact,
        })

        console.log(`Successfully registered contract at ${contractAddress.toString()}`)
      } catch (error) {
        console.error(`Error registering contract at ${contractAddress.toString()}:`, error)
        throw error
      }

      return contractAddress
    } catch (error) {
      console.error(`Error registering contract at ${contractAddress.toString()}:`, error)
      throw error
    }
  }

  /**
   * Helper to register the obsidion deployer account
   */
  // if instance not provided, which means contract is registered.
  public async registerObsidionDeployerAccount(
    address: AztecAddress,
    instance: ContractInstanceWithAddress,
  ): Promise<void> {
    try {
      // Check if the account is already registered
      const registeredAccounts = await this.pxe.getRegisteredAccounts()
      if (registeredAccounts.some((acc) => acc.address.equals(address))) {
        console.log(`Obsidion deployer account is already registered`)
        return
      }

      const accManager = await AccountManager.create(
        this.pxe,
        Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
        new ObsidionDeployerFPCContractService(
          GrumpkinScalar.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          this.node,
        ),
        instance.salt,
      )

      await accManager.register()
    } catch (error) {
      console.error(`Error registering obsidion deployer account:`, error)
      // Don't throw - this is not critical for sandbox mode
    }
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
      const instance = await this.getContractInstanceWithAddress(address)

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
}
