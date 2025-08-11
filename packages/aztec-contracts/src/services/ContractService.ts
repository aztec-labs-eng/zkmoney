//purpose of this class is to get all of the artifacts when they are needed within the app.

import {
  AztecNode,
  Fr,
  PXE,
  AztecAddress,
  ContractBase,
  AccountWallet,
  Contract,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { ContractArtifact, ContractArtifactSchema, loadContractArtifact } from "@aztec/stdlib/abi"
import {
  CompleteAddress,
  computePartialAddress,
  ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { OBSIDION_DEPLOYER_SECRET_KEY } from "../fee/feeJuiceDeployer.js"
import { ADDRESS_REGISTRY_URL, ARTIFACT_REGISTRY_URL } from "../utils/constants.js"
import { assert } from "ts-essentials"

export const CONTRACT_SERVICE_VERSION = "0.2.0"
const networks = ["testnet", "sandbox"]

interface MyscContractData {
  obsidionDeployerFPCSigningKey: string
  burnerContract: boolean
}

interface ArtifactOptions {
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
  dirPath?: string
}

type NetworkType = "testnet" | "sandbox"

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  getLocalVersion(): string
  setLocalVersion(version: string): void
  switchNetwork(network: NetworkType): void
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>>
  setArtifactCache(contract: ContractName, artifactPromise: Promise<ContractArtifact>): void
  getContractAddressMap(): Map<ContractName, AztecAddress>
  getContractAddress(name: ContractName): AztecAddress | null
  getInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress>
  setContractAddress(name: ContractName, address: AztecAddress): void
  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): void
  getMyscContractData(): MyscContractData | null
  setMyscContractData(data: MyscContractData): void
  getArtifactHashCache(): Map<ContractName, string>
  setArtifactHashCache(name: ContractName, hash: string): void
  removeContract(name: ContractName): void
  clearContractAddressMap(): void
  clear(): void
}

// NodeContractServiceStorage.ts
export class NodeContractServiceStorage implements IContractServiceStorage {
  // top‐level maps, keyed by network
  private artifactHashCache = new Map<ContractName, string>()
  private instanceCache = new Map<NetworkType, Map<AztecAddress, ContractInstanceWithAddress>>()
  private contractAddressMap = new Map<NetworkType, Map<ContractName, AztecAddress>>()
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private myscContractData = new Map<NetworkType, MyscContractData>()

  constructor(private version: string, private network: NetworkType = "testnet") {}

  public switchNetwork(network: NetworkType) {
    this.network = network
  }

  getLocalVersion(): string {
    return this.version
  }

  setLocalVersion(version: string): void {
    this.version = version
  }

  //––– Helpers to lazily initialize per-network maps –––
  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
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

  //--- Artifact Hash Cache –––
  getArtifactHashCache(): Map<ContractName, string> {
    return this.artifactHashCache
  }
  setArtifactHashCache(name: ContractName, hash: string): void {
    this.artifactHashCache.set(name, hash)
  }

  //––– Artifact cache –––
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    return this.ensureArtifactCache()
  }
  setArtifactCache(name: ContractName, artifactPromise: Promise<ContractArtifact>): void {
    this.ensureArtifactCache().set(name, artifactPromise)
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

  getMyscContractData(): MyscContractData | null {
    return this.myscContractData.get(this.network) ?? null
  }
  setMyscContractData(data: MyscContractData): void {
    this.myscContractData.set(this.network, data)
  }

  removeContract(name: ContractName): void {
    const address = this.getContractAddress(name)
    if (!address) return
    this.artifactHashCache.delete(name)
    this.ensureArtifactCache().delete(name)
    this.ensureAddressMap().delete(name)
    this.ensureInstanceCache().delete(address)
    this.myscContractData.delete(this.network)
  }

  //––– Clear everything for *this* network –––
  clear(): void {
    this.version = ""
    this.artifactHashCache.clear()
    this.ensureArtifactCache().clear()
    this.ensureAddressMap().clear()
    this.ensureInstanceCache().clear()
    this.myscContractData.delete(this.network)
  }
}

// BrowserContractServiceStorage.ts
type NetworkMap<T> = Record<NetworkType, Record<string, T>>

export class BrowserContractServiceStorage implements IContractServiceStorage {
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private readonly STORAGE_KEYS = {
    ARTIFACT_HASH: "obsidion_contracts_artifact_hash",
    INSTANCES: "obsidion_contracts_instances",
    ADDRESSES: "obsidion_contracts_addresses",
    MYSC: "obsidion_contracts_mysc",
    VERSION: "obsidion_contracts_version",
  }

  constructor(private network: NetworkType = "testnet") {
    this.setLocalVersion(this.getLocalVersion() || CONTRACT_SERVICE_VERSION)
  }

  public switchNetwork(network: NetworkType) {
    this.network = network
  }

  getLocalVersion(): string {
    return localStorage.getItem(this.STORAGE_KEYS.VERSION) ?? ""
  }

  setLocalVersion(version: string): void {
    localStorage.setItem(this.STORAGE_KEYS.VERSION, version)
  }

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

  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
  }

  //––– Artifact cache –––
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    return this.ensureArtifactCache()
  }
  setArtifactCache(name: ContractName, artifactPromise: Promise<ContractArtifact>): void {
    this.ensureArtifactCache().set(name, artifactPromise)
  }

  //––– Address map –––
  getContractAddressMap(): Map<ContractName, AztecAddress> {
    const obj = this.loadMap<string>("ADDRESSES")
    return new Map(
      Object.entries(obj).map(([name, address]) => [
        name as ContractName,
        AztecAddress.fromString(address),
      ]),
    )
  }
  getContractAddress(name: ContractName): AztecAddress | null {
    const obj = this.loadMap<string>("ADDRESSES")
    return obj[name] ? AztecAddress.fromString(obj[name]) : null
  }
  setContractAddress(name: ContractName, address: AztecAddress): void {
    const obj = this.loadMap<string>("ADDRESSES")
    obj[name] = address.toString()
    this.saveMap("ADDRESSES", obj)
  }
  clearContractAddressMap(): void {
    this.saveMap("ADDRESSES", {})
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

  //---Artifact Hash Cache –––
  getArtifactHashCache(): Map<ContractName, string> {
    return new Map(Object.entries(this.loadMap<string>("ARTIFACT_HASH"))) as Map<
      ContractName,
      string
    >
  }
  setArtifactHashCache(name: ContractName, hash: string): void {
    const obj = this.loadMap<string>("ARTIFACT_HASH")
    obj[name] = hash
    this.saveMap("ARTIFACT_HASH", obj)
  }

  //––– Mysc Contract Data –––
  getMyscContractData(): MyscContractData | null {
    const obj = this.loadMap<MyscContractData>("MYSC")
    return obj[this.network] ?? null
  }

  setMyscContractData(data: MyscContractData): void {
    const obj = this.loadMap<MyscContractData>("MYSC")
    obj[this.network] = data
    this.saveMap("MYSC", obj)
  }

  removeContract(name: ContractName): void {
    const address = this.getContractAddress(name)
    if (!address) return

    const obj = this.loadMap<string>("ADDRESSES")
    delete obj[name]
    this.saveMap("ADDRESSES", obj)

    const obj2 = this.loadMap<string>("ARTIFACT_HASH")
    delete obj2[name]
    this.saveMap("ARTIFACT_HASH", obj2)

    const obj3 = this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    delete obj3[address.toString()]
    this.saveMap("INSTANCES", obj3)

    // artifact cache
    this.ensureArtifactCache().delete(name)
  }

  //––– Clear everything for *this* network –––
  clear() {
    try {
      this.saveMap<string>("ARTIFACT_HASH", {})
      this.saveMap<ContractInstanceWithAddress>("INSTANCES", {})
      this.saveMap<MyscContractData>("MYSC", {})
      this.clearContractAddressMap()
      this.artifactCache.clear()
      localStorage.removeItem(this.STORAGE_KEYS.VERSION)
    } catch (error) {
      console.warn("Error clearing localStorage:", error)
    }
  }
}

const DEFAULT_CONTRACTS_NAME = [
  "obsidionAccount",
  "obsidionDeployerFPC",
  "webauthnModule",
  "devModule",
  "emailRegistry",
  "identityRegistry",
  "WETH",
  "DAI",
  "USDC",
  "tokenDripper",
  "accountEscrow",
] as const

export type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]

export const isContractArtifact = (obj: any): obj is ContractArtifact => {
  return obj && typeof obj === "object" && "functions" in obj && "name" in obj
}

const getHardcodedArtifact = async (contract: ContractName, options?: ArtifactOptions) => {
  const dirPath = options?.dirPath || "../../src/artifacts/target"
  let artifactJson = null

  if (contract === "obsidionAccount") {
    artifactJson = await dynamicImport(`${dirPath}/account/obsidion_account-ObsidionAccount.json`)
  }
  if (contract === "obsidionDeployerFPC") {
    console.log("loading obsidion deployer fpc artifact")
    artifactJson = await dynamicImport(
      `${dirPath}/obsidion_deployer_fpc/obsidion_deployer_fpc-ObsidionDeployerFPC.json`,
    )
  }
  if (contract === "webauthnModule") {
    artifactJson = await dynamicImport(
      `${dirPath}/webauthn/webauthn_authenticator-WebauthnModule.json`,
    )
  }
  if (contract === "devModule") {
    artifactJson = await dynamicImport(`${dirPath}/dev/dev_authenticator-DevModule.json`)
  }
  if (contract === "emailRegistry") {
    artifactJson = await dynamicImport(
      `${dirPath}/email_registry/email_registry-EmailRegistry.json`,
    )
  }
  if (contract === "identityRegistry") {
    artifactJson = await dynamicImport(
      `${dirPath}/identity_registry/identity_registry-IdentityRegistry.json`,
    )
  }
  if (contract === "USDC" || contract === "DAI" || contract === "WETH") {
    if (options?.useLocalArtifactForToken) {
      artifactJson = await dynamicImport(`${dirPath}/wonderland_token/token_contract-Token.json`)
    } else {
      return (await import(`@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js`))
        .TokenContractArtifact as ContractArtifact
    }
  }
  if (contract === "tokenDripper") {
    if (options?.useLocalArtifactForToken) {
      artifactJson = await dynamicImport(`${dirPath}/dripper/dripper-Dripper.json`)
    } else {
      return (
        await import(`@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper.js`)
      ).DripperContractArtifact as ContractArtifact
    }
  }
  if (contract === "accountEscrow") {
    artifactJson = await dynamicImport(
      `${dirPath}/account_escrow/account_escrow-AccountEscrow.json`,
    )
  }

  return loadContractArtifact(artifactJson as NoirCompiledContract)
}

const dynamicImport = async (path: string) => {
  return await import(/* @vite-ignore */ path)
}

let isArtifactFetchInProgress: Map<string, Promise<ContractArtifact>> | null = null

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
  private artifactOptions: ArtifactOptions
  // Singleton instance
  private static instance: ContractService | null = null

  /**
   * Get the singleton instance of ContractService
   */
  public static getInstance(
    node?: AztecNode,
    pxe?: PXE,
    network?: NetworkType,
    artifactOptions?: ArtifactOptions,
    addressRegistryURL: string = ADDRESS_REGISTRY_URL,
    artifactRegistryURL: string = ARTIFACT_REGISTRY_URL,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
  ): ContractService {
    if (!ContractService.instance) {
      let storage: IContractServiceStorage
      if (!node || !pxe) {
        throw new Error("First call to getInstance requires node and pxe parameters")
      }

      if (typeof window !== "undefined") {
        storage = new BrowserContractServiceStorage(network)
      } else {
        storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network)
      }
      ContractService.instance = new ContractService(
        storage,
        node,
        pxe,
        network,
        addressRegistryURL,
        artifactRegistryURL,
        contracts,
        artifactOptions,
      )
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
    addressRegistryURL: string,
    artifactRegistryURL: string,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
    artifactOptions?: ArtifactOptions,
  ) {
    this.storage = storage
    this.node = node
    this.pxe = pxe
    this.network = network
    this.addressRegistryURL = addressRegistryURL
    this.artifactRegistryURL = artifactRegistryURL
    this.contracts = contracts
    this.artifactOptions = artifactOptions || {
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
    }
  }

  /**
   * Get the currently active network
   */
  public getActiveNetwork(): NetworkType {
    return this.network
  }

  public getPXE(): PXE {
    return this.pxe
  }

  public getNode(): AztecNode {
    return this.node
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

  public getVersion(): string {
    return this.storage.getLocalVersion()
  }

  /**
   * Set the active network
   */
  public async setActiveNetwork(node: AztecNode, pxe: PXE, network: NetworkType): Promise<void> {
    // TODO: network validation by fetching chain id from both node and pxe
    this.node = node
    this.pxe = pxe
    this.network = network
    this.storage.switchNetwork(network)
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

  public setVersion(version: string): void {
    this.storage.setLocalVersion(version)
  }

  /**
   * Get the current artifact options
   */
  public getArtifactOptions(): ArtifactOptions {
    return { ...this.artifactOptions }
  }

  /**
   * Set the artifact options
   */
  public setArtifactOptions(options: ArtifactOptions): void {
    this.artifactOptions = { ...options }
    // Clear artifact cache when options change
    this.clearArtifactCache()
  }

  /**
   * Fetch registry data from the Obsidion registry
   */
  public async fetchAddressesForRegistry(): Promise<void> {
    console.log(`fetchAddressesForRegistry...`)

    // (useHardcodedArtifact === true && network === sandbox) means we are using local contracts and artifacts
    if (this.artifactOptions.useHardcodedArtifact && this.network === "sandbox") return

    try {
      // TODO: make this promise
      const response = await fetch(this.addressRegistryURL)

      if (!response.ok) {
        throw new Error(`Failed to fetch registry: ${response.statusText}`)
      }

      const data = await response.json()
      const contractsData = data[this.storage.getLocalVersion()]
      if (!contractsData) {
        throw new Error(`No data found for version ${this.storage.getLocalVersion()} in registry`)
      }

      // Set the contract addresses into map
      for (const contract of this.contracts) {
        const contractData = contractsData[contract]

        // address is a nested object in the registry
        const rawAddress = contractData.address?.[this.network]
        if (rawAddress && typeof rawAddress === "string") {
          try {
            const address = AztecAddress.fromString(rawAddress)
            this.storage.setContractAddress(contract, address)
          } catch (error) {
            console.error(`Error parsing address for ${contract}:`, error)
          }
        }

        const artifactHash = contractData.artifactHash
        if (artifactHash) {
          this.storage.setArtifactHashCache(contract, artifactHash)
        }

        // special cases
        const obsidionDeployerFPCSigningKey = contractData.signingKey?.[this.network]
        if (obsidionDeployerFPCSigningKey) {
          this.setMyscContractData("obsidionDeployerFPCSigningKey", obsidionDeployerFPCSigningKey)
        }
      }

      // return data
    } catch (error) {
      console.error("Error fetching contract registry:", error)
      throw error
    }
  }

  /**
   * Register a local contract address directly in the contract map
   * This is useful during tests when contracts are deployed on-the-fly
   * and need to be immediately available to other services
   */
  public setContractAddress(name: ContractName, address: AztecAddress): void {
    console.log(`Registering local contract "${name}" at address ${address.toString()}`)
    // Store in the contract address map
    this.storage.setContractAddress(name, address)
  }

  private async loadContractsIfNeeded(): Promise<void> {
    const hasAnyContractAddress = this.storage.getContractAddressMap().size > 0
    const hasContract = this.contracts.some((contract) => this.storage.getContractAddress(contract))
    if (!hasAnyContractAddress || !hasContract) {
      console.log(`Contract address map is empty, loading addresses first...`)
      await this.fetchAddressesForRegistry()
    }
  }

  public async getContractAddress(contract: ContractName): Promise<AztecAddress | undefined> {
    await this.loadContractsIfNeeded()

    // Try to use in-memorycached data first
    const contractAddress = this.storage.getContractAddress(contract)
    if (contractAddress) {
      return contractAddress
    }

    return undefined
  }

  public async getContractAddresses(): Promise<AztecAddress[]> {
    return Array.from(this.storage.getContractAddressMap().values())
  }

  /**
   * Get a contract instance for a specific contract by name
   */
  public async getContract(contract: ContractName, account: AccountWallet): Promise<ContractBase> {
    try {
      // Get the contract address
      const contractAddress = await this.getContractAddress(contract)

      if (!contractAddress) {
        throw new Error(`No address found for contract ${contract}`)
      }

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

  // maybe not needed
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
    console.log("getClassIdForContract. contract:", contract)
    // First get the address
    try {
      const address = await this.getContractAddress(contract)
      if (!address) {
        throw new Error(`No address found for contract ${contract}`)
      }
      return await this.getClassIdForContractAddress(address)
    } catch (error) {
      console.error(`Failed to get class ID for contract ${contract}:`, error)
      throw error
    }
  }

  /**
   * Get the class ID for a contract address
   */
  private async getClassIdForContractAddress(address: AztecAddress): Promise<Fr> {
    try {
      const instance = await this.getContractInstanceWithAddress(address)
      const classId = instance?.originalContractClassId || undefined

      if (!classId) {
        throw new Error(`Could not get class ID for contract at ${address}`)
      }

      return classId
    } catch (error) {
      console.error(`Failed to get class ID for contract at ${address}:`, error)
      throw error
    }
  }

  // TODO: how to optionally load hardcoded artifacts?
  // also, in sandbox, you wanna load the artifact with the class id deployed on testnet.
  // how to handle this?

  public async getArtifactForContract(contract: ContractName): Promise<ContractArtifact> {
    console.log("getting artifact for contract", contract, "on network", this.network)
    // Check if already cached
    const cachedArtifactPromise = this.storage.getArtifactCache().get(contract)
    if (cachedArtifactPromise) {
      console.log(`Using cached artifact for ${contract}`)
      return await cachedArtifactPromise
    }

    // if useHardcodedArtifact is true, load the artifact from the local path
    if (this.artifactOptions.useHardcodedArtifact) {
      const artifact = await getHardcodedArtifact(contract, this.artifactOptions)
      if (!artifact) {
        throw new Error(`No hardcoded artifact found for contract ${contract}`)
      }

      this.storage.setArtifactCache(contract, Promise.resolve(artifact))
      return artifact
    }

    try {
      // Create a new promise for fetching the artifact
      const artifactPromise = (async () => {
        try {
          // Get the artifact hash for the contract
          const artifactHash = await this.getArtifactHashForContract(contract)
          if (!artifactHash) {
            throw new Error(`No artifact hash found for contract ${contract}`)
          }
          return await this.getArtifactByHash(artifactHash)
        } catch (error) {
          console.error(`Error getting artifact for contract ${contract}:`, error)
          throw error
        }
      })()

      this.storage.setArtifactCache(contract, artifactPromise)

      return artifactPromise
    } catch (error) {
      console.error(`Error getting artifact for contract ${contract}:`, error)
      throw error
    }
  }

  // Add a cache for artifacts by address
  private artifactByAddressCache: Map<string, Promise<ContractArtifact>> = new Map()

  // how to optionally load hardcoded artifacts?
  public async getArtifactForAddress(address: AztecAddress): Promise<ContractArtifact> {
    const addressKey = address.toString()
    // Check cache first
    if (this.artifactByAddressCache.has(addressKey)) {
      return await this.artifactByAddressCache.get(addressKey)!
    }

    // Otherwise, load and cache
    const artifactPromise = (async () => {
      try {
        // Reverse lookup: find contract name by address
        const contractAddressMap = this.storage.getContractAddressMap()
        let contractName: ContractName | undefined = undefined
        for (const [name, addr] of contractAddressMap.entries()) {
          if (addr.equals(address)) {
            contractName = name
            break
          }
        }

        // If useHardcodedArtifact and contract name found, use getHardcodedArtifact
        if (this.artifactOptions.useHardcodedArtifact && contractName) {
          const artifact = await getHardcodedArtifact(contractName, this.artifactOptions)
          if (!artifact) {
            throw new Error(`No hardcoded artifact found for contract at address ${addressKey}`)
          }
          return artifact
        }

        // Fallback to existing logic
        const instance = await this.getContractInstanceWithAddress(address)
        const classId = instance.currentContractClassId
        const artifactHash = await this.getArtifactHashByClassId(classId)
        return await this.getArtifactByHash(artifactHash)
      } catch (error) {
        console.error(`Error getting artifact for address ${addressKey}:`, error)
        throw error
      }
    })()

    this.artifactByAddressCache.set(addressKey, artifactPromise)
    return artifactPromise
  }

  private async getArtifactByHash(artifactHash: string): Promise<ContractArtifact> {
    // Initialize the map if it doesn't exist
    if (!isArtifactFetchInProgress) {
      isArtifactFetchInProgress = new Map()
    }

    // Check if this artifact is already being fetched or cached
    const existingPromise = isArtifactFetchInProgress.get(artifactHash)
    if (existingPromise) {
      console.log(`Using cached artifact promise for hash ${artifactHash}`)
      return existingPromise
    }

    console.log(
      `Getting artifact by hash ${artifactHash} from ${this.artifactRegistryURL}/${artifactHash}`,
    )

    // Create and store the fetch promise
    const fetchPromise = (async () => {
      try {
        const response = await fetch(`${this.artifactRegistryURL}/${artifactHash}`, {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
          },
        })
        const data = await response.json()
        const artifact = ContractArtifactSchema.parse(JSON.parse(JSON.stringify(data)))
        // Keep successful artifacts in cache - don't remove them
        return artifact
      } catch (error) {
        // Only remove failed fetches from the cache
        isArtifactFetchInProgress?.delete(artifactHash)
        throw error
      }
    })()

    isArtifactFetchInProgress.set(artifactHash, fetchPromise)
    return fetchPromise
  }

  public async getArtifactHashForContract(contract: ContractName): Promise<string | undefined> {
    const hasAnyArtifactHash = this.storage.getArtifactHashCache().size > 0
    const hasArtifactHash = this.storage.getArtifactHashCache().has(contract)
    if (!hasAnyArtifactHash || !hasArtifactHash) {
      await this.fetchAddressesForRegistry()
    }

    const cachedArtifactHash = this.storage.getArtifactHashCache().get(contract)
    if (cachedArtifactHash) {
      console.log(`Using cached artifact hash for ${contract}`)
      return cachedArtifactHash
    }
    return undefined
  }

  // patch: to use old artifact registry and fetch artifact by artifact hash instead of class id.
  private async getArtifactHashByClassId(classId: Fr): Promise<string> {
    try {
      // TODO: artifact hash should be cached too. so that we don't have to fetch it from the node every time.
      const contractClass = await this.node.getContractClass(classId)
      if (!contractClass || !contractClass.artifactHash) {
        throw new Error(`Could not get contract class or artifact hash for class ID ${classId}`)
      }
      const artifactHash = contractClass.artifactHash
      return artifactHash.toString()
    } catch (error) {
      console.error(`Error getting artifact hash for class ID ${classId}:`, error)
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
      console.log(`contract: ${contract}`)
      const cachedAddress = this.storage.getContractAddress(contract)
      console.log(`cachedAddress: ${cachedAddress}`)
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
  public async registerContractWithName(contract: ContractName): Promise<void> {
    try {
      // Get contract address
      const contractAddress = await this.getContractAddress(contract)
      if (!contractAddress) {
        return
      }

      await this.registerContractWithAddress(contractAddress, contract)
    } catch (error) {
      console.error(`Error registering contract ${contract}:`, error)
      throw error
    }
  }

  public async registerContractWithAddress(
    contractAddress: AztecAddress,
    contractName?: ContractName,
  ): Promise<void> {
    try {
      // Check if already registered
      // let contractInstance: ContractInstanceWithAddress | null = null
      // const metadata = await this.pxe.getContractMetadata(contractAddress)
      // if (metadata && metadata.contractInstance) {
      //   if (obsidionDeployerFPCAddress && obsidionDeployerFPCAddress.equals(contractAddress)) {
      //     // This path means obsidionDeployerFPC contract is already registered but maybe not account.
      //     // Special case for obsidionDeployerFPC - perform accountManager.register()
      //     await this.registerObsidionDeployerAccount(contractAddress, metadata.contractInstance)
      //   }
      //   return
      // } else {
      //   contractInstance = await this.getContractInstanceWithAddress(contractAddress)
      // }

      const contractInstance: ContractInstanceWithAddress | null =
        await this.getContractInstanceWithAddress(contractAddress)
      // const metadata = await this.pxe.getContractMetadata(contractAddress)
      // if (metadata && metadata.contractInstance) {
      //   if (obsidionDeployerFPCAddress && obsidionDeployerFPCAddress.equals(contractAddress)) {
      //     // This path means obsidionDeployerFPC contract is already registered but maybe not account.
      //     // Special case for obsidionDeployerFPC - perform accountManager.register()
      //     await this.registerObsidionDeployerAccount(contractAddress, metadata.contractInstance)
      //   }
      //   return
      // } else {
      //   contractInstance =
      // }

      if (!contractInstance) {
        throw new Error(`Contract instance not found for contract at ${contractAddress.toString()}`)
      }
      // Get the artifact for this address
      let artifact: ContractArtifact
      if (contractName) {
        artifact = await this.getArtifactForContract(contractName)
      } else {
        assert(
          this.network == "testnet",
          `Fetching artifact for class id only for contracts on ${this.network}`,
        )
        const contractClass = await this.node.getContractClass(
          contractInstance.currentContractClassId,
        )
        if (!contractClass || !contractClass.artifactHash) {
          throw new Error(
            `No artifact hash found for contract instance ${contractInstance.currentContractClassId}`,
          )
        }
        const contractName = Array.from(this.storage.getContractAddressMap().entries()).find(
          ([key, value]) => {
            return value.equals(contractAddress)
          },
        )?.[0]

        if (!contractName) {
          artifact = await this.getArtifactByHash(contractClass.artifactHash.toString())
        } else {
          artifact = await this.getArtifactForContract(contractName)
        }
      }

      // Register Account if the contract is obsidionDeployerFPC
      const obsidionDeployerFPCAddress = this.storage.getContractAddress("obsidionDeployerFPC")
      if (obsidionDeployerFPCAddress && obsidionDeployerFPCAddress.equals(contractAddress)) {
        await this.registerObsidionDeployerAccount(contractAddress, contractInstance)
      }

      const contractMetadata = await this.pxe.getContractMetadata(contractAddress)
      if (contractMetadata.contractInstance) {
        console.log(`Contract ${contractAddress.toString().slice(0, 6)}... is already registered`)
        return
      }

      // Register the contract with PXE
      await this.pxe.registerContract({
        instance: contractInstance,
        artifact: artifact,
      })

      console.log(
        `Successfully registered contract at ${contractAddress.toString().slice(0, 6)}...`,
      )
    } catch (error) {
      console.error(`Error registering contract at ${contractAddress.toString()}:`, error)
      throw error
    }
  }

  /**
   * Helper to register the obsidion deployer account
   */
  // if instance not provided, which means contract is registered.
  private async registerObsidionDeployerAccount(
    address: AztecAddress,
    instance: ContractInstanceWithAddress,
  ): Promise<void> {
    console.log(`registerObsidionDeployerAccount...`)
    try {
      // Check if the account is already registered
      const registeredAccounts = await this.pxe.getRegisteredAccounts()
      if (registeredAccounts.some((acc) => acc.address.equals(address))) {
        console.log(`ObsidionDeployerFPC Account is already registered`)
        return
      }

      await this.pxe.registerAccount(
        Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
        await computePartialAddress(instance),
      )
      console.log(`Successfully registered obsidion deployer account`)
    } catch (error) {
      console.error(`Error registering obsidion deployer account:`, error)
      // Don't throw - this is not critical for sandbox mode
    }
  }

  /**
   * Register a user account contract
   */

  // TODO: stop relying on node to get contract instance, instead, reconstruct or make it a param.
  public async registerUserAccount(
    instance: ContractInstanceWithAddress,
    secretKey: Fr,
  ): Promise<void> {
    console.log("registerUserAccount...")
    try {
      const address = instance.address
      const contractMetadata = await this.pxe.getContractMetadata(address)
      if (!contractMetadata || !contractMetadata.contractInstance) {
        const artifact = await this.getArtifactForContract("obsidionAccount")

        // Register the contract
        await this.pxe.registerContract({
          instance: instance,
          artifact: artifact,
        })
      }

      const registeredAccounts = await this.pxe.getRegisteredAccounts()
      if (!registeredAccounts.some((acc) => acc.address.equals(address))) {
        // Register the account with the private key
        const partialAddress = await computePartialAddress(instance)
        const compAddress = await CompleteAddress.fromSecretKeyAndPartialAddress(
          secretKey,
          partialAddress,
        )

        if (!compAddress.address.equals(address)) {
          throw new Error(
            `Registered account address ${compAddress.toString()} does not match expected address ${address.toString()}`,
          )
        }

        await this.pxe.registerAccount(secretKey, partialAddress)
        console.log(`Successfully registered user account at ${address.toString()}`)
      }
    } catch (error) {
      console.error(`Error registering user account:`, error)
      throw error
    }
  }

  public getMyscContractData(key: string): string | boolean | null {
    const data = this.storage.getMyscContractData()

    if (key === "obsidionDeployerFPCSigningKey" && data) {
      return data.obsidionDeployerFPCSigningKey
    } else if (key === "burnerContract" && data) {
      return data.burnerContract
    }

    return null
  }

  public setMyscContractData(key: string, data: string | boolean): void {
    let myscContractData = this.storage.getMyscContractData()

    if (!myscContractData) {
      myscContractData = {
        obsidionDeployerFPCSigningKey: "",
        burnerContract: false,
      }
    }

    if (key === "obsidionDeployerFPCSigningKey" && myscContractData) {
      myscContractData.obsidionDeployerFPCSigningKey = data as string
    } else if (key === "burnerContract" && myscContractData) {
      myscContractData.burnerContract = data as boolean
    }

    if (myscContractData) {
      this.storage.setMyscContractData(myscContractData)
    }
  }

  public removeContract(name: ContractName): void {
    this.storage.removeContract(name)
    const currentNetwork = this.network

    for (const network of networks) {
      if (currentNetwork !== network) {
        this.storage.switchNetwork(network as NetworkType)
        this.storage.removeContract(name)
      }
    }

    // switch back to the current network
    this.storage.switchNetwork(currentNetwork)
  }

  public async clearCache() {
    this.storage.clear()
    // have 1 secs delay
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }

  public clearArtifactCache() {
    this.storage.getArtifactCache().clear()
  }

  public clearContractAddressMap() {
    this.storage.clearContractAddressMap()
  }

  public clearInstanceCache() {
    this.storage.getInstanceCache().clear()
  }
}
